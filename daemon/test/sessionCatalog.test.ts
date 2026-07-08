/**
 * Unit tests for the M3.5 session catalog scanner (sessions.discover).
 * Builds a fixture tree mirroring `~/.claude/projects/<encoded-cwd>/<id>.jsonl`
 * plus a `.claude/state/*.jsonl` log file that must be excluded.
 */
import { test, expect, describe } from 'bun:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverSessions } from '../src/sessionCatalog'

async function mktemp(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'session-catalog-test-'))
}

function line(rec: Record<string, unknown>): string {
  return JSON.stringify(rec) + '\n'
}

describe('discoverSessions', () => {
  test('catalogs real sessions, skips state logs, sorts by lastActivity desc', async () => {
    const root = await mktemp()
    const projectDir = join(root, 'C--Users-Win-projects-demo')
    await mkdir(projectDir, { recursive: true })

    // Session A: older, 2 user messages.
    const aLines =
      line({ type: 'system', subtype: 'init', cwd: 'C:\\Users\\Win\\projects\\demo', timestamp: '2026-01-01T00:00:00.000Z' }) +
      line({
        type: 'user',
        message: { role: 'user', content: 'first message about widgets' },
        cwd: 'C:\\Users\\Win\\projects\\demo',
        timestamp: '2026-01-01T00:00:01.000Z',
      }) +
      line({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
        timestamp: '2026-01-01T00:00:02.000Z',
      }) +
      line({
        type: 'user',
        message: { role: 'user', content: 'second message' },
        timestamp: '2026-01-01T00:00:03.000Z',
      })
    await writeFile(join(projectDir, 'session-a.jsonl'), aLines)

    // Session B: newer, 1 user message, array-content shape.
    const bLines =
      line({ type: 'system', subtype: 'init', cwd: 'C:\\Users\\Win\\projects\\demo', timestamp: '2026-06-01T00:00:00.000Z' }) +
      line({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'array content first msg' }] },
        cwd: 'C:\\Users\\Win\\projects\\demo',
        timestamp: '2026-06-01T00:00:01.000Z',
      })
    await writeFile(join(projectDir, 'session-b.jsonl'), bLines)

    // State log: has no `message` field records — must be excluded even outside .claude/state,
    // but also verify the .claude/state path itself is excluded.
    const stateDir = join(projectDir, '.claude', 'state')
    await mkdir(stateDir, { recursive: true })
    await writeFile(
      join(stateDir, 'changed-files.jsonl'),
      line({ type: 'user', message: { role: 'user', content: 'hidden' }, cwd: 'C:\\x', timestamp: '2026-12-01T00:00:00.000Z' }),
    )

    const sessions = await discoverSessions(root)

    expect(sessions).toHaveLength(2)
    expect(sessions[0].id).toBe('session-b')
    expect(sessions[0].title).toBe('array content first msg')
    expect(sessions[0].cwd).toBe('C:\\Users\\Win\\projects\\demo')
    expect(sessions[0].messageCount).toBe(1)
    expect(sessions[1].id).toBe('session-a')
    expect(sessions[1].title).toBe('first message about widgets')
    expect(sessions[1].messageCount).toBe(2)
    // lastActivity sorted desc.
    expect(sessions[0].lastActivity).toBeGreaterThan(sessions[1].lastActivity)

    await rm(root, { recursive: true, force: true })
  })

  test('malformed jsonl is skipped, not fatal', async () => {
    const root = await mktemp()
    const projectDir = join(root, 'C--Users-Win-projects-broken')
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, 'broken.jsonl'), 'not json at all\n{"partial":\n')

    const sessions = await discoverSessions(root)
    expect(sessions).toHaveLength(0)

    await rm(root, { recursive: true, force: true })
  })

  test('missing root directory returns empty catalog, no throw', async () => {
    const sessions = await discoverSessions(join(tmpdir(), 'does-not-exist-' + Date.now()))
    expect(sessions).toEqual([])
  })
})
