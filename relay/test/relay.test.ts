import { test, expect, beforeAll, afterAll } from "bun:test";

// Boot the relay on a random port in a child process, then drive it with real WS clients.
let proc: ReturnType<typeof Bun.spawn>;
let PORT = 0;

const relayPath = new URL("../src/relay.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

async function pickPort(): Promise<number> {
  const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const p = s.port;
  s.stop(true);
  return p;
}

function open(url: string): Promise<WebSocket> {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.onopen = () => res(ws);
    ws.onerror = (e) => rej(e);
  });
}

// Wait for the next JSON frame matching an optional predicate.
function next(ws: WebSocket, match?: (m: any) => boolean, timeoutMs = 2000): Promise<any> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("timeout waiting for frame")), timeoutMs);
    const on = (ev: MessageEvent) => {
      const m = JSON.parse(ev.data as string);
      if (!match || match(m)) {
        clearTimeout(t);
        ws.removeEventListener("message", on);
        res(m);
      }
    };
    ws.addEventListener("message", on);
  });
}

beforeAll(async () => {
  PORT = await pickPort();
  proc = Bun.spawn(["bun", "run", relayPath], {
    env: { ...process.env, PORT: String(PORT) },
    stdout: "inherit",
    stderr: "inherit",
  });
  // Poll health endpoint until the server is up.
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/`);
      if (r.ok) {
        const j = await r.json();
        expect(j).toEqual({ ok: true, service: "relay" });
        return;
      }
    } catch {}
    await Bun.sleep(50);
  }
  throw new Error("relay did not start");
});

afterAll(() => {
  proc?.kill();
});

test("hello.ok, bidirectional msg forwarding, peer notifications", async () => {
  const code = "ROOM01";
  const url = `ws://127.0.0.1:${PORT}/ws`;

  // Daemon joins first.
  const daemon = await open(url);
  daemon.send(JSON.stringify({ type: "hello", role: "daemon", pairCode: code, name: "win-pc" }));
  const dHello = await next(daemon, (m) => m.type === "hello.ok");
  expect(dHello.peers).toEqual([]);

  // Client joins -> gets hello.ok listing the daemon.
  const client = await open(url);
  const daemonSeesJoin = next(daemon, (m) => m.type === "peer");
  client.send(JSON.stringify({ type: "hello", role: "client", pairCode: code, name: "phone" }));
  const cHello = await next(client, (m) => m.type === "hello.ok");
  expect(cHello.peers).toEqual(["daemon"]);

  // Daemon is notified of the client join.
  const joinNote = await daemonSeesJoin;
  expect(joinNote).toEqual({ type: "peer", event: "join", role: "client" });

  // client -> daemon forwarding.
  const daemonRecv = next(daemon, (m) => m.type === "msg");
  client.send(JSON.stringify({ type: "msg", payload: { kind: "session.start", cwd: null } }));
  const gotByDaemon = await daemonRecv;
  expect(gotByDaemon.payload).toEqual({ kind: "session.start", cwd: null });

  // daemon -> client forwarding.
  const clientRecv = next(client, (m) => m.type === "msg");
  daemon.send(JSON.stringify({ type: "msg", payload: { kind: "session.started", sessionId: "s1", cwd: "C:/x" } }));
  const gotByClient = await clientRecv;
  expect(gotByClient.payload).toEqual({ kind: "session.started", sessionId: "s1", cwd: "C:/x" });

  // Leave notification.
  const leaveNote = next(daemon, (m) => m.type === "peer" && m.event === "leave");
  client.close();
  const gotLeave = await leaveNote;
  expect(gotLeave).toEqual({ type: "peer", event: "leave", role: "client" });

  daemon.close();
});

test("bad hello is rejected with error frame", async () => {
  const url = `ws://127.0.0.1:${PORT}/ws`;
  const ws = await open(url);
  const err = next(ws, (m) => m.type === "error");
  ws.send(JSON.stringify({ type: "hello", role: "daemon", pairCode: "short" })); // <6 chars
  const m = await err;
  expect(m.code).toBe("bad-hello");
});
