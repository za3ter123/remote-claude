/**
 * Client-side E2E session (M2). Owns the persisted identity keypair (IndexedDB),
 * a fresh per-pairing ephemeral keypair + nonce, the session established via
 * pair.hello/pair.ack + ephemeral X25519 ECDH, replay-guard counters, and the
 * SAS shown in the UI. See PROTOCOL.md M2 + SECURITY-NOTES.md.
 *
 * Wired into useRelay at the socket boundary so relayState/reducer never see
 * ciphertext: decryptFrame() runs before reduceRelay(), send() encrypts
 * after the caller builds a plain ClientPayload — and queues it, never
 * sending in cleartext, until pairing completes (see "Known gaps" in
 * SECURITY-NOTES.md — this closes that hole).
 */
import * as e2e from './crypto/e2e';
import type { KeyPair } from './crypto/e2e';
import { loadStoredKeypair, saveKeypair } from './crypto/idbKeystore';
import type { ClientPayload, DaemonPayload, IncomingFrame, ServerFrame } from './protocol';

export interface E2EStatus {
  paired: boolean;
  sas: string | null;
  /** Set once pairing has been given up on (see failPairing()) — a hard,
   *  user-visible error, not a silent cleartext downgrade. */
  error: string | null;
}

interface SessionState {
  c2d: Uint8Array; // encrypt client->daemon frames with this
  d2c: Uint8Array; // decrypt daemon->client frames with this
  sendCounter: number;
  recvCounter: number;
}

interface QueuedSend {
  payload: ClientPayload;
  sendRaw: SendRaw;
}

type SendRaw = (payload: Record<string, unknown>) => void;

// Cap on payloads buffered before pairing completes (DoS guard).
const MAX_QUEUED_SENDS = 256;

async function loadOrCreateKeypair(): Promise<KeyPair> {
  const stored = await loadStoredKeypair();
  if (stored) {
    return {
      publicKey: await e2e.pubKeyFromB64(stored.publicKey),
      privateKey: await e2e.pubKeyFromB64(stored.privateKey),
    };
  }
  const kp = await e2e.generateKeyPair();
  await saveKeypair({
    publicKey: await e2e.pubKeyToB64(kp.publicKey),
    privateKey: await e2e.pubKeyToB64(kp.privateKey),
  });
  return kp;
}

export class ClientE2E {
  private keyPairPromise: Promise<KeyPair>;
  private session: SessionState | null = null;
  private sas: string | null = null;
  private pairingError: string | null = null;
  // This pairing's fresh, in-memory-only ephemeral keypair + nonce — set by
  // initiatePairing(), consumed by completePairing(). Never persisted.
  private ephKeyPair: KeyPair | null = null;
  private nonce: Uint8Array | null = null;
  private sendChain: Promise<void> = Promise.resolve();
  // App payloads offered to send() before pairing completes are queued here
  // instead of going out in cleartext, then flushed in order once
  // completePairing() derives a session key (or dropped if failPairing() is
  // called first — see SECURITY-NOTES.md "Known gaps").
  private outboundQueue: QueuedSend[] = [];
  // Serializes decryptFrame() calls: WebSocket messages can arrive faster than
  // the async crypto calls resolve, and out-of-order resolution would both
  // scramble streamed assistant-text ordering and trip our own replay guard
  // (an in-order frame arriving "late" would look like a replay). Chaining
  // guarantees decrypt (and thus dispatch) order matches wire arrival order.
  private recvChain: Promise<ServerFrame | null> = Promise.resolve(null);

  /**
   * `injectedKeyPair` bypasses IndexedDB entirely — used by tests so they
   * don't need a browser storage environment.
   */
  constructor(
    private onStatusChange?: (status: E2EStatus) => void,
    injectedKeyPair?: KeyPair,
  ) {
    this.keyPairPromise = injectedKeyPair ? Promise.resolve(injectedKeyPair) : loadOrCreateKeypair();
  }

  get status(): E2EStatus {
    return { paired: this.session !== null, sas: this.sas, error: this.pairingError };
  }

