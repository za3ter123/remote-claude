/**
 * Run the test suites for every package (daemon + web). `bun run test`.
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const suites: Array<{ pkg: string; cmd: string; args: string[] }> = [
  { pkg: 'daemon', cmd: 'bun', args: ['test'] },
  { pkg: 'web', cmd: 'bun', args: ['run', 'test'] },
]

let failed = false
for (const s of suites) {
  console.log(`\n\x1b[36m[test]\x1b[0m ${s.pkg} …`)
  const r = spawnSync(s.cmd, s.args, {
    cwd: join(root, s.pkg),
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (r.status !== 0) failed = true
}

process.exit(failed ? 1 : 0)
