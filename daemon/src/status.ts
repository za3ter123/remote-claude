/**
 * Rate-limit status poller. Reads the local Claude OAuth access token
 * (read-only, never logged or forwarded anywhere but api.anthropic.com)
 * and maps the Anthropic usage endpoint to the wire `status` shape.
 * See PROTOCOL.md M1.5.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const CREDENTIALS_PATH = join(homedir(), '.claude', '.credentials.json')
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const OAUTH_BETA = 'oauth-2025-04-20'
const POLL_INTERVAL_MS = 60_000

type Emit = (payload: Record<string, unknown>) => void

interface Window {
  usedPct: number
  resetsAt: number | null
}
interface RateLimits {
  fiveHour: Window | null
  sevenDay: Window | null
}

/** Read the OAuth access token from the local credentials file. Never log it. */
function readToken(): string | null {
  try {
    const raw = JSON.parse(readFileSync(CREDENTIALS_PATH, 'utf8')) as {
      claudeAiOauth?: { accessToken?: string }
    }
    return raw.claudeAiOauth?.accessToken ?? null
  } catch {
    return null
  }
}

function toEpochSeconds(iso: unknown): number | null {
  if (typeof iso !== 'string') return null
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000)
}

function mapWindow(w: unknown): Window | null {
  if (!w || typeof w !== 'object') return null
  const obj = w as { utilization?: number; resets_at?: string }
  return { usedPct: Math.round(obj.utilization ?? 0), resetsAt: toEpochSeconds(obj.resets_at) }
}

/** Fetch fresh rate limits, or null if unavailable (no token, network, non-200). */
async function fetchRateLimits(): Promise<RateLimits | null> {
  const token = readToken()
  if (!token) return null
  try {
    const res = await fetch(USAGE_URL, {
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': OAUTH_BETA },
    })
    if (!res.ok) return null
    const data = (await res.json()) as { five_hour?: unknown; seven_day?: unknown }
    return { fiveHour: mapWindow(data.five_hour), sevenDay: mapWindow(data.seven_day) }
  } catch {
    return null
  }
}

/** Polls rate limits on an interval and pushes `status` frames to clients. */
export class StatusPoller {
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private emit: Emit) {}

  start(): void {
    if (this.timer) return
    this.push()
    this.timer = setInterval(() => this.push(), POLL_INTERVAL_MS)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Fetch and emit a fresh snapshot (null rateLimits if unavailable). */
  async push(): Promise<void> {
    const rateLimits = await fetchRateLimits()
    this.emit({ kind: 'status', rateLimits })
  }
}
