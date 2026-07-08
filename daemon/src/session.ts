/**
 * Session manager: spawns one `claude` process per session in stream-json
 * mode, forwards stdout events to clients, bridges the control-request
 * permission protocol to/from the client, over the Claude Code
 * stream-json control_request/control_response NDJSON protocol.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'

type Emit = (payload: Record<string, unknown>) => void

const DEFAULT_CONTEXT_WINDOW = 200_000
const LARGE_CONTEXT_WINDOW = 1_000_000

/** Effort tier -> max_thinking_tokens, per the `set_max_thinking_tokens` control request. */
export const EFFORT_TOKENS: Record<string, number> = {
  low: 4000,
  medium: 12000,
  high: 32000,
  xhigh: 60000,
}

/** Map an effort level to its thinking-token budget; falls back to `medium` for unknown levels. */
export function effortToTokens(level: string): number {
  return EFFORT_TOKENS[level] ?? EFFORT_TOKENS.medium
}

/** Context window for a model id: 1M when the id carries a [1m] marker, else 200k. */
function contextWindowFor(modelId: unknown): number {
  return typeof modelId === 'string' && modelId.includes('[1m]')
    ? LARGE_CONTEXT_WINDOW
    : DEFAULT_CONTEXT_WINDOW
}

/** Sum the context-occupying token fields from a stream-json usage object. */
function totalContextTokens(usage: Record<string, unknown>): number {
  const n = (k: string) => (typeof usage[k] === 'number' ? (usage[k] as number) : 0)
  return (
    n('input_tokens') +
    n('cache_read_input_tokens') +
    n('cache_creation_input_tokens') +
    n('output_tokens')
  )
}

/** Base args for a long-lived streaming Claude session; `--resume <id>` when attaching. */
function claudeArgs(resumeId?: string): string[] {
  const base = [
    '--output-format', 'stream-json',
    '--input-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
  ]
  return resumeId ? ['--resume', resumeId, ...base] : base
}

/**
 * Resolve the claude command. Tests inject a stub via CLAUDE_CMD.
 * On Windows the global claude is a `.cmd` shim, so we spawn through a
 * shell to let PATHEXT resolution find `claude.cmd`.
 */
function resolveSpawn(cwd: string, resumeId?: string): { cmd: string; args: string[]; shell: boolean } {
  const override = process.env.CLAUDE_CMD
  const base = claudeArgs(resumeId)
  if (override) {
    // e.g. "bun /path/stub.ts" — run through shell so the whole string parses.
    return { cmd: `${override} ${base.join(' ')}`, args: [], shell: true }
  }
  const onWin = process.platform === 'win32'
  return { cmd: 'claude', args: base, shell: onWin }
}

/** Extra options for attaching to an existing Claude session instead of starting fresh. */
interface ResumeOpts {
  /** The id passed to `--resume`. */
  resumeOf: string
  /** Fired once, right when the init event confirms the real (possibly different) session id. */
  onResumeReady: (realId: string) => void
}

class Session {
  id: string
  readonly cwd: string
  alive = true
  /** Cached session.meta payload, re-sent when a client re-attaches without a respawn. */
  lastMeta: Record<string, unknown> | null = null
  private child: ChildProcess
  /** requestId -> the tool input we owe an updatedInput echo for. */
  private pendingPerms = new Map<string, Record<string, unknown>>()
  /** Model's context window; refined from the init event's model id. */
  private contextWindow = DEFAULT_CONTEXT_WINDOW
  /** Last emitted ctx percentage; used to throttle session.usage to >=1pt moves. */
  private lastCtxPct = -1
  private resumeOpts?: ResumeOpts
  private resumeAcked = false
  /** Current effort tier, if set via setEffort() or forwarded from the init event. */
  private effort?: string

  constructor(id: string, cwd: string, private emit: Emit, resumeOpts?: ResumeOpts) {
    this.id = id
    this.cwd = cwd
    this.resumeOpts = resumeOpts
    const { cmd, args, shell } = resolveSpawn(cwd, resumeOpts?.resumeOf)
    this.child = spawn(cmd, args, {
      cwd,
      shell,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })
    this.readStdout()

    this.child.stderr?.on('data', (d) => {
      if (process.env.DEBUG) console.error(`[${id}] stderr:`, d.toString())
    })
    this.child.on('error', (err) => {
      this.emit({ kind: 'error', message: `spawn failed: ${err.message}` })
      this.finish(1)
    })
    this.child.on('close', (code) => this.finish(code ?? 0))
  }