  /**
   * Send our pair.hello (plaintext, unencrypted by design — chicken-and-egg,
   * there's no session key yet) to kick off the ephemeral ECDH. Generates a
   * fresh ephemeral keypair + nonce for this pairing attempt.
   */
  async initiatePairing(sendRaw: SendRaw): Promise<void> {
    const kp = await this.keyPairPromise;
    // Reuse this connection's ephemeral keypair + nonce across retries. If the
    // retry (useRelay) re-sends pair.hello, it MUST be byte-identical so the
    // daemon derives the same key every time — otherwise the daemon could
    // re-key to an ephemeral we've moved past and we'd end up on mismatched
    // keys (decrypt failures). Generated once; cleared only in completePairing.
    if (!this.ephKeyPair) this.ephKeyPair = await e2e.generateKeyPair();
    if (!this.nonce) this.nonce = await e2e.generateNonce();
    sendRaw({
      kind: 'pair.hello',
      ephPub: await e2e.pubKeyToB64(this.ephKeyPair.publicKey),
      idPub: await e2e.pubKeyToB64(kp.publicKey),
      nonce: await e2e.pubKeyToB64(this.nonce),
    });
  }

  /**
   * Called by useRelay after a pairing timeout with no completed handshake.
   * Fails pairing shut: any queued payloads are dropped rather than ever
   * being sent in cleartext, and further send() calls are refused too — the
   * caller must surface `status.error` to the user instead of silently
   * downgrading to plaintext.
   */
  failPairing(message: string): void {
    if (this.session) return; // already paired — too late, nothing to fail
    this.pairingError = message;
    this.outboundQueue = [];
    this.onStatusChange?.(this.status);
  }

  /**
   * Process one incoming wire frame. Returns a plain `ServerFrame` ready for
   * reduceRelay(), or `null` if the frame must be dropped (pairing control
   * message consumed here, auth failure, or replay). Calls are serialized
   * (see `recvChain`) so results resolve in the same order frames arrived.
   */
  decryptFrame(frame: IncomingFrame): Promise<ServerFrame | null> {
    const result = this.recvChain.then(() => this.decryptFrameInner(frame));
    this.recvChain = result.catch(() => null);
    return result;
  }

  private async decryptFrameInner(frame: IncomingFrame): Promise<ServerFrame | null> {
    if (frame.type !== 'msg') return frame;
    const payload = frame.payload;

    if (payload.kind === 'pair.ack') {
      // Pair exactly once per connection. A relay/on-path attacker can re-deliver
      // a pair.ack it already forwarded; reprocessing it would re-derive the same
      // key but reset recvCounter to 0, resurrecting previously-captured d2c
      // ciphertext as "new". Refuse any ack once a session exists.
      if (this.session) {
        console.warn('[e2e] duplicate pair.ack ignored — session already established');
        return null;
      }
      await this.completePairing(payload);
      return null;
    }

    if (typeof payload.enc === 'string') {
      if (!this.session) {
        console.warn('[e2e] encrypted frame received before pairing — dropped');
        return null;
      }
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : undefined;
      let decrypted: Awaited<ReturnType<typeof e2e.decryptPayload>>;
      try {
        decrypted = await e2e.decryptPayload(this.session.d2c, { enc: payload.enc }, sessionId);
      } catch {
        console.warn('[e2e] decrypt failed (tampered ciphertext or wrong key) — dropped');
        return null;
      }
      if (decrypted.counter <= this.session.recvCounter) {
        console.warn(`[e2e] replay rejected — counter ${decrypted.counter} <= last seen ${this.session.recvCounter}`);
        return null;
      }
      this.session.recvCounter = decrypted.counter;
      return { type: 'msg', payload: decrypted.payload as DaemonPayload };
    }

    // Plaintext payload — only valid pre-pairing (M1 fallback). If we're
    // already paired, a plaintext frame is a downgrade attempt or bug; drop it.
    if (this.session) {
      console.warn('[e2e] plaintext payload rejected — E2E session already active');
      return null;
    }
    return { type: 'msg', payload: payload as DaemonPayload };
  }

  /**
   * Encrypt (if paired) and hand the wire object to `sendRaw`. Before pairing
   * completes, queues the payload instead of sending it in cleartext (closes
   * the M1-fallback "downgrade during pairing race" hole — see
   * SECURITY-NOTES.md "Known gaps"). Once `failPairing()` has been called,
   * further payloads are refused outright rather than queued forever.
   */
  send(payload: ClientPayload, sendRaw: SendRaw): void {
    if (this.session) {
      this.enqueueEncryptedSend(payload, sendRaw);
      return;
    }
    if (this.pairingError) {
      console.error('[e2e] refusing to send — pairing failed, no cleartext fallback:', this.pairingError);
      return;
    }
    // Bound the pre-pairing queue so a peer that holds a half-paired connection
    // open can't drive unbounded memory growth (availability DoS).
    if (this.outboundQueue.length >= MAX_QUEUED_SENDS) {
      console.error('[e2e] outbound queue full while unpaired — dropping payload');
      return;
    }
    this.outboundQueue.push({ payload, sendRaw });
  }

