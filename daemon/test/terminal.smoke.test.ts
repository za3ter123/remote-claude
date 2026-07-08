/**
 * Smoke test for the term.* protocol (TerminalManager): spawns a real shell
 * via the daemon, sends input, asserts output streams back, and confirms
 * term.exit fires on close. Mirrors daemon.smoke.test.ts's fake-relay +
 * real E2E-handshake harness; never touches the `claude` CLI.
 */
import { test, expect, beforeAll, afterAll } from 'bun:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Server, ServerWebSocket } from 'bun'
import { startDaemon } from '../src/daemon'
import * as e2e from '../src/crypto/e2e'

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
  const frame = await e2e.encryptPayload(keys.c2d, payload, sendCounter, undefined)
  socket?.send(JSON.stringify({ type: 'msg', payload: frame }))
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
        void e2e
          .decryptPayload(keys.d2c, { enc: p.enc as string }, undefined)
          .then((d) => {
            if (d.counter <= recvCounter) return
            recvCounter = d.counter
            emit(d.payload as Record<string, unknown>)
          })
          .catch(() => {})
      },
    },
  })

  const url = `ws://localhost:${server.port}/ws`
  const stateDir = join(tmpdir(), `rc-daemon-term-smoke-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  startDaemon({ relayUrl: url, defaultCwd: process.cwd(), pairCode: 'TERM01', stateDir })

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
}, 10000)

afterAll(() => {
  server?.stop(true)
})

test('term.open spawns a shell and replies term.opened with a termId', async () => {
  await send({ kind: 'term.open', reqId: 'r1' })
  const opened = await onPayload((p) => p.kind === 'term.opened' && p.reqId === 'r1')
  expect(typeof opened.termId).toBe('string')
})

test('term.input reaches the shell and output streams back as term.data', async () => {
  const opened = await onPayload((p) => p.kind === 'term.opened' && p.reqId === 'r1')
  const termId = opened.termId as string

  await send({ kind: 'term.input', termId, data: 'echo rc-terminal-smoke\n' })

  const start = Date.now()
  let buf = ''
  while (!buf.includes('rc-terminal-smoke') && Date.now() - start < 5000) {
    const chunk = payloads.find((p) => p.kind === 'term.data' && p.termId === termId && typeof p.data === 'string')
    if (chunk) buf = payloads.filter((p) => p.kind === 'term.data' && p.termId === termId).map((p) => p.data as string).join('')
    if (!buf.includes('rc-terminal-smoke')) await Bun.sleep(50)
  }
  expect(buf).toContain('rc-terminal-smoke')
}, 10000)

test('term.close kills the shell and emits term.exit', async () => {
  const opened = await onPayload((p) => p.kind === 'term.opened' && p.reqId === 'r1')
  const termId = opened.termId as string

  await send({ kind: 'term.close', termId })
  const exit = await onPayload((p) => p.kind === 'term.exit' && p.termId === termId)
  expect(typeof exit.code).toBe('number')
}, 10000)
