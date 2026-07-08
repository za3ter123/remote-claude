/**
 * Smoke test: fake relay (local WS server) + fake claude (stub via CLAUDE_CMD).
 * Asserts the handshake, session spawn, event flow both directions, and the
 * permission bridge. Never touches the real claude CLI.
 *
 * Since M2 the daemon refuses plaintext app payloads, so the fake client here
 * performs the real pair.hello/pair.ack ephemeral-ECDH handshake in beforeAll,
 * then `send()` transparently encrypts (c2d) and every inbound `enc` frame is
 * transparently decrypted (d2c) back into `payloads` — leaving the individual
 * test bodies expressed in plaintext exactly as before.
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

// Deferred value: resolves when a matching daemon->relay payload arrives.
function waiter<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

let server: Server
let socket: ServerWebSocket<unknown> | null = null
let helloFrame: Frame | null = null
const payloads: Record<string, unknown>[] = []
const listeners: Array<(p: Record<string, unknown>) => void> = []

// E2E session state for the fake client.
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
  if (existing) {
    w.resolve(existing)
  } else {
    listeners.push((p) => {
      if (pred(p)) w.resolve(p)
    })
  }
  return w.promise
}

// Plaintext send (pairing frames only).
function sendRaw(payload: Record<string, unknown>) {
  socket?.send(JSON.stringify({ type: 'msg', payload }))
}

// Encrypted send — mirrors a real client: sessionId travels on the outer frame
// as AEAD associated data, the body is sealed under the c2d direction key.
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
          helloFrame = frame
          ws.send(JSON.stringify({ type: 'hello.ok', peers: [] }))
          return
        }
        if (frame.type !== 'msg') return
        const p = frame.payload as Record<string, unknown>
        // Plaintext control frames (pair.ack) pass straight through; encrypted
        // frames are decrypted with the d2c key before the tests observe them.
        if (typeof p.enc !== 'string') {
          emit(p)
          return
        }
        const sessionId = typeof p.sessionId === 'string' ? p.sessionId : undefined
        void e2e
          .decryptPayload(keys.d2c, { enc: p.enc as string }, sessionId)
          .then((d) => {
            if (d.counter <= recvCounter) return // replay / already seen
            recvCounter = d.counter
            emit(d.payload as Record<string, unknown>)
          })
          .catch(() => {
            /* undecryptable frame — ignore in smoke test */
          })
      },
    },
  })

  process.env.CLAUDE_CMD = `bun "${STUB}"`
  const url = `ws://localhost:${server.port}/ws`
  const stateDir = join(tmpdir(), `rc-daemon-smoke-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  startDaemon({ relayUrl: url, defaultCwd: process.cwd(), pairCode: 'ABC234', stateDir })

  // Wait for the daemon to connect + send hello.
  const start = Date.now()
  while (!socket && Date.now() - start < 3000) await Bun.sleep(20)

  // Perform the pairing handshake so every subsequent app payload is encrypted.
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

test('daemon sends a valid hello handshake', async () => {
  expect(helloFrame).not.toBeNull()
  expect(helloFrame!.role).toBe('daemon')
  expect(helloFrame!.name).toBeString()
  expect(String(helloFrame!.pairCode)).toHaveLength(6)
})

test('session.start spawns fake claude and streams events back', async () => {
  await send({ kind: 'session.start', cwd: null })

  const started = await onPayload((p) => p.kind === 'session.started')
  expect(started.sessionId).toBe('s1')

  // The stub emits a system init event on spawn.
  const init = await onPayload(
    (p) => p.kind === 'session.event' && (p.event as Frame)?.subtype === 'init',
  )
  expect((init.event as Frame).type).toBe('system')
})

test('session.meta is emitted from the init event with real field names', async () => {
  const meta = await onPayload((p) => p.kind === 'session.meta')
  expect(meta.model).toBe('claude-test[1m]')
  expect(meta.permissionMode).toBe('default')
  expect(meta.slashCommands).toEqual(['compact', 'model', 'context'])
  expect(meta.skills).toEqual(['caveman'])
  expect(meta.claudeSessionId).toBe('fake-1')
})

test('input reaches stdin and assistant event flows back', async () => {
  await send({ kind: 'session.input', sessionId: 's1', text: 'hello' })
  const asst = await onPayload(
    (p) => p.kind === 'session.event' && (p.event as Frame)?.type === 'assistant',
  )
  const content = (asst.event as { message: { content: Array<{ text: string }> } }).message.content
  expect(content[0].text).toBe('echo:hello')
})

test('session.usage is computed from usage fields against the 1M window', async () => {
  const usage = await onPayload((p) => p.kind === 'session.usage')
  // 10000 + 40000 + 0 + 5 = 50005 tokens; model id has [1m] -> 1M window.
  expect(usage.totalTokens).toBe(50005)
  expect(usage.contextWindow).toBe(1_000_000)
  expect(usage.ctxPct).toBe(5)
})

test('permission request is bridged and allow round-trips', async () => {
  const perm = await onPayload((p) => p.kind === 'permission.request')
  expect(perm.toolName).toBe('Bash')
  await send({ kind: 'permission.response', sessionId: 's1', requestId: perm.requestId, allow: true })

  const result = await onPayload(
    (p) => p.kind === 'session.event' && (p.event as Frame)?.type === 'result',
  )
  expect((result.event as Frame).allowed).toBe(true)
})

test('sessions.list reports live session state', async () => {
  await send({ kind: 'sessions.list' })
  const state = await onPayload((p) => p.kind === 'sessions.state')
  const sessions = state.sessions as Array<{ sessionId: string; alive: boolean }>
  expect(sessions.find((s) => s.sessionId === 's1')?.alive).toBe(true)
})
