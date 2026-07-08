/**
 * Unit tests for crypto/e2e.ts (M2). Mirrors daemon/test/e2e-crypto.test.ts —
 * this file must stay behaviorally identical to the daemon's copy.
 */
import { describe, test, expect } from 'vitest';
import * as e2e from './e2e';

/** Simulate one full pairing: both sides generate fresh ephemeral keys + nonces
 * and derive the same directional keys from them. */
async function pair(clientId: e2e.KeyPair, daemonId: e2e.KeyPair) {
  const clientEph = await e2e.generateKeyPair();
  const daemonEph = await e2e.generateKeyPair();
  const clientNonce = await e2e.generateNonce();
  const daemonNonce = await e2e.generateNonce();
  const clientKeys = await e2e.deriveSessionKeys(
    clientEph.privateKey,
    daemonEph.publicKey,
    clientId.publicKey,
    daemonId.publicKey,
    clientNonce,
    daemonNonce,
  );
  const daemonKeys = await e2e.deriveSessionKeys(
    daemonEph.privateKey,
    clientEph.publicKey,
    daemonId.publicKey,
    clientId.publicKey,
    daemonNonce,
    clientNonce,
  );
  return { clientEph, daemonEph, clientNonce, daemonNonce, clientKeys, daemonKeys };
}

describe('ephemeral key agreement', () => {
  test('both sides derive matching c2d and d2c keys from one pairing', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const { clientKeys, daemonKeys } = await pair(clientId, daemonId);
    expect(Array.from(clientKeys.c2d)).toEqual(Array.from(daemonKeys.c2d));
    expect(Array.from(clientKeys.d2c)).toEqual(Array.from(daemonKeys.d2c));
    expect(clientKeys.c2d.length).toBe(32);
  });

  test('c2d and d2c are cryptographically distinct (direction binding)', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const { clientKeys } = await pair(clientId, daemonId);
    expect(Array.from(clientKeys.c2d)).not.toEqual(Array.from(clientKeys.d2c));
  });

  test('FIX 1 — two independent pairings between the same identities yield different session keys (forward secrecy)', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const first = await pair(clientId, daemonId);
    const second = await pair(clientId, daemonId);
    expect(Array.from(first.clientKeys.c2d)).not.toEqual(Array.from(second.clientKeys.c2d));
    expect(Array.from(first.clientKeys.d2c)).not.toEqual(Array.from(second.clientKeys.d2c));
  });

  test('FIX 1 — replaying an old pair.hello (same client ephemeral+nonce) against a fresh responder derives a different key than the original pairing', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const clientEph = await e2e.generateKeyPair();
    const clientNonce = await e2e.generateNonce();

    const daemonEph1 = await e2e.generateKeyPair();
    const daemonNonce1 = await e2e.generateNonce();
    const originalKeys = await e2e.deriveSessionKeys(
      clientEph.privateKey,
      daemonEph1.publicKey,
      clientId.publicKey,
      daemonId.publicKey,
      clientNonce,
      daemonNonce1,
    );

    const daemonEph2 = await e2e.generateKeyPair();
    const daemonNonce2 = await e2e.generateNonce();
    const replayedKeys = await e2e.deriveSessionKeys(
      clientEph.privateKey,
      daemonEph2.publicKey,
      clientId.publicKey,
      daemonId.publicKey,
      clientNonce,
      daemonNonce2,
    );

    expect(Array.from(originalKeys.d2c)).not.toEqual(Array.from(replayedKeys.d2c));

    const frame = await e2e.encryptPayload(originalKeys.d2c, { kind: 'session.event', secret: 'x' }, 1);
    await expect(e2e.decryptPayload(replayedKeys.d2c, frame)).rejects.toThrow();
  });
});

describe('encrypt / decrypt round trip', () => {
  test('round-trips a payload and recovers the counter', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const { clientKeys } = await pair(clientId, daemonId);
    const payload = { kind: 'session.input', sessionId: 's1', text: 'hello world' };
    const frame = await e2e.encryptPayload(clientKeys.c2d, payload, 7, 's1');
    const decrypted = await e2e.decryptPayload(clientKeys.c2d, frame, 's1');
    expect(decrypted.counter).toBe(7);
    expect(decrypted.payload).toEqual(payload);
  });

  test('tampered ciphertext fails authentication', async () => {
    const key = (await e2e.generateKeyPair()).privateKey;
    const frame = await e2e.encryptPayload(key, { a: 1 }, 1);
    const lastChar = frame.enc.slice(-1);
    const flipped = lastChar === 'A' ? 'B' : 'A';
    const tampered = { enc: frame.enc.slice(0, -1) + flipped };
    await expect(e2e.decryptPayload(key, tampered)).rejects.toThrow();
  });

  test('wrong key fails authentication', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const a = await pair(clientId, daemonId);
    const b = await pair(clientId, daemonId);
    const frame = await e2e.encryptPayload(a.clientKeys.c2d, { secret: 'x' }, 1);
    await expect(e2e.decryptPayload(b.clientKeys.c2d, frame)).rejects.toThrow();
  });

  test('FIX 2 — a c2d ciphertext fails to decrypt as d2c (direction binding)', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const { clientKeys } = await pair(clientId, daemonId);
    const frame = await e2e.encryptPayload(clientKeys.c2d, { kind: 'session.input', text: 'hi' }, 1);
    await expect(e2e.decryptPayload(clientKeys.d2c, frame)).rejects.toThrow();
  });

  test('wrong AAD (sessionId) fails authentication', async () => {
    const key = (await e2e.generateKeyPair()).privateKey;
    const frame = await e2e.encryptPayload(key, { a: 1 }, 1, 's1');
    await expect(e2e.decryptPayload(key, frame, 's2')).rejects.toThrow();
  });
});

describe('replay guard (caller-enforced counter comparison)', () => {
  test('regressed/repeated counters are visible to the caller', async () => {
    const key = (await e2e.generateKeyPair()).privateKey;
    const first = await e2e.encryptPayload(key, { n: 1 }, 5);
    const replay = await e2e.encryptPayload(key, { n: 1 }, 5);
    const older = await e2e.encryptPayload(key, { n: 1 }, 3);

    const d1 = await e2e.decryptPayload(key, first);
    const lastSeen = d1.counter;
    expect(lastSeen).toBe(5);

    const d2 = await e2e.decryptPayload(key, replay);
    expect(d2.counter <= lastSeen).toBe(true);

    const d3 = await e2e.decryptPayload(key, older);
    expect(d3.counter <= lastSeen).toBe(true);
  });
});

describe('SAS (short authentication string)', () => {
  test('deterministic and equal on both sides of the same pairing', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const { clientKeys, daemonKeys } = await pair(clientId, daemonId);
    const sasA1 = await e2e.sasDigits(clientKeys.c2d);
    const sasA2 = await e2e.sasDigits(clientKeys.c2d);
    const sasB = await e2e.sasDigits(daemonKeys.c2d);
    expect(sasA1).toBe(sasA2);
    expect(sasA1).toBe(sasB);
    expect(sasA1).toMatch(/^\d{6}$/);
  });
});

describe('nonce uniqueness', () => {
  test('N encryptions never repeat a nonce', async () => {
    const key = (await e2e.generateKeyPair()).privateKey;
    const N = 500;
    const nonces = new Set<string>();
    for (let i = 0; i < N; i++) {
      const frame = await e2e.encryptPayload(key, { i }, i);
      nonces.add(frame.enc.slice(0, 32));
    }
    expect(nonces.size).toBe(N);
  });
});
