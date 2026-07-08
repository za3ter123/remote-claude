/**
 * Unit tests for crypto/e2e.ts — the primitives underlying M2. See
 * PROTOCOL.md "M2 — E2E encryption" and SECURITY-NOTES.md.
 */
import { test, expect, describe } from 'bun:test'
import * as e2e from '../src/crypto/e2e'

/** Simulate one full pairing: both sides generate fresh ephemeral keys + nonces
 * and derive the same directional keys from them. */
async function pair(clientId: e2e.KeyPair, daemonId: e2e.KeyPair) {
  const clientEph = await e2e.generateKeyPair()
  const daemonEph = await e2e.generateKeyPair()
  const clientNonce = await e2e.generateNonce()
  const daemonNonce = await e2e.generateNonce()
  const clientKeys = await e2e.deriveSessionKeys(
    clientEph.privateKey,
    daemonEph.publicKey,
    clientId.publicKey,
    daemonId.publicKey,
    clientNonce,
    daemonNonce,
  )
  const daemonKeys = await e2e.deriveSessionKeys(
    daemonEph.privateKey,
    clientEph.publicKey,
    daemonId.publicKey,
    clientId.publicKey,
    daemonNonce,
    clientNonce,
  )
  return { clientEph, daemonEph, clientNonce, daemonNonce, clientKeys, daemonKeys }
}

describe('ephemeral key agreement', () => {
  test('both sides derive matching c2d and d2c keys from one pairing', async () => {
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const { clientKeys, daemonKeys } = await pair(clientId, daemonId)
    expect(Buffer.from(clientKeys.c2d).equals(Buffer.from(daemonKeys.c2d))).toBe(true)
    expect(Buffer.from(clientKeys.d2c).equals(Buffer.from(daemonKeys.d2c))).toBe(true)
    expect(clientKeys.c2d.length).toBe(32)
    expect(clientKeys.d2c.length).toBe(32)
  })

  test('c2d and d2c are cryptographically distinct (direction binding)', async () => {
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const { clientKeys } = await pair(clientId, daemonId)
    expect(Buffer.from(clientKeys.c2d).equals(Buffer.from(clientKeys.d2c))).toBe(false)
  })

  test('FIX 1 — two independent pairings between the same identities yield different session keys (forward secrecy)', async () => {
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const first = await pair(clientId, daemonId)
    const second = await pair(clientId, daemonId)
    expect(Buffer.from(first.clientKeys.c2d).equals(Buffer.from(second.clientKeys.c2d))).toBe(false)
    expect(Buffer.from(first.clientKeys.d2c).equals(Buffer.from(second.clientKeys.d2c))).toBe(false)
  })

  test('FIX 1 — replaying an old pair.hello (same client ephemeral+nonce) against a fresh responder derives a different key than the original pairing', async () => {
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const clientEph = await e2e.generateKeyPair()
    const clientNonce = await e2e.generateNonce()

    // Original pairing.
    const daemonEph1 = await e2e.generateKeyPair()
    const daemonNonce1 = await e2e.generateNonce()
    const originalKeys = await e2e.deriveSessionKeys(
      clientEph.privateKey,
      daemonEph1.publicKey,
      clientId.publicKey,
      daemonId.publicKey,
      clientNonce,
      daemonNonce1,
    )

    // Attacker replays the exact same (captured) pair.hello bytes. The
    // responder (daemon) always generates a FRESH ephemeral keypair + nonce
    // per completed pairing (see DaemonE2E.completePairing), so the replayed
    // pairing derives a different key even though the client-side material
    // is byte-identical to the original.
    const daemonEph2 = await e2e.generateKeyPair()
    const daemonNonce2 = await e2e.generateNonce()
    const replayedKeys = await e2e.deriveSessionKeys(
      clientEph.privateKey,
      daemonEph2.publicKey,
      clientId.publicKey,
      daemonId.publicKey,
      clientNonce,
      daemonNonce2,
    )

    expect(Buffer.from(originalKeys.d2c).equals(Buffer.from(replayedKeys.d2c))).toBe(false)

    // Ciphertext captured under the original key must NOT validate under the
    // key the replay derives — this is the actual exploit being closed.
    const frame = await e2e.encryptPayload(originalKeys.d2c, { kind: 'session.event', secret: 'x' }, 1)
    await expect(e2e.decryptPayload(replayedKeys.d2c, frame)).rejects.toThrow()
  })

  test('degenerate (all-zero) ephemeral ECDH output is rejected', async () => {
    // A low-order public key forces scalarmult to the identity point.
    const lowOrderPoint = new Uint8Array(32) // all-zero is a known low-order X25519 point
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const clientEph = await e2e.generateKeyPair()
    const nonce1 = await e2e.generateNonce()
    const nonce2 = await e2e.generateNonce()
    await expect(
      e2e.deriveSessionKeys(clientEph.privateKey, lowOrderPoint, clientId.publicKey, daemonId.publicKey, nonce1, nonce2),
    ).rejects.toThrow()
  })
})

