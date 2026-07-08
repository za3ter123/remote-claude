// Pure relay-state reducer + slash-command filter (extracted from useRelay so both are testable).
import { reduce, initialState, type StreamState } from './reducer';
import type {
  ServerFrame,
  SessionMeta,
  SessionUsage,
  RateLimits,
  DaemonPayload,
} from './protocol';
import type { E2EStatus } from './e2eClient';

export type ConnStatus = 'idle' | 'connecting' | 'online' | 'offline';

export interface PermissionReq {
  requestId: string;
  toolName: string;
  input: unknown;
}

export interface SessionView {
  meta: SessionMeta;
  stream: StreamState;
  permissions: PermissionReq[];
  exit: number | null; // exit code once the session ended
  usage: SessionUsage | null; // latest context-usage snapshot
}

export interface RelayState {
  status: ConnStatus;
  daemonOnline: boolean; // is a daemon peer present in the room
  paired: boolean; // hello.ok received
  error: string | null;
  sessions: Record<string, SessionView>;
  order: string[]; // session ids in arrival order
  rateLimits: RateLimits | null; // latest 5h/7d snapshot from `status` frames
  e2e: E2EStatus; // M2 — E2E pairing status + SAS, for the confirm chip / warning banner
}

export const emptyState: RelayState = {
  status: 'idle',
  daemonOnline: false,
  paired: false,
  error: null,
  sessions: {},
  order: [],
  rateLimits: null,
  e2e: { paired: false, sas: null, error: null },
};

export function ensureSession(s: RelayState, id: string, cwd = ''): RelayState {
  if (s.sessions[id]) return s;
  return {
    ...s,
    order: [...s.order, id],
    sessions: {
      ...s.sessions,
      [id]: { meta: { sessionId: id, cwd, alive: true }, stream: initialState, permissions: [], exit: null, usage: null },
    },
  };
}

export function patchSession(s: RelayState, id: string, fn: (v: SessionView) => SessionView): RelayState {
  const cur = s.sessions[id];
  if (!cur) return s;
  return { ...s, sessions: { ...s.sessions, [id]: fn(cur) } };
}

/** Fold one server frame into relay state. Never throws; unknown payload kinds are ignored. */
export function reduceRelay(s: RelayState, frame: ServerFrame): RelayState {
  switch (frame.type) {
    case 'hello.ok':
      return { ...s, paired: true, daemonOnline: frame.peers.includes('daemon') };
    case 'error':
      return { ...s, error: frame.message || frame.code || 'relay error' };
    case 'peer':
      return frame.role === 'daemon' ? { ...s, daemonOnline: frame.event === 'join' } : s;
    case 'msg':
      break;
    default:
      return s;
  }

  const p = frame.payload as DaemonPayload;
  switch (p.kind) {
    case 'sessions.state': {
      let next = s;
      for (const m of p.sessions) {
        next = ensureSession(next, m.sessionId, m.cwd);
        next = patchSession(next, m.sessionId, (v) => ({ ...v, meta: { ...v.meta, ...m } }));
      }
      return next;
    }
    case 'session.started':
      return patchSession(ensureSession(s, p.sessionId, p.cwd), p.sessionId, (v) => ({
        ...v,
        meta: { ...v.meta, cwd: p.cwd, alive: true },
        exit: null,
      }));
    case 'session.event':
      return patchSession(ensureSession(s, p.sessionId), p.sessionId, (v) => ({
        ...v,
        stream: reduce(v.stream, p.event),
      }));
    case 'permission.request':
      return patchSession(ensureSession(s, p.sessionId), p.sessionId, (v) => ({
        ...v,
        permissions: [...v.permissions, { requestId: p.requestId, toolName: p.toolName, input: p.input }],
      }));
    case 'session.exit':
      return patchSession(s, p.sessionId, (v) => ({ ...v, exit: p.code, meta: { ...v.meta, alive: false } }));
    case 'session.meta': {
      const next = ensureSession(s, p.sessionId, p.cwd ?? '');
      return patchSession(next, p.sessionId, (v) => ({
        ...v,
        meta: {
          ...v.meta,
          cwd: p.cwd ?? v.meta.cwd,
          model: p.model ?? v.meta.model,
          effort: p.effort ?? v.meta.effort,
          permissionMode: p.permissionMode ?? v.meta.permissionMode,
          slashCommands: p.slashCommands ?? v.meta.slashCommands,
          skills: p.skills ?? v.meta.skills,
          agents: p.agents ?? v.meta.agents,
          tools: p.tools ?? v.meta.tools,
          claudeSessionId: p.claudeSessionId ?? v.meta.claudeSessionId,
        },
      }));
    }
    case 'session.usage':
      return patchSession(ensureSession(s, p.sessionId), p.sessionId, (v) => ({
        ...v,
        usage: { ctxPct: p.ctxPct, totalTokens: p.totalTokens, contextWindow: p.contextWindow },
      }));
    case 'status':
      return { ...s, rateLimits: p.rateLimits };
    case 'error':
      return { ...s, error: p.message };
    default:
      return s; // unknown kind — ignore, never crash
  }
}

// --- slash-command fuzzy filter -------------------------------------------

// Subsequence match; lower score = better. Prefixes rank first, then compact spans.
function fuzzyScore(text: string, q: string): number {
  let from = 0;
  let first = -1;
  let last = -1;
  for (const ch of q) {
    const idx = text.indexOf(ch, from);
    if (idx === -1) return -1;
    if (first === -1) first = idx;
    last = idx;
    from = idx + 1;
  }
  return first * 100 + (last - first);
}

/** Filter + rank slash commands against the composer text (leading `/` stripped). */
export function filterSlash(commands: string[], query: string): string[] {
  const q = query.replace(/^\//, '').toLowerCase().trim();
  if (!q) return commands.slice();
  const scored: { cmd: string; score: number }[] = [];
  for (const cmd of commands) {
    const score = fuzzyScore(cmd.toLowerCase(), q);
    if (score >= 0) scored.push({ cmd, score });
  }
  scored.sort((a, b) => a.score - b.score || a.cmd.length - b.cmd.length);
  return scored.map((x) => x.cmd);
}
