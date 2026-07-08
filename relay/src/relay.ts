// remote-claude relay — dumb WebSocket router (Wire Protocol v0 / M1).
// Pairs daemon+client(s) by pairCode, forwards `msg` frames verbatim, stores nothing.
import type { ServerWebSocket } from "bun";

type Role = "daemon" | "client";

interface SockData {
  role?: Role;
  pairCode?: string;
  name?: string;
  alive: boolean;
  joined: boolean;
}

type WS = ServerWebSocket<SockData>;

const PORT = Number(process.env.PORT ?? 8787);
const HEARTBEAT_MS = 30_000;

// In-memory rooms only. pairCode -> set of sockets.
const rooms = new Map<string, Set<WS>>();

function log(line: string) {
  console.log(`[relay] ${new Date().toISOString()} ${line}`);
}

function send(ws: WS, obj: unknown) {
  try {
    ws.send(JSON.stringify(obj));
  } catch {
    /* socket may be closing */
  }
}

// M2 dev-only visibility: the relay still forwards every msg.payload
// verbatim regardless (no behavior change) — this just logs when a payload
// isn't `{ enc }` ciphertext, so a self-hoster can notice a peer that never
// upgraded to E2E. `pair.hello`/`pair.ack` are the plaintext-by-design pairing
// handshake (they establish the key), so they're excluded. Non-fatal, no gating.
function warnIfPlaintext(payload: Record<string, unknown>): void {
  if (process.env.NODE_ENV === "production") return;
  if (typeof payload.enc === "string") return;
  if (payload.kind === "pair.hello" || payload.kind === "pair.ack") return;
  log(`warn: plaintext msg.payload forwarded (kind=${String(payload.kind ?? "?")}) — not E2E-encrypted`);
}

function roomOf(code: string): Set<WS> {
  let r = rooms.get(code);
  if (!r) {
    r = new Set();
    rooms.set(code, r);
  }
  return r;
}

function isValidHello(m: any): m is { role: Role; pairCode: string; name?: string } {
  return (
    m &&
    m.type === "hello" &&
    (m.role === "daemon" || m.role === "client") &&
    typeof m.pairCode === "string" &&
    m.pairCode.length >= 6 &&
    (m.name === undefined || typeof m.name === "string")
  );
}

function handleHello(ws: WS, m: any) {
  if (!isValidHello(m)) {
    send(ws, { type: "error", code: "bad-hello" });
    ws.close(1008, "bad-hello");
    return;
  }
  const room = roomOf(m.pairCode);
  const peers = [...room].map((p) => p.data.role!).filter(Boolean);

  ws.data.role = m.role;
  ws.data.pairCode = m.pairCode;
  ws.data.name = m.name;
  ws.data.joined = true;
  room.add(ws);

  send(ws, { type: "hello.ok", peers });
  // Notify existing members of the join.
  for (const p of room) {
    if (p !== ws) send(p, { type: "peer", event: "join", role: m.role });
  }
  log(`connect role=${m.role} room=${m.pairCode} name=${m.name ?? ""} size=${room.size}`);
}

// Forward a raw `msg` frame: daemon -> all clients, client -> the daemon.
function forward(ws: WS, raw: string) {
  const room = ws.data.pairCode ? rooms.get(ws.data.pairCode) : undefined;
  if (!room) return;
  const wantClients = ws.data.role === "daemon";
  for (const p of room) {
    if (p === ws) continue;
    const isClient = p.data.role === "client";
    if (wantClients ? isClient : p.data.role === "daemon") {
      try {
        p.send(raw);
      } catch {
        /* peer closing */
      }
    }
  }
}

const server = Bun.serve<SockData, {}>({
  port: PORT,
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      const ok = srv.upgrade(req, { data: { alive: true, joined: false } });
      if (ok) return undefined;
      return new Response("upgrade failed", { status: 426 });
    }
    if (url.pathname === "/") {
      return Response.json({ ok: true, service: "relay" });
    }
    return new Response("not found", { status: 404 });
  },
  websocket: {
    message(ws, message) {
      const raw = typeof message === "string" ? message : message.toString();
      let m: any;
      try {
        m = JSON.parse(raw);
      } catch {
        send(ws, { type: "error", code: "bad-json" });
        return;
      }
      if (!ws.data.joined) {
        // First frame must be hello.
        handleHello(ws, m);
        return;
      }
      if (m && m.type === "msg" && m.payload && typeof m.payload === "object") {
        warnIfPlaintext(m.payload);
        forward(ws, raw);
        return;
      }
      send(ws, { type: "error", code: "bad-frame" });
    },
    close(ws) {
      const code = ws.data.pairCode;
      if (!code) return;
      const room = rooms.get(code);
      if (!room) return;
      room.delete(ws);
      for (const p of room) {
        send(p, { type: "peer", event: "leave", role: ws.data.role! });
      }
      if (room.size === 0) rooms.delete(code);
      log(`disconnect role=${ws.data.role ?? "?"} room=${code} size=${room.size}`);
    },
    pong(ws) {
      ws.data.alive = true;
    },
    open(ws) {
      ws.data.alive = true;
    },
  },
});

// Heartbeat: ping every 30s, drop sockets that missed the previous pong.
setInterval(() => {
  for (const room of rooms.values()) {
    for (const ws of room) {
      if (!ws.data.alive) {
        ws.terminate();
        continue;
      }
      ws.data.alive = false;
      try {
        ws.ping();
      } catch {
        /* closing */
      }
    }
  }
}, HEARTBEAT_MS).unref?.();

log(`listening on ws://localhost:${server.port}/ws`);

export { server };