describe('encrypt / decrypt round trip', () => {
  test('round-trips a payload and recovers the counter', async () => {
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const { clientKeys } = await pair(clientId, daemonId)
    const payload = { kind: 'session.input', sessionId: 's1', text: 'hello world' }
    const frame = await e2e.encryptPayload(clientKeys.c2d, payload, 7, 's1')
    const decrypted = await e2e.decryptPayload(clientKeys.c2d, frame, 's1')
    expect(decrypted.counter).toBe(7)
    expect(decrypted.payload).toEqual(payload)
  })

  test('round-trips without an AAD sessionId', async () => {
    const key = (await e2e.generateKeyPair()).privateKey // any 32 bytes works as a symmetric key for this check
    const frame = await e2e.encryptPayload(key, { kind: 'sessions.list' }, 1)
    const decrypted = await e2e.decryptPayload(key, frame)
    expect(decrypted.payload).toEqual({ kind: 'sessions.list' })
  })

  test('tampered ciphertext fails authentication', async () => {
    const key = (await e2e.generateKeyPair()).privateKey
    const frame = await e2e.encryptPayload(key, { a: 1 }, 1)
    const lastChar = frame.enc.at(-1)
    const flipped = lastChar === 'A' ? 'B' : 'A'
    const tampered = { enc: frame.enc.slice(0, -1) + flipped }
    await expect(e2e.decryptPayload(key, tampered)).rejects.toThrow()
  })

  test('wrong key fails authentication', async () => {
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const a = await pair(clientId, daemonId)
    const b = await pair(clientId, daemonId)
    const frame = await e2e.encryptPayload(a.clientKeys.c2d, { secret: 'x' }, 1)
    await expect(e2e.decryptPayload(b.clientKeys.c2d, frame)).rejects.toThrow()
  })

  test('FIX 2 — a c2d ciphertext fails to decrypt as d2c (direction binding)', async () => {
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const { clientKeys } = await pair(clientId, daemonId)
    const frame = await e2e.encryptPayload(clientKeys.c2d, { kind: 'session.input', text: 'hi' }, 1)
    await expect(e2e.decryptPayload(clientKeys.d2c, frame)).rejects.toThrow()
  })

  test('wrong AAD (sessionId) fails authentication', async () => {
    const key = (await e2e.generateKeyPair()).privateKey
    const frame = await e2e.encryptPayload(key, { a: 1 }, 1, 's1')
    await expect(e2e.decryptPayload(key, frame, 's2')).rejects.toThrow()
  })

  test('truncated frame is rejected as too short', async () => {
    const key = (await e2e.generateKeyPair()).privateKey
    await expect(e2e.decryptPayload(key, { enc: 'AAAA' })).rejects.toThrow()
  })
})

describe('replay guard (caller-enforced counter comparison)', () => {
  test('old counter is rejected by comparing against last seen', async () => {
    const key = (await e2e.generateKeyPair()).privateKey
    const first = await e2e.encryptPayload(key, { n: 1 }, 5)
    const replay = await e2e.encryptPayload(key, { n: 1 }, 5) // same counter, re-sent
    const older = await e2e.encryptPayload(key, { n: 1 }, 3) // regressed counter

    const d1 = await e2e.decryptPayload(key, first)
    let lastSeen = d1.counter
    expect(lastSeen).toBe(5)

    const d2 = await e2e.decryptPayload(key, replay)
    expect(d2.counter <= lastSeen).toBe(true) // caller must reject this

    const d3 = await e2e.decryptPayload(key, older)
    expect(d3.counter <= lastSeen).toBe(true) // caller must reject this too
  })
})

describe('SAS (short authentication string)', () => {
  test('deterministic and equal for both sides of the same pairing', async () => {
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const { clientKeys, daemonKeys } = await pair(clientId, daemonId)
    const sasA1 = await e2e.sasDigits(clientKeys.c2d)
    const sasA2 = await e2e.sasDigits(clientKeys.c2d)
    const sasB = await e2e.sasDigits(daemonKeys.c2d)
    expect(sasA1).toBe(sasA2) // deterministic
    expect(sasA1).toBe(sasB) // both sides agree
    expect(sasA1).toMatch(/^\d{6}$/)
  })

  test('different pairings produce different SAS (overwhelmingly likely)', async () => {
    const clientId = await e2e.generateKeyPair()
    const daemonId = await e2e.generateKeyPair()
    const first = await pair(clientId, daemonId)
    const second = await pair(clientId, daemonId)
    const sas1 = await e2e.sasDigits(first.clientKeys.c2d)
    const sas2 = await e2e.sasDigits(second.clientKeys.c2d)
    expect(sas1).not.toBe(sas2)
  })
})

describe('nonce uniqueness', () => {
  test('N encryptions never repeat a nonce', async () => {
    const key = (await e2e.generateKeyPair()).privateKey
    const N = 1000
    const nonces = new Set<string>()
    for (let i = 0; i < N; i++) {
      const frame = await e2e.encryptPayload(key, { i }, i)
      // First 32 base64 chars cover the 24-byte nonce prefix.
      nonces.add(frame.enc.slice(0, 32))
    }
    expect(nonces.size).toBe(N)
  })
})
