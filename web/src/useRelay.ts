import { useCallback, useEffect, useRef, useState } from 'react';
import { type ClientPayload, type DaemonPayload, type IncomingFrame, type ServerFrame, type PermissionMode, type EffortLevel } from './protocol';
import { emptyState, patchSession, reduceRelay, type RelayState } from './relayState';
import { ClientE2E } from './e2eClient';

// Terminal streaming events — routed to per-termId subscribers instead of
// relayState (they're too high-frequency/ephemeral to belong in app state).
export type TermEvent = { kind: 'data'; data: string } | { kind: 'exit'; code: number };

// Payload kinds that carry a reqId and expect a single matching reply —
// resolved via the pending-request registry below, never fed into relayState.
type ReqPayload = Extract<DaemonPayload, { reqId: string }>;

export type { ConnStatus, PermissionReq, SessionView, RelayState } from './relayState';

export interface Config {
  url: string;
  pairCode: string;
  name: string;
}

const BACKOFF_MIN = 1000;
const BACKOFF_MAX = 15000;
// M2 — if the ephemeral-key pairing handshake hasn't completed by this point,
// fail it shut instead of ever falling back to cleartext (FIX 3, see
// SECURITY-NOTES.md "Known gaps").
const PAIR_TIMEOUT_MS = 10000;

