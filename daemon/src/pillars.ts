/**
 * M3 pillars: fs.list/fs.read (root-scoped file browsing), http.fetch
 * (localhost dev-server proxy), screen.shot (Windows screen capture).
 * See PROTOCOL.md M3 additions. Every handler catches its own errors and
 * replies with the matching `<ns>.error` frame — never crashes the daemon.
 */

import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { open, readdir, readFile, realpath, stat, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

type Emit = (payload: Record<string, unknown>) => void

const DEFAULT_CHUNK_BYTES = 262_144
const HTTP_MAX_BYTES = 5 * 1024 * 1024
const HTTP_TIMEOUT_MS = 15_000
const SCREENSHOT_TIMEOUT_MS = 10_000
const SCREENSHOT_MAX_SIDE = 1600

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.html': 'text/html',
  '.css': 'text/css',
}

/** Captures the primary/nth screen via .NET, downscaling in-script, then saves a PNG. */
const SCREENSHOT_PS1 = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$screens = [System.Windows.Forms.Screen]::AllScreens
if (__DISPLAY__ -lt 0 -or __DISPLAY__ -ge $screens.Length) { Write-Error "display index out of range"; exit 1 }
$bounds = $screens[__DISPLAY__].Bounds
$bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$g.Dispose()
$maxSide = __MAXSIDE__
if ($bmp.Width -gt $maxSide -or $bmp.Height -gt $maxSide) {
  $scale = [Math]::Min($maxSide / $bmp.Width, $maxSide / $bmp.Height)
  $newW = [Math]::Max(1, [Math]::Round($bmp.Width * $scale))
  $newH = [Math]::Max(1, [Math]::Round($bmp.Height * $scale))
  $resized = New-Object System.Drawing.Bitmap $bmp, $newW, $newH
  $bmp.Dispose()
  $bmp = $resized
}
$bmp.Save("__OUTPATH__", [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
`

const execFileP = promisify(execFile)

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function mimeFor(path: string): string {
  return MIME_BY_EXT[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

/** True when `candidate` is `root` or a descendant of it (case-insensitive on win32). */
function isInsideRoot(candidate: string, root: string): boolean {
  const onWin = process.platform === 'win32'
  const c = onWin ? candidate.toLowerCase() : candidate
  const r = onWin ? root.toLowerCase() : root
  const rootWithSep = r.endsWith(sep) ? r : r + sep
  return c === r || c.startsWith(rootWithSep)
}

/** Resolve+realpath a requested path and confirm it falls inside an allowed root. */
async function resolveSafe(target: string, roots: string[]): Promise<string> {
  if (/^\\\\/.test(target) || /^\/\//.test(target)) {
    throw new Error(`UNC paths not allowed: ${target}`)
  }
  let real: string
  try {
    real = await realpath(resolve(target))
  } catch {
    throw new Error(`path not found: ${target}`)
  }
  if (!roots.some((root) => isInsideRoot(real, root))) {
    throw new Error(`path outside allowed roots: ${target}`)
  }
  return real
}

/** Read the width/height straight out of the PNG IHDR chunk (no image deps). */
function pngDimensions(buf: Buffer): { width: number; height: number } {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

/** fetch() with a hard timeout and a byte cap enforced while streaming the body. */
async function fetchCapped(
  url: string,
  init: RequestInit,
  capBytes: number,
  timeoutMs: number,
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    const headers: Record<string, string> = {}
    res.headers.forEach((value, key) => {
      if (key.toLowerCase() !== 'set-cookie') headers[key] = value
    })
    const chunks: Uint8Array[] = []
    let size = 0
    const reader = res.body?.getReader()
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > capBytes) throw new Error(`response exceeds ${capBytes} byte cap`)
        chunks.push(value)
      }
    }
    return { status: res.status, headers, body: Buffer.concat(chunks) }
  } finally {
    clearTimeout(timer)
  }
}

export class PillarsHandler {
  private roots: string[]

  constructor(
    roots: string[],
    private defaultCwd: string,
    private emit: Emit,
    private httpMaxBytes: number = HTTP_MAX_BYTES,
  ) {
    this.roots = roots.map((r) => {
      try {
        return realpathSync(resolve(r))
      } catch {
        return resolve(r)
      }
    })
  }

  /** Route an fs / http / screen payload. Never throws. */
  async handle(payload: Record<string, unknown>): Promise<void> {
    try {
      switch (payload.kind) {
        case 'fs.list':
          await this.fsList(payload)
          break
        case 'fs.read':
          await this.fsRead(payload)
          break
        case 'http.fetch':
          await this.httpFetch(payload)
          break
        case 'screen.shot':
          await this.screenShot(payload)
          break
      }
    } catch (err) {
      // Safety net only — each handler above already catches its own errors.
      console.error('[pillars] unexpected error:', messageOf(err))
    }
  }

  private async fsList(payload: Record<string, unknown>): Promise<void> {
    const reqId = String(payload.reqId ?? '')
    const requested = typeof payload.path === 'string' && payload.path.trim() ? payload.path : this.defaultCwd
    try {
      const dir = await resolveSafe(requested, this.roots)
      const dirents = await readdir(dir, { withFileTypes: true })
      const entries = await Promise.all(
        dirents.map(async (d) => {
          const full = join(dir, d.name)
          let size = 0
          let mtime = 0
          try {
            const st = await stat(full)
            size = st.size
            mtime = st.mtimeMs
          } catch {
            // Unreadable entry (permission, broken symlink) — report zeros.
          }
          return { name: d.name, dir: d.isDirectory(), size, mtime }
        }),
      )
      this.emit({ kind: 'fs.listing', reqId, path: dir, entries })
    } catch (err) {
      this.emit({ kind: 'fs.error', reqId, message: messageOf(err) })
    }
  }

  private async fsRead(payload: Record<string, unknown>): Promise<void> {
    const reqId = String(payload.reqId ?? '')
    const requested = typeof payload.path === 'string' ? payload.path : ''
    const offset = Number.isFinite(payload.offset) ? Math.max(0, Number(payload.offset)) : 0
    const maxBytes =
      Number.isFinite(payload.maxBytes) && Number(payload.maxBytes) > 0
        ? Number(payload.maxBytes)
        : DEFAULT_CHUNK_BYTES
    try {
      if (!requested) throw new Error('path is required')
      const file = await resolveSafe(requested, this.roots)
      const handle = await open(file, 'r')
      try {
        const total = (await handle.stat()).size
        const toRead = Math.min(maxBytes, Math.max(total - offset, 0))
        const buf = Buffer.alloc(toRead)
        if (toRead > 0) await handle.read(buf, 0, toRead, offset)
        this.emit({
          kind: 'fs.chunk',
          reqId,
          path: file,
          offset,
          total,
          dataB64: buf.toString('base64'),
          mime: mimeFor(file),
        })
      } finally {
        await handle.close()
      }
    } catch (err) {
      this.emit({ kind: 'fs.error', reqId, message: messageOf(err) })
    }
  }

  private async httpFetch(payload: Record<string, unknown>): Promise<void> {
    const reqId = String(payload.reqId ?? '')
    try {
      const port = Number(payload.port)
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`invalid port: ${payload.port}`)
      }
      const path = typeof payload.path === 'string' && payload.path ? payload.path : '/'
      const method = typeof payload.method === 'string' && payload.method ? payload.method : 'GET'
      const headers =
        payload.headers && typeof payload.headers === 'object'
          ? (payload.headers as Record<string, string>)
          : undefined
      const bodyB64 = typeof payload.bodyB64 === 'string' ? payload.bodyB64 : null
      const init: RequestInit = { method, headers }
      if (bodyB64) init.body = Buffer.from(bodyB64, 'base64')
      const url = `http://127.0.0.1:${port}${path}`
      const { status, headers: resHeaders, body } = await fetchCapped(
        url,
        init,
        this.httpMaxBytes,
        HTTP_TIMEOUT_MS,
      )
      this.emit({ kind: 'http.response', reqId, status, headers: resHeaders, bodyB64: body.toString('base64') })
    } catch (err) {
      this.emit({ kind: 'http.error', reqId, message: messageOf(err) })
    }
  }

  private async screenShot(payload: Record<string, unknown>): Promise<void> {
    const reqId = String(payload.reqId ?? '')
    const display = Number.isInteger(payload.display) ? (payload.display as number) : 0
    if (process.platform !== 'win32') {
      this.emit({ kind: 'screen.error', reqId, message: 'screen capture only supported on win32' })
      return
    }
    const outPath = join(tmpdir(), `rc-screenshot-${randomUUID()}.png`)
    try {
      const script = SCREENSHOT_PS1.replace(/__DISPLAY__/g, String(display))
        .replace('__MAXSIDE__', String(SCREENSHOT_MAX_SIDE))
        .replace(/__OUTPATH__/g, outPath)
      await execFileP('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        timeout: SCREENSHOT_TIMEOUT_MS,
        windowsHide: true,
      })
      const buf = await readFile(outPath)
      const { width, height } = pngDimensions(buf)
      this.emit({ kind: 'screen.image', reqId, dataB64: buf.toString('base64'), mime: 'image/png', width, height })
    } catch (err) {
      this.emit({ kind: 'screen.error', reqId, message: messageOf(err) })
    } finally {
      await unlink(outPath).catch(() => {})
    }
  }
}