  private readStdout(): void {
    const rl = createInterface({ input: this.child.stdout! })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(trimmed)
      } catch {
        return
      }
      if (msg.type === 'control_request') {
        this.handleControlRequest(msg)
      } else if (msg.type === 'control_response' || msg.type === 'control_cancel_request') {
        // Acks for our interrupt / cancels — nothing to relay.
        if (msg.type === 'control_cancel_request') this.pendingPerms.delete(msg.request_id as string)
      } else {
        if (msg.type === 'system' && msg.subtype === 'init') {
          this.ackResume(msg)
          this.emitMeta(msg)
        }
        this.emitUsage(msg)
        this.emit({ kind: 'session.event', sessionId: this.id, event: msg })
      }
    })
  }

  private handleControlRequest(msg: Record<string, unknown>): void {
    const requestId = msg.request_id as string
    const req = (msg.request ?? {}) as Record<string, unknown>
    if (req.subtype === 'can_use_tool') {
      const input = (req.input ?? {}) as Record<string, unknown>
      this.pendingPerms.set(requestId, input)
      this.emit({
        kind: 'permission.request',
        sessionId: this.id,
        requestId,
        toolName: req.tool_name,
        input,
      })
    }
  }

  /**
   * On the first init event of a resumed session, confirm the real session
   * id (claude may report a different one than we asked to `--resume`) and
   * fire session.started for it before any session.meta/session.event.
   */
  private ackResume(msg: Record<string, unknown>): void {
    if (!this.resumeOpts || this.resumeAcked) return
    this.resumeAcked = true
    const realId = typeof msg.session_id === 'string' && msg.session_id ? msg.session_id : this.id
    this.id = realId
    this.resumeOpts.onResumeReady(realId)
  }

  /** Forward the fields of the stream-json `init` system event as session.meta. */
  private emitMeta(msg: Record<string, unknown>): void {
    this.contextWindow = contextWindowFor(msg.model)
    if (typeof msg.effort === 'string') this.effort = msg.effort
    const meta = {
      kind: 'session.meta',
      sessionId: this.id,
      model: msg.model,
      effort: this.effort,
      permissionMode: msg.permissionMode,
      slashCommands: msg.slash_commands,
      skills: msg.skills,
      agents: msg.agents,
      tools: msg.tools,
      cwd: msg.cwd,
      claudeSessionId: msg.session_id,
    }
    this.lastMeta = meta
    this.emit(meta)
  }

  /** Compute context usage from an assistant/result usage object; emit on >=1pt change. */
  private emitUsage(msg: Record<string, unknown>): void {
    const usage = ((msg.message as Record<string, unknown> | undefined)?.usage ?? msg.usage) as
      | Record<string, unknown>
      | undefined
    if (!usage || typeof usage !== 'object') return
    const totalTokens = totalContextTokens(usage)
    const ctxPct = Math.round((totalTokens / this.contextWindow) * 100)
    if (Math.abs(ctxPct - this.lastCtxPct) < 1) return
    this.lastCtxPct = ctxPct
    this.emit({
      kind: 'session.usage',
      sessionId: this.id,
      ctxPct,
      totalTokens,
      contextWindow: this.contextWindow,
    })
  }

  /** Change the permission mode via the SDK control protocol. */
  setMode(mode: string): void {
    const requestId = Math.random().toString(36).slice(2, 12)
    this.write({ type: 'control_request', request_id: requestId, request: { subtype: 'set_permission_mode', mode } })
  }

  /** Change the active model via the SDK control protocol. */
  setModel(model: string): void {
    const requestId = Math.random().toString(36).slice(2, 12)
    this.write({ type: 'control_request', request_id: requestId, request: { subtype: 'set_model', model } })
  }

  /** Change the thinking-effort tier via the SDK's `set_max_thinking_tokens` control protocol. */
  setEffort(level: string): void {
    const requestId = Math.random().toString(36).slice(2, 12)
    this.write({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'set_max_thinking_tokens', max_thinking_tokens: effortToTokens(level), thinking_display: level },
    })
    this.effort = level
    if (this.lastMeta) {
      this.lastMeta = { ...this.lastMeta, effort: level }
      this.emit(this.lastMeta)
    } else {
      this.emit({ kind: 'session.meta', sessionId: this.id, effort: level })
    }
  }

  respondPermission(requestId: string, allow: boolean): void {
    const input = this.pendingPerms.get(requestId)
    this.pendingPerms.delete(requestId)
    const result = allow
      ? { behavior: 'allow', updatedInput: input ?? {} }
      : { behavior: 'deny', message: 'Denied by user' }
    this.write({
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response: result },
    })
  }

  writeUser(text: string): void {
    this.write({ type: 'user', message: { role: 'user', content: text } })
  }

  interrupt(): void {
    const requestId = Math.random().toString(36).slice(2, 12)
    this.write({ type: 'control_request', request_id: requestId, request: { subtype: 'interrupt' } })
  }

  private write(obj: Record<string, unknown>): void {
    if (this.alive && this.child.stdin?.writable) {
      this.child.stdin.write(JSON.stringify(obj) + '\n')
    }
  }

  kill(): void {
    if (this.alive) this.child.kill()
  }

  private finish(code: number): void {
    if (!this.alive) return
    this.alive = false
    this.emit({ kind: 'session.exit', sessionId: this.id, code })
  }
}