  /**
   * Serializes overlapping async encrypt calls so the wire order matches
   * call order — otherwise concurrent encryptPayload() resolutions could
   * reorder frames and trip the receiver's own replay guard.
   */
  private enqueueEncryptedSend(payload: ClientPayload, sendRaw: SendRaw): void {
    this.sendChain = this.sendChain
      .then(() => this.buildWireFrame(payload))
      .then((wire) => sendRaw(wire))
      .catch((err) => console.error('[e2e] encrypt failed, frame dropped:', err));
  }

  private async buildWireFrame(payload: ClientPayload): Promise<Record<string, unknown>> {
    const session = this.session;
    if (!session) return payload as unknown as Record<string, unknown>; // should not happen — callers only reach here once paired
    session.sendCounter += 1;
    const sessionId = 'sessionId' in payload && typeof payload.sessionId === 'string' ? payload.sessionId : undefined;
    const frame = await e2e.encryptPayload(session.c2d, payload, session.sendCounter, sessionId);
    return sessionId ? { ...frame, sessionId } : { ...frame };
  }

  /**
   * Handle `pair.ack { ephPub, idPub, nonce }`: derive both directional
   * session keys from this pairing's ephemeral ECDH (see crypto/e2e.ts
   * deriveSessionKeys) using OUR ephemeral keypair + nonce from
   * initiatePairing() and the daemon's from the ack. Flushes any payloads
   * queued while pairing was in flight.
   */
  private async completePairing(payload: Record<string, unknown>): Promise<void> {
    const daemonEphB64 = typeof payload.ephPub === 'string' ? payload.ephPub : '';
    const daemonIdB64 = typeof payload.idPub === 'string' ? payload.idPub : '';
    const daemonNonceB64 = typeof payload.nonce === 'string' ? payload.nonce : '';
    if (!daemonEphB64 || !daemonIdB64 || !daemonNonceB64 || !this.ephKeyPair || !this.nonce) return;

    // The relay broadcasts daemon->client frames to every client in the room.
    // If this ack echoes a `forEph` that isn't OUR ephemeral pubkey, it answers
    // a different client's pair.hello — ignore it (leave the session unpaired so
    // the ack meant for us can still complete pairing).
    if (typeof payload.forEph === 'string') {
      const myEph = await e2e.pubKeyToB64(this.ephKeyPair.publicKey);
      if (payload.forEph !== myEph) return;
    }

    const kp = await this.keyPairPromise;
    let keys: Awaited<ReturnType<typeof e2e.deriveSessionKeys>>;
    try {
      const daemonEphPub = await e2e.pubKeyFromB64(daemonEphB64);
      const daemonIdPub = await e2e.pubKeyFromB64(daemonIdB64);
      const daemonNonce = await e2e.pubKeyFromB64(daemonNonceB64);
      keys = await e2e.deriveSessionKeys(
        this.ephKeyPair.privateKey,
        daemonEphPub,
        kp.publicKey,
        daemonIdPub,
        this.nonce,
        daemonNonce,
      );
    } catch (err) {
      console.error('[e2e] pairing failed — bad daemon pairing material:', err);
      return;
    }

    this.session = { c2d: keys.c2d, d2c: keys.d2c, sendCounter: 0, recvCounter: 0 };
    this.sas = await e2e.sasDigits(keys.c2d);
    this.pairingError = null;
    // This pairing's ephemeral material is spent — discard it so nothing can
    // re-derive the session key from it, and so a stray second pair.ack (even
    // if the guard above were bypassed) has nothing to work with.
    this.ephKeyPair = null;
    this.nonce = null;
    this.onStatusChange?.(this.status);

    const queued = this.outboundQueue;
    this.outboundQueue = [];
    for (const { payload: queuedPayload, sendRaw: queuedSendRaw } of queued) {
      this.enqueueEncryptedSend(queuedPayload, queuedSendRaw);
    }
  }
}
