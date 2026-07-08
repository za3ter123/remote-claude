// Wire protocol v0 types (see PROTOCOL.md). Relay routes frames verbatim.

export type Role = 'daemon' | 'client';

// Relay-level frames.
export type HelloFrame = {
  type: 'hello';
  role: Role;
  pairCode: string;
  name?: string;
  // M2 — declares E2E capability. Informational only: the relay does not
  // forward hello fields to peers, so actual gating is whether the pair.hello
  // handshake (below) completes. See PROTOCOL.md M2 + SECURITY-NOTES.md.
  e2e?: boolean;
};
export type HelloOkFrame = { type: 'hello.ok'; peers: Role[] };
export type PeerFrame = { type: 'peer'; event: 'join' | 'leave'; role: Role };
export type MsgFrame = { type: 'msg'; payload: Payload };
export type ErrorFrame = { type: 'error'; code?: string; message?: string };
export type ServerFrame = HelloOkFrame | PeerFrame | MsgFrame | ErrorFrame;

// Wire-level (pre-decryption) shapes — what actually arrives over the socket.
// `msg.payload` here is either a plaintext Payload (M1 fallback, or before
// pairing completes), a pairing control message, or `{ enc, sessionId? }`
// ciphertext. The E2E layer (crypto/e2e.ts + e2eClient.ts) turns this into a
// plain `ServerFrame` with a real `Payload` before it ever reaches reduceRelay.
export type RawMsgFrame = { type: 'msg'; payload: Record<string, unknown> };
export type IncomingFrame = HelloOkFrame | PeerFrame | ErrorFrame | RawMsgFrame;

// Pairing handshake payloads (M2) — sent plaintext by both sides via the
// ordinary msg channel; never wrapped in `{ enc }` itself (chicken-and-egg:
// there's no session key yet). `ephPub`/`idPub`/`nonce` are all base64.
// Client sends `pair.hello`, daemon replies `pair.ack` — see PROTOCOL.md M2.
export type PairHelloPayload = { kind: 'pair.hello'; ephPub: string; idPub: string; nonce: string };
export type PairAckPayload = { kind: 'pair.ack'; ephPub: string; idPub: string; nonce: string };

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh';

// Payloads inside msg.payload — client <-> daemon.
export type ClientPayload =
  | { kind: 'session.start'; cwd: string | null }
  | { kind: 'session.input'; sessionId: string; text: string }
  | { kind: 'session.interrupt'; sessionId: string }
  | { kind: 'session.end'; sessionId: string }
  | { kind: 'permission.response'; sessionId: string; requestId: string; allow: boolean }
  | { kind: 'sessions.list' }
  | { kind: 'session.setMode'; sessionId: string; mode: PermissionMode }
  | { kind: 'session.setModel'; sessionId: string; model: string }
  | { kind: 'session.setEffort'; sessionId: string; level: EffortLevel }
  | { kind: 'status.get' }
  | { kind: 'fs.list'; reqId: string; path: string | null }
  | { kind: 'fs.read'; reqId: string; path: string; offset: number; maxBytes?: number }
  | {
      kind: 'http.fetch';
      reqId: string;
      port: number;
      path: string;
      method?: string;
      headers?: Record<string, string>;
      bodyB64?: string | null;
    }
  | { kind: 'screen.shot'; reqId: string; display: number }
  | { kind: 'sessions.discover'; reqId: string }
  | { kind: 'session.resume'; sessionId: string; cwd: string }
  | { kind: 'term.open'; reqId: string }
  | { kind: 'term.input'; termId: string; data: string }
  | { kind: 'term.close'; termId: string }
  | PairHelloPayload;

export type SessionMeta = {
  sessionId: string;
  cwd: string;
  alive: boolean;
  // M1.5 — populated from the stream-json `init` event (all optional; forward what's present).
  model?: string;
  effort?: string;
  permissionMode?: string;
  slashCommands?: string[];
  skills?: string[];
  agents?: string[];
  tools?: string[];
  claudeSessionId?: string;
};

export type SessionUsage = { ctxPct: number; totalTokens: number; contextWindow: number };
export type RateLimit = { usedPct: number; resetsAt: number };
export type RateLimits = { fiveHour?: RateLimit; sevenDay?: RateLimit };

// M3 — files/preview/screen pillars.
export type FsEntry = { name: string; dir: boolean; size: number; mtime: number };

// M3.5 — session discovery/catalog + attach-to-existing.
export type CatalogSession = { id: string; cwd: string; title: string; lastActivity: number; messageCount: number };

export type DaemonPayload =
  | { kind: 'session.started'; sessionId: string; cwd: string }
  | { kind: 'session.event'; sessionId: string; event: unknown }
  | { kind: 'permission.request'; sessionId: string; requestId: string; toolName: string; input: unknown }
  | { kind: 'session.exit'; sessionId: string; code: number }
  | { kind: 'sessions.state'; sessions: SessionMeta[] }
  | { kind: 'error'; message: string }
  | {
      kind: 'session.meta';
      sessionId: string;
      cwd?: string;
      model?: string;
      effort?: string;
      permissionMode?: string;
      slashCommands?: string[];
      skills?: string[];
      agents?: string[];
      tools?: string[];
      claudeSessionId?: string;
    }
  | { kind: 'session.usage'; sessionId: string; ctxPct: number; totalTokens: number; contextWindow: number }
  | { kind: 'status'; rateLimits: RateLimits | null }
  | { kind: 'fs.listing'; reqId: string; path: string; entries: FsEntry[] }
  | { kind: 'fs.chunk'; reqId: string; path: string; offset: number; total: number; dataB64: string; mime: string }
  | { kind: 'fs.error'; reqId: string; message: string }
  | { kind: 'http.response'; reqId: string; status: number; headers: Record<string, string>; bodyB64: string }
  | { kind: 'http.error'; reqId: string; message: string }
  | { kind: 'screen.image'; reqId: string; dataB64: string; mime: string; width: number; height: number }
  | { kind: 'screen.error'; reqId: string; message: string }
  | { kind: 'sessions.catalog'; reqId: string; sessions: CatalogSession[] }
  | { kind: 'sessions.error'; reqId: string; message: string }
  | { kind: 'term.opened'; reqId: string; termId: string }
  | { kind: 'term.data'; termId: string; data: string }
  | { kind: 'term.exit'; termId: string; code: number }
  | PairAckPayload;

export type Payload = ClientPayload | DaemonPayload;
