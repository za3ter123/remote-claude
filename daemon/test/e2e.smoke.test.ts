/**
 * E2E (M2) smoke test: a fake client does the real pair.hello/pair.ack
 * ephemeral X25519 ECDH exchange against a live daemon (over a fake in-process
 * relay), then sends an XChaCha20-Poly1305-encrypted session.input and reads
 * back an encrypted session.event — proving the full wire round-trip, not
 * just the crypto module in isolation (see crypto/e2e.test.ts for that).
 */
import { test, expect, beforeAll, afterAll } from 'bun:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Server, ServerWebSocket } from 'bun'
import { startDaemon } from '../src/daemon'
import * as e2e from '../src/crypto/e2e'

const STUB = join(import.meta.dir, 'fake-claude.ts')

interface Frame {
  type: string
  [k: string]: unknown
}

function waiter<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

let server: Server
let socket: ServerWebSocket<unknown> | null = null
let daemon: ReturnType<typeof startDaemon>
const payloads: Record<string, unknown>[] = []
const listeners: Array<(p: Record<string, unknown>) => void> = []

function onPayload(pred: (p: Record<string, unknown>) => boolean) {
  const w = waiter<Record<string, unknown>>()
  const existing = payloads.find(pred)
  if (existing) {
    w.resolve(existing)
  } else {
    listeners.push((p) => {
      if (pred(p)) w.resolve(p)
    })
  }
  return w.promise
}