export class SessionManager {
  private sessions = new Map<string, Session>()
  private counter = 0

  constructor(private defaultCwd: string, private emit: Emit) {}

  /** Route an incoming client payload. */
  handle(payload: Record<string, unknown>): void {
    const kind = payload.kind
    switch (kind) {
      case 'session.start':
        this.start((payload.cwd as string | null) ?? undefined)
        break
      case 'session.input':
        this.sessions.get(payload.sessionId as string)?.writeUser(String(payload.text ?? ''))
        break
      case 'session.interrupt':
        this.sessions.get(payload.sessionId as string)?.interrupt()
        break
      case 'permission.response':
        this.sessions
          .get(payload.sessionId as string)
          ?.respondPermission(payload.requestId as string, Boolean(payload.allow))
        break
      case 'session.setMode':
        this.sessions.get(payload.sessionId as string)?.setMode(String(payload.mode ?? ''))
        break
      case 'session.setModel':
        this.sessions.get(payload.sessionId as string)?.setModel(String(payload.model ?? ''))
        break
      case 'session.setEffort':
        this.sessions.get(payload.sessionId as string)?.setEffort(String(payload.level ?? ''))
        break
      case 'sessions.list':
        this.emitState()
        break
      case 'session.resume':
        this.resume(String(payload.sessionId ?? ''), (payload.cwd as string | null) ?? undefined)
        break
      case 'session.end': {
        const id = String(payload.sessionId ?? '')
        const s = this.sessions.get(id)
        if (s) {
          s.kill()
          this.sessions.delete(id)
          this.emit({ kind: 'session.exit', sessionId: id, code: 0 })
        }
        break
      }
    }
  }

  private start(cwd?: string): void {
    const id = `s${++this.counter}`
    const dir = cwd || this.defaultCwd
    const session = new Session(id, dir, this.emit)
    this.sessions.set(id, session)
    this.emit({ kind: 'session.started', sessionId: id, cwd: dir })
  }

  /** Attach to an existing Claude session (`claude --resume <id>`), or re-announce it if already live. */
  private resume(sessionId: string, cwd?: string): void {
    if (!sessionId) return
    const existing = this.sessions.get(sessionId)
    if (existing && existing.alive) {
      this.emit({ kind: 'session.started', sessionId: existing.id, cwd: existing.cwd })
      if (existing.lastMeta) this.emit(existing.lastMeta)
      return
    }
    const dir = cwd || this.defaultCwd
    const session = new Session(sessionId, dir, this.emit, {
      resumeOf: sessionId,
      onResumeReady: (realId) => {
        // claude occasionally reports a different session id than we asked to
        // --resume; re-key and re-announce so the client tracks the real one.
        if (realId !== sessionId) {
          this.sessions.delete(sessionId)
          this.sessions.set(realId, session)
          this.emit({ kind: 'session.started', sessionId: realId, cwd: dir })
        }
      },
    })
    this.sessions.set(sessionId, session)
    // Announce the session live IMMEDIATELY (same as session.start), rather than
    // waiting for claude's init event — otherwise a slow or failing
    // `claude --resume` leaves the client with no feedback at all. Streamed
    // events (or a session.exit if resume fails) then flow to this id.
    this.emit({ kind: 'session.started', sessionId, cwd: dir })
  }

  private emitState(): void {
    const sessions = [...this.sessions.values()].map((s) => ({
      sessionId: s.id,
      cwd: s.cwd,
      alive: s.alive,
    }))
    this.emit({ kind: 'sessions.state', sessions })
  }

  killAll(): void {
    for (const s of this.sessions.values()) s.kill()
  }
}
