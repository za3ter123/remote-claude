/**
 * M3.5 session catalog: scans `~/.claude/projects/**\/*.jsonl` (the Claude
 * Code session store) and summarizes each real session for the client's
 * sidebar. See PROTOCOL.md M3.5 additions. Never throws — a malformed or
 * huge file degrades to a best-effort entry (or is skipped), it never
 * crashes discovery.
 */

import { open, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, relative, sep } from 'node:path'

export interface SessionCatalogEntry {
  id: string
  cwd: string
  title: string
  lastActivity: number
  messageCount: number
}

const CATALOG_CAP = 60
const TITLE_MAX_LEN = 80
const LARGE_FILE_BYTES = 25 * 1024 * 1024
const LARGE_FILE_PEEK_BYTES = 8192

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Extract plain text from a user message's `content` — string or array-of-parts shape. */
function firstUserText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string'
        ? (part as Record<string, unknown>).text as string
        : ''))
      .join(' ')
      .trim()
  }
  return ''
}

/** True when `file`'s path (relative to `root`) passes through a `.claude/state` dir. */
function isUnderClaudeState(root: string, file: string): boolean {
  const segs = relative(root, file).split(sep)
  for (let i = 0; i < segs.length - 1; i++) {
    if (segs[i] === '.claude' && segs[i + 1] === 'state') return true
  }
  return false
}

function idFor(file: string): string {
  return basename(file, '.jsonl')
}

/** Recursively collect every `.jsonl` path under `root`. Unreadable dirs are skipped, not fatal. */
async function walkJsonl(root: string): Promise<string[]> {
  const out: string[] = []
  async function walk(dir: string): Promise<void> {
    let entries: Awaited<ReturnType<typeof readdir>>
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(full)
    }
  }
  await walk(root)
  return out
}

/** Best-effort entry for a file too large to fully parse: peek the head for cwd, use mtime. */
async function largeFileEntry(file: string, sizeMtimeMs: number): Promise<SessionCatalogEntry> {
  let cwd = ''
  try {
    const handle = await open(file, 'r')
    try {
      const buf = Buffer.alloc(LARGE_FILE_PEEK_BYTES)
      const { bytesRead } = await handle.read(buf, 0, LARGE_FILE_PEEK_BYTES, 0)
      const head = buf.subarray(0, bytesRead).toString('utf8')
      const match = head.match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/)
      if (match) cwd = match[1].replace(/\\\\/g, '\\')
    } finally {
      await handle.close()
    }
  } catch {
    // Peek failed — leave cwd blank, entry is still useful via id/mtime.
  }
  return { id: idFor(file), cwd, title: '(large session)', lastActivity: sizeMtimeMs, messageCount: 0 }
}

/** Parse one session jsonl into a catalog entry, or null if it's not a real session. */
async function parseSessionFile(file: string): Promise<SessionCatalogEntry | null> {
  try {
    const st = await stat(file)
    if (st.size > LARGE_FILE_BYTES) return largeFileEntry(file, st.mtimeMs)

    const raw = await readFile(file, 'utf8')
    let cwd = ''
    let title = ''
    let lastTs = 0
    let userCount = 0
    let sawMessage = false

    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let rec: Record<string, unknown>
      try {
        rec = JSON.parse(trimmed)
      } catch {
        continue
      }
      if (!cwd && typeof rec.cwd === 'string') cwd = rec.cwd
      const message = rec.message
      if (message && typeof message === 'object') {
        sawMessage = true
        const msg = message as Record<string, unknown>
        if (msg.role === 'user') {
          userCount += 1
          if (!title) {
            const text = firstUserText(msg.content)
            if (text) title = text.slice(0, TITLE_MAX_LEN)
          }
        }
      }
      if (typeof rec.timestamp === 'string') {
        const t = Date.parse(rec.timestamp)
        if (Number.isFinite(t) && t > lastTs) lastTs = t
      }
    }

    if (!sawMessage || userCount === 0 || !cwd) return null
    return {
      id: idFor(file),
      cwd,
      title: title || '(untitled session)',
      lastActivity: lastTs || st.mtimeMs,
      messageCount: userCount,
    }
  } catch (err) {
    console.error(`[sessions] skipping unreadable file ${file}:`, messageOf(err))
    return null
  }
}

/** Scan the Claude session store and return the 60 most recent real sessions, newest first. */
export async function discoverSessions(
  root: string = join(homedir(), '.claude', 'projects'),
): Promise<SessionCatalogEntry[]> {
  const files = await walkJsonl(root)
  const entries: SessionCatalogEntry[] = []
  for (const file of files) {
    if (isUnderClaudeState(root, file)) continue
    const entry = await parseSessionFile(file)
    if (entry) entries.push(entry)
  }
  entries.sort((a, b) => b.lastActivity - a.lastActivity)
  return entries.slice(0, CATALOG_CAP)
}
