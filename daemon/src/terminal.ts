/**
 * Terminal manager: spawns a persistent shell per open terminal and streams
 * its stdout/stderr back as term.data frames. Flagship plugin capability —
 * runs arbitrary shell input by design (E2E-gated, owner's own machine). See
 * PLUGINS.md "term.* protocol".
 */

import { spawn, type ChildProcess } from 'node:child_process'

type Emit = (payload: Record<string, unknown>) => void

const MAX_TERMINALS = 8

/** Resolve the shell to spawn for this platform. */
function resolveShell(): { cmd: string; args: string[] } {
  if (process.platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoLogo', '-NoProfile'] }
  return { cmd: process.env.SHELL || 'bash', args: [] }
}

class Terminal {
  readonly id: string
  alive = true
  private child: ChildProcess

  constructor(id: string, cwd: string, private emit: Emit) {
    this.id = id
    const { cmd, args } = resolveShell()
    this.child = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] })

    this.child.stdout?.on('data', (d: Buffer) => this.emit({ kind: 'term.data', termId: this.id, data: d.toString('utf8') }))
    this.child.stderr?.on('data', (d: Buffer) => this.emit({ kind: 'term.data', termId: this.id, data: d.toString('utf8') }))
    this.child.on('error', () => this.finish(1))
    this.child.on('close', (code) => this.finish(code ?? 0))
  }

  write(data: string): void {
    if (this.alive && this.child.stdin?.writable) this.child.stdin.write(data)
  }

  kill(): void {
    if (this.alive) this.child.kill()
  }

  private finish(code: number): void {
    if (!this.alive) return
    this.alive = false
    this.emit({ kind: 'term.exit', termId: this.id, code })
  }
}

export class TerminalManager {
  private terminals = new Map<string, Terminal>()
  private counter = 0

  constructor(private defaultCwd: string, private emit: Emit) {}

  /** Route an incoming client payload; `reqId` is the caller's request id for term.open. */
  handle(payload: Record<string, unknown>): void {
    const kind = payload.kind
    switch (kind) {
      case 'term.open': {
        const reqId = String(payload.reqId ?? '')
        if (this.terminals.size >= MAX_TERMINALS) {
          this.emit({ kind: 'error', message: `terminal limit reached (${MAX_TERMINALS})` })
          return
        }
        const id = `t${++this.counter}`
        const terminal = new Terminal(id, this.defaultCwd, this.emit)
        this.terminals.set(id, terminal)
        this.emit({ kind: 'term.opened', reqId, termId: id })
        break
      }
      case 'term.input':
        this.terminals.get(String(payload.termId ?? ''))?.write(String(payload.data ?? ''))
        break
      case 'term.close': {
        const id = String(payload.termId ?? '')
        this.terminals.get(id)?.kill()
        this.terminals.delete(id)
        break
      }
    }
  }

  killAll(): void {
    for (const t of this.terminals.values()) t.kill()
  }
}
