/**
 * Persists the daemon's X25519 keypair across restarts. Stored as base64 JSON
 * in the daemon's state dir; chmod 0600 best-effort (Windows ACLs don't map
 * cleanly onto POSIX modes, so failures here are non-fatal).
 */
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import * as e2e from './e2e'
import type { KeyPair } from './e2e'

interface StoredKeyPair {
  publicKey: string
  privateKey: string
}

export function keypairPath(stateDir: string): string {
  return join(stateDir, 'e2e-keypair.json')
}

/** Load the persisted keypair, or generate + persist a new one. */
export async function loadOrCreateKeypair(stateDir: string): Promise<KeyPair> {
  const file = keypairPath(stateDir)
  try {
    const raw = await readFile(file, 'utf8')
    const stored = JSON.parse(raw) as StoredKeyPair
    if (typeof stored.publicKey !== 'string' || typeof stored.privateKey !== 'string') {
      throw new Error('malformed keypair file')
    }
    return {
      publicKey: await e2e.pubKeyFromB64(stored.publicKey),
      privateKey: await e2e.pubKeyFromB64(stored.privateKey),
    }
  } catch {
    const kp = await e2e.generateKeyPair()
    await persist(stateDir, kp)
    return kp
  }
}

async function persist(stateDir: string, kp: KeyPair): Promise<void> {
  await mkdir(stateDir, { recursive: true })
  const stored: StoredKeyPair = {
    publicKey: await e2e.pubKeyToB64(kp.publicKey),
    privateKey: await e2e.pubKeyToB64(kp.privateKey),
  }
  const file = keypairPath(stateDir)
  await writeFile(file, JSON.stringify(stored), 'utf8')
  try {
    await chmod(file, 0o600)
  } catch {
    /* best-effort on Windows */
  }
}
