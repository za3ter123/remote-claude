/**
 * remote-claude daemon (M1).
 * Generates a pair code, connects to the relay, and wraps Claude Code
 * sessions. See PROTOCOL.md and PLAN.md.
 */

import { hostname, homedir } from 'node:os'
import { join } from 'node:path'
import { generatePairCode, printPairCode } from './paircode'
import { PillarsHandler } from './pillars'
import { RelayConnection } from './relay'
import { SessionManager } from './session'
import { discoverSessions } from './sessionCatalog'
import { StatusPoller } from './status'
import { TerminalManager } from './terminal'
import { DaemonE2E } from './e2eSession'

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

interface Config {
  relayUrl: string
  defaultCwd: string
  pairCode: string
  roots?: string[]
  stateDir?: string
}

function parseConfig(argv: string[]): Config {
  let defaultCwd = process.cwd()
  const roots: string[] = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cwd' && argv[i + 1]) defaultCwd = argv[++i]
    else if (argv[i] === '--root' && argv[i + 1]) roots.push(argv[++i])
  }
  return {
    relayUrl: process.env.RELAY_URL || 'ws://localhost:8787/ws',
    defaultCwd,
    pairCode: process.env.PAIR_CODE || generatePairCode(6),
    roots: roots.length ? roots : [homedir()],
    stateDir: process.env.RC_STATE_DIR || join(homedir(), '.remote-claude'),
  }
}

export function startDaemon(
  config: Config,
): {
  relay: RelayConnection
  manager: SessionManager
  status: StatusPoller
  pillars: PillarsHandler
  terminals: TerminalManager
  e2e: DaemonE2E
} {
  const e2e = new DaemonE2E(config.stateDir || join(homedir(), '.remote-claude'))
  const relay = new RelayConnection(
    config.relayUrl,
    { role: 'daemon', pairCode: config.pairCode, name: hostname(), e2e: true },
    {
      onPayload: (payload) => {
        void e2e.handleIncoming(
          payload,
          (decrypted) => {
            const kind = typeof decrypted.kind === 'string' ? decrypted.kind : ''
            if (kind === 'status.get') status.push()
            else if (kind.startsWith('fs.') || kind.startsWith('http.') || kind.startsWith('screen.')) {
              void pillars.handle(decrypted)
            } else if (kind === 'sessions.discover') {
              const reqId = decrypted.reqId
              discoverSessions()
                .then((sessions) => emit({ kind: 'sessions.catalog', reqId, sessions }))
                .catch((err) => emit({ kind: 'sessions.error', reqId, message: messageOf(err) }))
            } else if (kind.startsWith('term.')) {
              terminals.handle(decrypted)
            } else manager.handle(decrypted)
          },
          (raw) => relay.sendPayload(raw),
        )
      },
      onReady: (peers) => {
        console.error(`[relay] connected — peers: ${peers.join(', ') || 'none'}`)
        status.start()
      },
      onPeer: (event, role) => {
        console.error(`[relay] ${role} ${event}`)
        if (event === 'join' && role === 'client') status.push()
      },
    },
  )
  const emit = (payload: Record<string, unknown>) => e2e.send(payload, (wire) => relay.sendPayload(wire))
  const manager = new SessionManager(config.defaultCwd, emit)
  const status = new StatusPoller(emit)
  const roots = config.roots?.length ? config.roots : [homedir()]
  const pillars = new PillarsHandler(roots, config.defaultCwd, emit)
  const terminals = new TerminalManager(config.defaultCwd, emit)
  relay.connect()
  return { relay, manager, status, pillars, terminals, e2e }
}

// Entry point (skip when imported by tests).
if (import.meta.main) {
  const config = parseConfig(process.argv.slice(2))
  printPairCode(config.pairCode)
  console.error(`[daemon] relay=${config.relayUrl} cwd=${config.defaultCwd}`)
  const { relay, manager, status, terminals } = startDaemon(config)
  const shutdown = () => {
    status.stop()
    manager.killAll()
    terminals.killAll()
    relay.stop()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
