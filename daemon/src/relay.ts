/**
 * WebSocket connection to the relay with the v0 wire protocol.
 * Handles the hello handshake and auto-reconnect with capped backoff.
 * See PROTOCOL.md.
 */

export interface RelayHello {
  role: 'daemon'
  pairCode: string
  name: string
  /** Declares M2 E2E capability (informational — relay does not propagate it to peers). */
  e2e?: boolean
}

export interface RelayHandlers {
  /** A relayed payload (from a client) — the contents of `msg.payload`. */
  onPayload: (payload: Record<string, unknown>) => void
  /** A peer joined/left the room. */
  onPeer?: (event: 'join' | 'leave', role: string) => void
  /** Handshake accepted. */
  onReady?: (peers: string[]) => void
}

const BACKOFF_BASE_MS = 500
const BACKOFF_CAP_MS = 15_000

export class RelayConnection {
  private ws: WebSocket | null = null
  private attempt = 0
  private stopped = false

  constructor(
    private url: string,
    private hello: RelayHello,
    private handlers: RelayHandlers,
  ) {}

  connect(): void {
    this.stopped = false
    this.open()
  }

  stop(): void {
    this.stopped = true
    this.ws?.close()
    this.ws = null
  }

  /** Send a relayed payload frame (daemon -> clients). */
  sendPayload(payload: Record<string, unknown>): void {
    this.sendRaw({ type: 'msg', payload })
  }

  private sendRaw(frame: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame))
    }
  }

  private open(): void {
    const ws = new WebSocket(this.url)
    this.ws = ws

    ws.addEventListener('open', () => {
      this.attempt = 0
      this.sendRaw({ type: 'hello', ...this.hello })
    })

    ws.addEventListener('message', (ev: MessageEvent) => {
      this.onMessage(typeof ev.data === 'string' ? ev.data : String(ev.data))
    })

    ws.addEventListener('close', () => this.scheduleReconnect())
    ws.addEventListener('error', () => {
      // 'close' fires after 'error'; reconnect is handled there.
      try { ws.close() } catch {}
    })
  }

  private onMessage(data: string): void {
    let frame: Record<string, unknown>
    try {
      frame = JSON.parse(data)
    } catch {
      return
    }
    switch (frame.type) {
      case 'hello.ok':
        this.handlers.onReady?.((frame.peers as string[]) ?? [])
        break
      case 'peer':
        this.handlers.onPeer?.(frame.event as 'join' | 'leave', frame.role as string)
        break
      case 'msg':
        if (frame.payload && typeof frame.payload === 'object') {
          this.handlers.onPayload(frame.payload as Record<string, unknown>)
        }
        break
      case 'error':
        console.error(`[relay] error: ${frame.code ?? 'unknown'}`)
        break
    }
  }

  private scheduleReconnect(): void {
    this.ws = null
    if (this.stopped) return
    const delay = Math.min(BACKOFF_BASE_MS * 2 ** this.attempt, BACKOFF_CAP_MS)
    const jitter = Math.floor(Math.random() * 250)
    this.attempt++
    console.error(`[relay] disconnected — reconnecting in ${delay + jitter}ms`)
    setTimeout(() => {
      if (!this.stopped) this.open()
    }, delay + jitter)
  }
}
