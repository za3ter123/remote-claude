/**
 * One-command launcher: boots the relay, daemon, and web client together,
 * prefixes their logs, and surfaces the daemon's pair code + the web URL.
 * Ctrl+C tears all three down. Run: `bun run start`.
 *
 * Env overrides (all optional):
 *   RELAY_PORT  (default 8787)   PAIR_CODE (default: daemon generates one)
 *   RC_ROOT     fs allow-root for the daemon (default: user home)
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const isWin = process.platform === 'win32'
const relayPort = process.env.RELAY_PORT || '8787'

type Svc = { name: string; cwd: string; color: string }
const services: Svc[] = [
  { name: 'relay ', cwd: 'relay', color: '\x1b[35m' },
  { name: 'daemon', cwd: 'daemon', color: '\x1b[36m' },
  { name: 'web   ', cwd: 'web', color: '\x1b[33m' },
]

const children: ChildProcess[] = []
let shuttingDown = false

function prefixWrite(svc: Svc, chunk: Buffer, stream: NodeJS.WriteStream): void {
  const text = chunk.toString()
  for (const line of text.split('\n')) {
    if (line.length === 0) continue
    stream.write(`${svc.color}${svc.name}\x1b[0m ${line}\n`)
  }
}

function launch(svc: Svc, cmd: string, args: string[], env: Record<string, string>): void {
  const child = spawn(cmd, args, {
    cwd: join(root, svc.cwd),
    shell: isWin,
    env: { ...process.env, ...env },
  })
  child.stdout?.on('data', (d: Buffer) => prefixWrite(svc, d, process.stdout))
  child.stderr?.on('data', (d: Buffer) => prefixWrite(svc, d, process.stderr))
  child.on('exit', (code) => {
    if (shuttingDown) return
    console.error(`\x1b[31m[launch]\x1b[0m ${svc.name.trim()} exited (code ${code ?? 0}) — shutting down`)
    shutdown()
  })
  children.push(child)
}

function shutdown(): void {
  if (shuttingDown) return
  shuttingDown = true
  for (const c of children) c.kill()
  setTimeout(() => process.exit(0), 300)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

console.log('\n\x1b[32m▶ Remote Claude\x1b[0m — starting relay + daemon + web …\n')

launch(services[0], 'bun', ['run', 'src/relay.ts'], { PORT: relayPort })
// Give the relay a beat to bind before the daemon dials it.
setTimeout(() => {
  launch(services[1], 'bun', ['run', 'src/daemon.ts'], {
    RELAY_URL: `ws://localhost:${relayPort}/ws`,
  })
  launch(services[2], 'bun', ['run', 'dev'], {})
  setTimeout(() => {
    console.log(
      `\n\x1b[32m▶\x1b[0m Open the web URL printed above (default \x1b[1mhttp://localhost:5173\x1b[0m), enter the\n` +
        `  pair code from the daemon banner, and connect.\n` +
        `  Relay: ws://localhost:${relayPort}/ws   ·   Ctrl+C to stop everything.\n`,
    )
  }, 1500)
}, 800)