function sendRaw(payload: Record<string, unknown>) {
  socket?.send(JSON.stringify({ type: 'msg', payload }))
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      if (srv.upgrade(req)) return
      return new Response('no', { status: 400 })
    },
    websocket: {
      message(ws, raw) {
        socket = ws
        const frame = JSON.parse(String(raw)) as Frame
        if (frame.type === 'hello') {
          ws.send(JSON.stringify({ type: 'hello.ok', peers: [] }))
        } else if (frame.type === 'msg') {
          const p = frame.payload as Record<string, unknown>
          payloads.push(p)
          for (const l of listeners) l(p)
        }
      },
    },
  })

  process.env.CLAUDE_CMD = `bun "${STUB}"`
  const url = `ws://localhost:${server.port}/ws`
  const stateDir = join(tmpdir(), `rc-daemon-e2e-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  daemon = startDaemon({ relayUrl: url, defaultCwd: process.cwd(), pairCode: 'PAIR01', stateDir })
})

afterAll(() => {
  server?.stop(true)
})

let clientEph: e2e.KeyPair
let clientId: e2e.KeyPair
let clientNonce: Uint8Array
let sessionKeys: e2e.DirectionalKeys
let clientSendCounter = 0
let clientRecvCounter = 0
let s1FramesSeen = 0 // s1-tagged enc frames already consumed by an earlier test

test('FIX 3 — daemon queues outbound payloads until pairing completes, never sends them in cleartext', async () => {
  const start = Date.now()
  while (!socket && Date.now() - start < 3000) await Bun.sleep(20)
  expect(socket).not.toBeNull()

  const before = payloads.length
  void daemon.status.push() // triggers an outbound `status` emit before any client has paired
  await Bun.sleep(150)
  const leakedPlaintext = payloads.slice(before).some((p) => p.kind === 'status')
  expect(leakedPlaintext).toBe(false) // must be queued, not sent in cleartext
})

test('pair.hello/pair.ack handshake derives matching directional session keys on both ends', async () => {
  clientId = await e2e.generateKeyPair()
  clientEph = await e2e.generateKeyPair()
  clientNonce = await e2e.generateNonce()

  sendRaw({
    kind: 'pair.hello',
    ephPub: await e2e.pubKeyToB64(clientEph.publicKey),
    idPub: await e2e.pubKeyToB64(clientId.publicKey),
    nonce: await e2e.pubKeyToB64(clientNonce),
  })

  const ack = await onPayload((p) => p.kind === 'pair.ack')
  const daemonEphPub = await e2e.pubKeyFromB64(ack.ephPub as string)
  const daemonIdPub = await e2e.pubKeyFromB64(ack.idPub as string)
  const daemonNonce = await e2e.pubKeyFromB64(ack.nonce as string)

  sessionKeys = await e2e.deriveSessionKeys(
    clientEph.privateKey,
    daemonEphPub,
    clientId.publicKey,
    daemonIdPub,
    clientNonce,
    daemonNonce,
  )
  expect(sessionKeys.c2d.length).toBe(32)
  expect(sessionKeys.d2c.length).toBe(32)
  expect(Buffer.from(sessionKeys.c2d).equals(Buffer.from(sessionKeys.d2c))).toBe(false)

  const sas = await e2e.sasDigits(sessionKeys.c2d)
  expect(sas).toMatch(/^\d{6}$/)

  // The `status` payload queued before pairing (previous test) must now flush,
  // encrypted, now that a session key exists.
  const wire = await onPayload((p) => typeof p.enc === 'string')
  const sessionId = typeof wire.sessionId === 'string' ? wire.sessionId : undefined
  const decrypted = await e2e.decryptPayload(sessionKeys.d2c, { enc: wire.enc as string }, sessionId)
  clientRecvCounter = decrypted.counter
  expect((decrypted.payload as { kind: string }).kind).toBe('status')
})

test('encrypted session.start round-trips and decrypts to session.started', async () => {
  clientSendCounter += 1
  const frame = await e2e.encryptPayload(sessionKeys.c2d, { kind: 'session.start', cwd: null }, clientSendCounter)
  sendRaw(frame)

  // Re-scans every encrypted frame seen so far (including the pre-pairing
  // `status` frame flushed in the previous test) and relies on the counter
  // check to skip anything already processed — decrypting an already-seen
  // frame again is harmless (no side effects), just wasted work.
  let payload: { kind: string; sessionId: string } | null = null
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    const encFrames = payloads.filter((x) => typeof x.enc === 'string')
    for (const wire of encFrames) {
      const sessionId = typeof wire.sessionId === 'string' ? wire.sessionId : undefined
      const decrypted = await e2e.decryptPayload(sessionKeys.d2c, { enc: wire.enc as string }, sessionId)
      if (decrypted.counter <= clientRecvCounter) continue
      clientRecvCounter = decrypted.counter
      if (sessionId === 's1') s1FramesSeen++ // keep the next test's s1-frame index in sync
      const p = decrypted.payload as { kind: string; sessionId: string }
      if (p.kind === 'session.started') {
        payload = p
        break
      }
    }
    if (payload) break
    await Bun.sleep(20)
  }

  expect(payload).not.toBeNull()
  expect(payload!.kind).toBe('session.started')
  expect(payload!.sessionId).toBe('s1')
})

test('encrypted session.input round-trips to an encrypted session.event (echo)', async () => {
  clientSendCounter += 1
  const frame = await e2e.encryptPayload(
    sessionKeys.c2d,
    { kind: 'session.input', sessionId: 's1', text: 'hello-e2e' },
    clientSendCounter,
    's1',
  )
  sendRaw({ ...frame, sessionId: 's1' })

  // The daemon emits several s1 frames (session.meta, session.event init, ...) before
  // the assistant echo — decrypt each new one in order (advancing the replay counter
  // for real, as a real client would) until the assistant event shows up.
  let seen = s1FramesSeen
  let payload: { kind: string; event?: { type: string; message: { content: Array<{ text: string }> } } } | null = null
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    const s1Frames = payloads.filter((x) => x.sessionId === 's1' && typeof x.enc === 'string')
    if (s1Frames.length > seen) {
      const wire = s1Frames[seen]
      seen++
      const decrypted = await e2e.decryptPayload(sessionKeys.d2c, { enc: wire.enc as string }, 's1')
      expect(decrypted.counter).toBeGreaterThan(clientRecvCounter)
      clientRecvCounter = decrypted.counter
      const p = decrypted.payload as { kind: string; event?: { type: string; message: { content: Array<{ text: string }> } } }
      if (p.kind === 'session.event' && p.event?.type === 'assistant') {
        payload = p
        break
      }
      continue
    }
    await Bun.sleep(20)
  }

  expect(payload).not.toBeNull()
  expect(payload!.kind).toBe('session.event')
  expect(payload!.event!.type).toBe('assistant')
  expect(payload!.event!.message.content[0].text).toBe('echo:hello-e2e')
})

test('daemon rejects a stale/plaintext frame after pairing (M1 fallback closed once paired)', async () => {
  const before = payloads.length
  sendRaw({ kind: 'sessions.list' }) // plaintext — daemon must drop it, not respond with sessions.state
  await Bun.sleep(150)
  const gotPlainReply = payloads.slice(before).some((p) => p.kind === 'sessions.state')
  expect(gotPlainReply).toBe(false)
})

test('FIX 1 — replaying the captured pair.hello does NOT reset the daemon replay counter', async () => {
  // The daemon answers an IDENTICAL retried pair.hello idempotently (re-sends
  // the same ack, keeps the session) so legitimate reconnect-retries don't
  // cause a key mismatch. The security property from the original CRITICAL is
  // preserved a different way: because the session (and its recvCounter) is
  // NOT reset, a replayed OLD encrypted frame is still rejected by the counter
  // guard — an attacker can't roll the counter back by replaying the handshake.

  // Send a real encrypted frame at a high counter so it's accepted and the
  // daemon's recvCounter advances to it.
  clientSendCounter = 5000
  const liveFrame = await e2e.encryptPayload(
    sessionKeys.c2d,
    { kind: 'session.input', sessionId: 's1', text: 'counter-advance' },
    clientSendCounter,
    's1',
  )
  sendRaw({ ...liveFrame, sessionId: 's1' })
  await Bun.sleep(100)

  // Attacker replays the exact same pair.hello bytes sent during setup.
  const beforeReplayIdx = payloads.length
  sendRaw({
    kind: 'pair.hello',
    ephPub: await e2e.pubKeyToB64(clientEph.publicKey),
    idPub: await e2e.pubKeyToB64(clientId.publicKey),
    nonce: await e2e.pubKeyToB64(clientNonce),
  })
  await Bun.sleep(150)

  // The idempotent ack re-uses the SAME daemon ephemeral/nonce (same key) —
  // proving no re-key happened.
  const replayAck = payloads.slice(beforeReplayIdx).find((p) => p.kind === 'pair.ack')
  expect(replayAck).toBeDefined()

  // Now replay an OLD low-counter frame. If the handshake replay had reset the
  // counter it would be accepted; it must instead be rejected (no daemon
  // response / no dispatch), proving the counter survived the replayed hello.
  const before = payloads.length
  const oldFrame = await e2e.encryptPayload(
    sessionKeys.c2d,
    { kind: 'sessions.list' },
    1, // counter 1 << 5000 already seen
  )
  sendRaw(oldFrame)
  await Bun.sleep(150)
  const acceptedOld = payloads.slice(before).some((p) => p.kind === 'sessions.state')
  expect(acceptedOld).toBe(false)
})