export function useRelay(config: Config | null) {
  const [state, setState] = useState<RelayState>(emptyState);
  const wsRef = useRef<WebSocket | null>(null);
  const queueRef = useRef<ClientPayload[]>([]);
  const backoffRef = useRef(BACKOFF_MIN);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closedRef = useRef(false);
  // reqId -> one-shot resolver for fs/http/screen request/reply pairs (M3).
  const pendingRef = useRef<Map<string, (p: ReqPayload) => void>>(new Map());
  // termId -> subscribed listeners for term.data/term.exit streaming frames.
  const termListenersRef = useRef<Map<string, Set<(e: TermEvent) => void>>>(new Map());
  const reqSeqRef = useRef(0);
  const nextReqId = useCallback(() => `r${++reqSeqRef.current}`, []);
  // M2 — one ClientE2E per connection (fresh session key per pairing; the
  // underlying keypair persists across connections via IndexedDB).
  const e2eRef = useRef<ClientE2E | null>(null);

  const rawSend = useCallback((obj: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }, []);

  // Encrypt (if paired) and send one payload right now — never queues.
  const sendEncrypted = useCallback(
    (payload: ClientPayload) => {
      const e2e = e2eRef.current;
      if (e2e) e2e.send(payload, (wire) => rawSend({ type: 'msg', payload: wire }));
      else rawSend({ type: 'msg', payload });
    },
    [rawSend],
  );

  // Queue outbound payloads while disconnected; flush (through sendEncrypted) on reconnect.
  const send = useCallback(
    (payload: ClientPayload) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) sendEncrypted(payload);
      else queueRef.current.push(payload);
    },
    [sendEncrypted],
  );

  const handleFrame = useCallback((frame: ServerFrame) => {
    // Route reqId-carrying replies to their pending resolver instead of the
    // session reducer. Unknown/stale reqId (timeout, reload) is a no-op.
    if (frame.type === 'msg' && frame.payload && typeof (frame.payload as { reqId?: unknown }).reqId === 'string') {
      const p = frame.payload as ReqPayload;
      const resolve = pendingRef.current.get(p.reqId);
      if (resolve) {
        pendingRef.current.delete(p.reqId);
        resolve(p);
        return;
      }
    }
    // Terminal streaming frames go straight to their subscribers — too
    // high-frequency to fold into relayState, and never reqId-based.
    if (frame.type === 'msg' && frame.payload) {
      const p = frame.payload as DaemonPayload;
      if (p.kind === 'term.data' || p.kind === 'term.exit') {
        const listeners = termListenersRef.current.get(p.termId);
        if (listeners) {
          const event: TermEvent = p.kind === 'term.data' ? { kind: 'data', data: p.data } : { kind: 'exit', code: p.code };
          for (const cb of listeners) cb(event);
        }
        return;
      }
    }
    setState((s) => reduceRelay(s, frame));
  }, []);

  // One-shot request: sends `payload` (which must include the reqId) and
  // resolves with whatever reply frame carries that same reqId.
  const request = useCallback(
    <T extends ReqPayload>(payload: ClientPayload & { reqId: string }): Promise<T> => {
      return new Promise((resolve) => {
        pendingRef.current.set(payload.reqId, resolve as (p: ReqPayload) => void);
        send(payload);
      });
    },
    [send],
  );

  useEffect(() => {
    if (!config) {
      setState(emptyState);
      return;
    }
    closedRef.current = false;

    const connect = () => {
      if (closedRef.current) return;
      // Reset any stale pairing state (e.g. a prior "handshake failed" from a
      // wrong pair code) so a fresh attempt starts clean instead of showing the
      // old error.
      setState((s) => ({ ...s, status: 'connecting', error: null, e2e: { paired: false, sas: null, error: null } }));
      let ws: WebSocket;
      try {
        ws = new WebSocket(config.url);
      } catch (e) {
        scheduleReconnect();
        return;
      }
      wsRef.current = ws;
      // Fresh E2E session per connection — a reconnect always re-pairs (the
      // underlying keypair still persists across connections via IndexedDB).
      const e2e = new ClientE2E((status) => {
        // Ignore status from a superseded instance. React StrictMode (and any
        // reconnect) can briefly have two ClientE2E instances alive; only the
        // current one (e2eRef) may drive UI state, else a dead instance's
        // failPairing could stamp a stale "handshake failed" over a live,
        // already-paired connection.
        if (e2eRef.current !== e2e) return;
        // Pairing succeeded — cancel the timeout + retry so neither fires a
        // spurious failPairing / redundant hello after we're already encrypted.
        if (status.paired) {
          if (pairTimer) {
            clearTimeout(pairTimer);
            pairTimer = null;
          }
          if (pairRetry) {
            clearInterval(pairRetry);
            pairRetry = null;
          }
        }
        setState((s) => ({ ...s, e2e: status }));
      });
      e2eRef.current = e2e;
      // If pairing hasn't completed within PAIR_TIMEOUT_MS, fail it shut
      // rather than let payloads queue forever or (as before this fix) risk
      // going out in cleartext — see SECURITY-NOTES.md "Known gaps".
      let pairRetry: ReturnType<typeof setInterval> | null = null;
      let pairTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        pairTimer = null;
        if (pairRetry) {
          clearInterval(pairRetry);
          pairRetry = null;
        }
        if (!e2e.status.paired) {
          e2e.failPairing('Encryption handshake failed — refusing to send in cleartext');
        }
      }, PAIR_TIMEOUT_MS);

      ws.onopen = () => {
        backoffRef.current = BACKOFF_MIN;
        rawSend({ type: 'hello', role: 'client', pairCode: config.pairCode, name: config.name, e2e: true });
        void e2e.initiatePairing((raw) => rawSend({ type: 'msg', payload: raw }));
        // Re-send pair.hello every 2s until paired. Guards against reconnect
        // churn (e.g. React StrictMode's double-mount, or a network flap) where
        // the daemon completed pairing against a connection that then went away
        // and never acked THIS live one. Each retry uses a fresh ephemeral; the
        // self-addressed pair.ack (forEph) ensures we only accept the ack for
        // our current hello. Cleared on pairing or the hard timeout below.
        pairRetry = setInterval(() => {
          if (e2e.status.paired || ws.readyState !== WebSocket.OPEN) {
            if (pairRetry) clearInterval(pairRetry);
            pairRetry = null;
            return;
          }
          void e2e.initiatePairing((raw) => rawSend({ type: 'msg', payload: raw }));
        }, 2000);
        // flush queued outbound (through the same encrypt-aware sender — it
        // queues internally too until pairing completes, see e2eClient.ts)
        const q = queueRef.current;
        queueRef.current = [];
        for (const payload of q) sendEncrypted(payload);
        setState((s) => ({ ...s, status: 'online' }));
        // Ask daemon for current sessions + a fresh usage/rate-limit snapshot.
        // These queue behind pairing the same as any other payload (see
        // e2eClient.ts) — no cleartext race regardless of when pairing lands.
        setTimeout(() => {
          sendEncrypted({ kind: 'sessions.list' });
          sendEncrypted({ kind: 'status.get' });
        }, 150);
      };

      ws.onmessage = (ev) => {
        let frame: IncomingFrame;
        try {
          frame = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
        } catch {
          return;
        }
        void e2e.decryptFrame(frame).then((decrypted) => {
          if (decrypted) handleFrame(decrypted);
        });
      };

      ws.onclose = () => {
        if (pairTimer) clearTimeout(pairTimer);
        if (pairRetry) clearInterval(pairRetry);
        // If a newer connection has already replaced us (e.g. config changed via
        // Settings → new pairCode/url), do NOT clobber its refs or schedule a
        // redundant reconnect — this stale close belongs to the old socket only.
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        e2eRef.current = null;
        setState((s) => ({ ...s, status: 'offline', paired: false, e2e: { paired: false, sas: null, error: null } }));
        scheduleReconnect();
      };
      ws.onerror = () => ws.close();
    };

    const scheduleReconnect = () => {
      if (closedRef.current) return;
      const delay = backoffRef.current;
      backoffRef.current = Math.min(backoffRef.current * 2, BACKOFF_MAX);
      timerRef.current = setTimeout(connect, delay);
    };

    connect();

    return () => {
      closedRef.current = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [config, rawSend, sendEncrypted, handleFrame]);

  const startSession = useCallback((cwd: string | null) => send({ kind: 'session.start', cwd }), [send]);
  const sendInput = useCallback((sessionId: string, text: string) => send({ kind: 'session.input', sessionId, text }), [send]);
  const interrupt = useCallback((sessionId: string) => send({ kind: 'session.interrupt', sessionId }), [send]);
  const endSession = useCallback((sessionId: string) => send({ kind: 'session.end', sessionId }), [send]);
  const setMode = useCallback((sessionId: string, mode: PermissionMode) => send({ kind: 'session.setMode', sessionId, mode }), [send]);
  const setModel = useCallback((sessionId: string, model: string) => send({ kind: 'session.setModel', sessionId, model }), [send]);
  const setEffort = useCallback(
    (sessionId: string, level: EffortLevel) => {
      send({ kind: 'session.setEffort', sessionId, level });
      // Optimistic — the daemon re-emits session.meta once the control_request
      // lands, but patch immediately so the UI doesn't wait on that round trip.
      setState((s) => patchSession(s, sessionId, (v) => ({ ...v, meta: { ...v.meta, effort: level } })));
    },
    [send],
  );
  const requestStatus = useCallback(() => send({ kind: 'status.get' }), [send]);
  const respondPermission = useCallback(
    (sessionId: string, requestId: string, allow: boolean) => {
      send({ kind: 'permission.response', sessionId, requestId, allow });
      setState((s) =>
        patchSession(s, sessionId, (v) => ({ ...v, permissions: v.permissions.filter((r) => r.requestId !== requestId) })),
      );
    },
    [send],
  );

  // M3 pillars — fs/http/screen request helpers, one reply per call.
  const listDir = useCallback(
    (path: string | null) => request<Extract<ReqPayload, { kind: 'fs.listing' | 'fs.error' }>>({ kind: 'fs.list', reqId: nextReqId(), path }),
    [request, nextReqId],
  );
  const readFile = useCallback(
    (path: string, offset = 0, maxBytes?: number) =>
      request<Extract<ReqPayload, { kind: 'fs.chunk' | 'fs.error' }>>({ kind: 'fs.read', reqId: nextReqId(), path, offset, maxBytes }),
    [request, nextReqId],
  );
  const fetchHttp = useCallback(
    (port: number, path: string) =>
      request<Extract<ReqPayload, { kind: 'http.response' | 'http.error' }>>({
        kind: 'http.fetch',
        reqId: nextReqId(),
        port,
        path,
        method: 'GET',
      }),
    [request, nextReqId],
  );
  const captureScreen = useCallback(
    (display: number) =>
      request<Extract<ReqPayload, { kind: 'screen.image' | 'screen.error' }>>({ kind: 'screen.shot', reqId: nextReqId(), display }),
    [request, nextReqId],
  );

  // M3.5 — session catalog (attach to any Claude session on the machine, not just app-spawned ones).
  const discoverSessions = useCallback(
    () =>
      request<Extract<ReqPayload, { kind: 'sessions.catalog' | 'sessions.error' }>>({
        kind: 'sessions.discover',
        reqId: nextReqId(),
      }),
    [request, nextReqId],
  );
  const resumeSession = useCallback(
    (sessionId: string, cwd: string) => send({ kind: 'session.resume', sessionId, cwd }),
    [send],
  );

  // Terminal panel plumbing — see docs/PLUGINS.md "term.* protocol".
  const openTerminal = useCallback(
    () => request<Extract<ReqPayload, { kind: 'term.opened' }>>({ kind: 'term.open', reqId: nextReqId() }),
    [request, nextReqId],
  );
  const sendTerminal = useCallback((termId: string, data: string) => send({ kind: 'term.input', termId, data }), [send]);
  const closeTerminal = useCallback((termId: string) => send({ kind: 'term.close', termId }), [send]);
  const onTermData = useCallback((termId: string, cb: (event: TermEvent) => void) => {
    let listeners = termListenersRef.current.get(termId);
    if (!listeners) {
      listeners = new Set();
      termListenersRef.current.set(termId, listeners);
    }
    listeners.add(cb);
    return () => {
      listeners!.delete(cb);
      if (listeners!.size === 0) termListenersRef.current.delete(termId);
    };
  }, []);

  return {
    state,
    startSession,
    sendInput,
    interrupt,
    endSession,
    respondPermission,
    setMode,
    setModel,
    setEffort,
    requestStatus,
    listDir,
    readFile,
    fetchHttp,
    captureScreen,
    discoverSessions,
    resumeSession,
    openTerminal,
    sendTerminal,
    closeTerminal,
    onTermData,
  };
}
