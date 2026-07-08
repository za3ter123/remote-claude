/**
 * One-shot dependency install for all three packages (relay, daemon, web).
 * Run once after cloning: `bun run setup`.
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const packages = ['relay', 'daemon', 'web']

for (const pkg of packages) {
  console.log(`\n\x1b[36m[setup]\x1b[0m installing ${pkg} …`)
  const result = spawnSync('bun', ['install'], {
    cwd: join(root, pkg),
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) {
    console.error(`\x1b[31m[setup]\x1b[0m ${pkg} install failed`)
    process.exit(result.status ?? 1)
  }
}

console.log('\n\x1b[32m[setup]\x1b[0m done — run `bun run start`\n')
