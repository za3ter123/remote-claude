/**
 * Smoke test for M3.5 session.resume: spawns the fake-claude stub with
 * `--resume <id>` and asserts the daemon streams session.started with the
 * real (stub-reported) id plus the resumed session's events — and that a
 * second resume of the same id does NOT respawn the process.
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
const payloads: Record<string, unknown>[] = []
const listeners: Array<(p: Record<string, unknown>) => void> = []

let keys: e2e.DirectionalKeys
let sendCounter = 0
let recvCounter = 0

function emit(p: Record<string, unknown>) {
  payloads.push(p)
  for (const l of listeners) l(p)
}

function onPayload(pred: (p: Record<string, unknown>) => boolean) {
  const w = waiter<Record<string, unknown>>()
  const existing = payloads.find(pred)
  if (existing) w.resolve(existing)
  else listeners.push((p) => { if (pred(p)) w.resolve(p) })
  return w.promise
}

function sendRaw(payload: Record<string, unknown>) {
  socket?.send(JSON.stringify({ type: 'msg', payload }))
}

async function send(payload: Record<string, unknown>) {
  sendCounter += 1
  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : undefined
  const frame = await e2e.encryptPayload(keys.c2d, payload, sendCounter, sessionId)
  const wire: Record<string, unknown> = { ...frame }
  if (sessionId) wire.sessionId = sessionId
  socket?.send(JSON.stringify({ type: 'msg', payload: wire }))
}

beforeAll(async () => {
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
          return
        }
        if (frame.type !== 'msg') return
        const p = frame.payload as Record<string, unknown>
        if (typeof p.enc !== 'string') {
          emit(p)
          return
        }
        if (!keys) return // encrypted push arrived before our own key derivation finished — drop it
        const sessionId = typeof p.sessionId === 'string' ? p.sessionId : undefined
        void e2e
          .decryptPayload(keys.d2c, { enc: p.enc as string }, sessionId)
          .then((d) => {
            if (d.counter <= recvCounter) return
            recvCounter = d.counter
            emit(d.payload as Record<string, unknown>)
          })
          .catch(() => {})
      },
    },
  })

  process.env.CLAUDE_CMD = `bun "${STUB}"`
  const url = `ws://localhost:${server.port}/ws`
  const stateDir = join(tmpdir(), `rc-daemon-resume-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  startDaemon({ relayUrl: url, defaultCwd: process.cwd(), pairCode: 'RESUME1', stateDir })

  const start = Date.now()
  while (!socket && Date.now() - start < 3000) await Bun.sleep(20)

  const clientId = await e2e.generateKeyPair()
  const clientEph = await e2e.generateKeyPair()
  const clientNonce = await e2e.generateNonce()
  sendRaw({
    kind: 'pair.hello',
    ephPub: await e2e.pubKeyToB64(clientEph.publicKey),
    idPub: await e2e.pubKeyToB64(clientId.publicKey),
    nonce: await e2e.pubKeyToB64(clientNonce),
  })
  const ack = await onPayload((p) => p.kind === 'pair.ack')
  keys = await e2e.deriveSessionKeys(
    clientEph.privateKey,
    await e2e.pubKeyFromB64(ack.ephPub as string),
    clientId.publicKey,
    await e2e.pubKeyFromB64(ack.idPub as string),
    clientNonce,
    await e2e.pubKeyFromB64(ack.nonce as string),
  )
})

afterAll(() => {
  server?.stop(true)
})

test('session.resume spawns claude --resume <id> and streams session.started with that id', async () => {
  await send({ kind: 'session.resume', sessionId: 'resume-abc-123', cwd: process.cwd() })

  const started = await onPayload((p) => p.kind === 'session.started')
  expect(started.sessionId).toBe('resume-abc-123')

  const init = await onPayload(
    (p) => p.kind === 'session.event' && (p.event as Frame)?.subtype === 'init',
  )
  const event = init.event as Frame
  expect(event.session_id).toBe('resume-abc-123')
  const args = event.args as string[]
  expect(args).toContain('--resume')
  expect(args[args.indexOf('--resume') + 1]).toBe('resume-abc-123')
  expect(args).toContain('--output-format')
})

test('resuming an already-live session re-announces it instead of respawning', async () => {
  const payloadsBefore = payloads.length
  await send({ kind: 'session.resume', sessionId: 'resume-abc-123', cwd: process.cwd() })

  const started = await new Promise<Record<string, unknown>>((resolve) => {
    let seen = 0
    listeners.push((p) => {
      if (p.kind === 'session.started' && p.sessionId === 'resume-abc-123') {
        seen += 1
        if (seen >= 1) resolve(p)
      }
    })
  })
  expect(started.sessionId).toBe('resume-abc-123')

  // No second init event should appear (no respawn) — only the one already recorded.
  const initCount = payloads
    .slice(0)
    .filter((p) => p.kind === 'session.event' && (p.event as Frame)?.subtype === 'init').length
  expect(initCount).toBe(1)
  expect(payloads.length).toBeGreaterThan(payloadsBefore)
})
