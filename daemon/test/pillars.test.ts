/**
 * Unit tests for the M3 pillars (fs.list/fs.read, http.fetch, screen.shot).
 * Exercises PillarsHandler directly with a fake-relay emit collector —
 * mirrors daemon.smoke.test.ts's approach without needing the full WS stack.
 */
import { test, expect, describe } from 'bun:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import type { Server } from 'bun'
import { PillarsHandler } from '../src/pillars'

/** A PillarsHandler plus a plain array standing in for the relay's outbox. */
function harness(roots: string[], defaultCwd: string, httpMaxBytes?: number) {
  const sent: Record<string, unknown>[] = []
  const pillars = new PillarsHandler(roots, defaultCwd, (p) => sent.push(p), httpMaxBytes)
  return { pillars, sent }
}

function last(sent: Record<string, unknown>[]): Record<string, unknown> {
  return sent[sent.length - 1]
}

describe('fs.list', () => {
  test('lists a temp dir fixture', async () => {
    const dir = await mktemp()
    await writeFile(join(dir, 'a.txt'), 'hi')
    await mkdir(join(dir, 'sub'))
    const { pillars, sent } = harness([dir], dir)

    await pillars.handle({ kind: 'fs.list', reqId: 'q1', path: null })

    const res = last(sent)
    expect(res.kind).toBe('fs.listing')
    expect(res.reqId).toBe('q1')
    const entries = res.entries as Array<{ name: string; dir: boolean; size: number }>
    const file = entries.find((e) => e.name === 'a.txt')
    const sub = entries.find((e) => e.name === 'sub')
    expect(file?.dir).toBe(false)
    expect(file?.size).toBe(2)
    expect(sub?.dir).toBe(true)

    await rm(dir, { recursive: true, force: true })
  })
})

describe('fs.read', () => {
  test('chunk roundtrip with offset paging, correct total and mime', async () => {
    const dir = await mktemp()
    const content = 'hello world, this is a chunk test fixture'
    const file = join(dir, 'note.txt')
    await writeFile(file, content)
    const { pillars, sent } = harness([dir], dir)

    await pillars.handle({ kind: 'fs.read', reqId: 'r1', path: file, offset: 0, maxBytes: 5 })
    const first = last(sent)
    expect(first.kind).toBe('fs.chunk')
    expect(first.total).toBe(content.length)
    expect(first.mime).toBe('text/plain')
    const firstText = Buffer.from(first.dataB64 as string, 'base64').toString()
    expect(firstText).toBe(content.slice(0, 5))

    await pillars.handle({ kind: 'fs.read', reqId: 'r2', path: file, offset: 5, maxBytes: 999 })
    const second = last(sent)
    const secondText = Buffer.from(second.dataB64 as string, 'base64').toString()
    expect(secondText).toBe(content.slice(5))
    expect(firstText + secondText).toBe(content)

    await rm(dir, { recursive: true, force: true })
  })
})

describe('root escape', () => {
  test('relative .. escape is rejected', async () => {
    const dir = await mktemp()
    const { pillars, sent } = harness([dir], dir)
    await pillars.handle({ kind: 'fs.list', reqId: 'e1', path: join(dir, '..') })
    const res = last(sent)
    expect(res.kind).toBe('fs.error')
    expect(res.reqId).toBe('e1')
  })

  test('absolute path outside root is rejected', async () => {
    const dir = await mktemp()
    const { pillars, sent } = harness([dir], dir)
    await pillars.handle({ kind: 'fs.list', reqId: 'e2', path: homedir() })
    const res = last(sent)
    expect(res.kind).toBe('fs.error')
    expect(res.reqId).toBe('e2')
  })
})

describe('http.fetch', () => {
  let server: Server
  const bodyText = 'x'.repeat(1000)

  test('roundtrips status and body from a local fixture server', async () => {
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === '/big') return new Response(bodyText, { status: 200 })
        return new Response('ok', { status: 201, headers: { 'x-test': 'yes' } })
      },
    })
    const { pillars, sent } = harness([process.cwd()], process.cwd())

    await pillars.handle({ kind: 'http.fetch', reqId: 'h1', port: server.port, path: '/', method: 'GET' })
    const res = last(sent)
    expect(res.kind).toBe('http.response')
    expect(res.status).toBe(201)
    expect((res.headers as Record<string, string>)['x-test']).toBe('yes')
    expect(Buffer.from(res.bodyB64 as string, 'base64').toString()).toBe('ok')

    server.stop(true)
  })

  test('response over the injected cap becomes http.error', async () => {
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch() {
        return new Response(bodyText, { status: 200 })
      },
    })
    const { pillars, sent } = harness([process.cwd()], process.cwd(), 10)

    await pillars.handle({ kind: 'http.fetch', reqId: 'h2', port: server.port, path: '/big' })
    const res = last(sent)
    expect(res.kind).toBe('http.error')
    expect(res.reqId).toBe('h2')

    server.stop(true)
  })

  test('invalid port is rejected', async () => {
    const { pillars, sent } = harness([process.cwd()], process.cwd())
    await pillars.handle({ kind: 'http.fetch', reqId: 'h3', port: 70000, path: '/' })
    const res = last(sent)
    expect(res.kind).toBe('http.error')
  })
})

describe('screen.shot', () => {
  test.if(process.platform === 'win32')('captures a real PNG with sane dimensions', async () => {
    const { pillars, sent } = harness([process.cwd()], process.cwd())
    await pillars.handle({ kind: 'screen.shot', reqId: 's1' })
    const res = last(sent)
    expect(res.kind).toBe('screen.image')
    expect(res.mime).toBe('image/png')
    const buf = Buffer.from(res.dataB64 as string, 'base64')
    // PNG signature.
    expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(res.width as number).toBeGreaterThan(0)
    expect(res.height as number).toBeGreaterThan(0)
    expect(res.width as number).toBeLessThanOrEqual(1600)
    expect(res.height as number).toBeLessThanOrEqual(1600)
  }, 15_000)

  test('out-of-range display index errors', async () => {
    const { pillars, sent } = harness([process.cwd()], process.cwd())
    await pillars.handle({ kind: 'screen.shot', reqId: 's2', display: 99 })
    const res = last(sent)
    // win32: PS script rejects the index; elsewhere: unsupported-platform error.
    expect(res.kind).toBe('screen.error')
  }, 15_000)
})

async function mktemp(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'pillars-test-'))
}
