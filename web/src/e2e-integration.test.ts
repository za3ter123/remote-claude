/**
 * Integration test proving the "decrypt before reduce" boundary from
 * PROTOCOL.md M2: relayState/reducer must only ever see plaintext payloads.
 * ClientE2E.decryptFrame() sits between the WebSocket and reduceRelay() in
 * useRelay.ts; this test exercises that composition directly, without a real
 * WebSocket or IndexedDB (a keypair is injected).
 */
import { describe, test, expect } from 'vitest';
import * as e2e from './crypto/e2e';
import { ClientE2E } from './e2eClient';
import { emptyState, reduceRelay } from './relayState';
import type { IncomingFrame, ServerFrame } from './protocol';

/** Simulate the daemon side of one pairing round-trip against a real ClientE2E
 * instance: build the `pair.ack` the daemon would send back, and derive the
 * matching directional keys independently (mirrors DaemonE2E.completePairing). */
async function daemonAck(clientE2E: ClientE2E, daemonId: e2e.KeyPair) {
  const hello = daemonHelloCapture.get(clientE2E);
  if (!hello) throw new Error('test bug: call initiatePairing via helper first');
  const clientEphPub = await e2e.pubKeyFromB64(hello.ephPub);
  const clientIdPub = await e2e.pubKeyFromB64(hello.idPub);
  const clientNonce = await e2e.pubKeyFromB64(hello.nonce);
  const daemonEph = await e2e.generateKeyPair();
  const daemonNonce = await e2e.generateNonce();
  const daemonKeys = await e2e.deriveSessionKeys(
    daemonEph.privateKey,
    clientEphPub,
    daemonId.publicKey,
    clientIdPub,
    daemonNonce,
    clientNonce,
  );
  const ackFrame: IncomingFrame = {
    type: 'msg',
    payload: {
      kind: 'pair.ack',
      ephPub: await e2e.pubKeyToB64(daemonEph.publicKey),
      idPub: await e2e.pubKeyToB64(daemonId.publicKey),
      nonce: await e2e.pubKeyToB64(daemonNonce),
    },
  };
  return { ackFrame, daemonKeys };
}

// Captures the client's pair.hello (sent via initiatePairing) so daemonAck()
// can build a matching pair.ack without re-plumbing sendRaw through every test.
// Stores the raw base64 strings synchronously — sendRaw is not awaited by
// initiatePairing(), so any async work in the callback must not be relied on
// to finish before initiatePairing()'s own promise resolves.
const daemonHelloCapture = new WeakMap<ClientE2E, { ephPub: string; idPub: string; nonce: string }>();

async function pairClient(clientId: e2e.KeyPair): Promise<ClientE2E> {
  const clientE2E = new ClientE2E(undefined, clientId);
  await clientE2E.initiatePairing((raw) => {
    daemonHelloCapture.set(clientE2E, { ephPub: raw.ephPub as string, idPub: raw.idPub as string, nonce: raw.nonce as string });
  });
  return clientE2E;
}

describe('E2E decrypt-before-reduce boundary', () => {
  test('pair.hello/pair.ack handshake pairs the client and derives a usable session key', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const clientE2E = await pairClient(clientId);

    expect(clientE2E.status.paired).toBe(false);

    const { ackFrame, daemonKeys } = await daemonAck(clientE2E, daemonId);
    const result = await clientE2E.decryptFrame(ackFrame);

    expect(result).toBeNull(); // pairing control frames never reach the reducer
    expect(clientE2E.status.paired).toBe(true);
    expect(clientE2E.status.sas).toMatch(/^\d{6}$/);

    // Sanity: the SAS the client computed matches what the daemon side would
    // independently compute from the same ephemeral ECDH (order-independence
    // is covered thoroughly in crypto/e2e.test.ts; this just confirms wiring).
    const daemonSas = await e2e.sasDigits(daemonKeys.c2d);
    expect(clientE2E.status.sas).toBe(daemonSas);
  });

  test('FIX 3 — app payloads sent before pairing completes are queued, not sent in cleartext', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const clientE2E = await pairClient(clientId);

    const sent: Record<string, unknown>[] = [];
    clientE2E.send({ kind: 'session.input', sessionId: 's1', text: 'secret prompt' }, (wire) => sent.push(wire));
    // Not paired yet — must not have gone out, cleartext or otherwise.
    expect(sent).toEqual([]);

    const { ackFrame } = await daemonAck(clientE2E, daemonId);
    await clientE2E.decryptFrame(ackFrame);
    // completePairing() kicks off the queue flush via the async sendChain
    // without awaiting it (fire-and-forget, matching real usage) — give the
    // encrypt-and-send microtasks a tick to actually run.
    await new Promise((r) => setTimeout(r, 20));

    // Pairing completed — the queued payload must now flush, encrypted.
    expect(sent.length).toBe(1);
    expect(sent[0]).toHaveProperty('enc');
    expect(sent[0]).not.toHaveProperty('text'); // never sent as plaintext
  });

  test('FIX 3 — failPairing() drops queued payloads and refuses further sends, never falling back to cleartext', async () => {
    const clientId = await e2e.generateKeyPair();
    const clientE2E = await pairClient(clientId);

    const sent: Record<string, unknown>[] = [];
    clientE2E.send({ kind: 'status.get' }, (wire) => sent.push(wire));
    expect(sent).toEqual([]);

    clientE2E.failPairing('Encryption handshake failed — refusing to send in cleartext');
    expect(clientE2E.status.error).toBe('Encryption handshake failed — refusing to send in cleartext');
    expect(sent).toEqual([]); // dropped, not flushed as plaintext

    clientE2E.send({ kind: 'sessions.list' }, (wire) => sent.push(wire));
    expect(sent).toEqual([]); // further sends refused too, not queued forever
  });

  test('an encrypted server frame is decrypted before it reaches reduceRelay', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const clientE2E = await pairClient(clientId);
    const { ackFrame, daemonKeys } = await daemonAck(clientE2E, daemonId);
    await clientE2E.decryptFrame(ackFrame);

    // Build the wire frame the daemon would actually send (daemon->client
    // direction, so it must use d2c — see FIX 2 direction binding).
    const started = { kind: 'session.started', sessionId: 's1', cwd: '/tmp/project' };
    const encFrame = await e2e.encryptPayload(daemonKeys.d2c, started, 1, 's1');
    const wireFrame: IncomingFrame = { type: 'msg', payload: { enc: encFrame.enc, sessionId: 's1' } };

    // 1) Feeding the raw ciphertext directly into reduceRelay must be a no-op —
    //    the reducer has no concept of `{ enc }` and must never see it in
    //    practice; this proves it degrades safely if it ever did.
    const stateFromRawCiphertext = reduceRelay(emptyState, wireFrame as unknown as ServerFrame);
    expect(stateFromRawCiphertext).toEqual(emptyState);
    expect(stateFromRawCiphertext.sessions['s1']).toBeUndefined();

    // 2) The real path: decrypt first, then reduce.
    const decryptedFrame = await clientE2E.decryptFrame(wireFrame);
    expect(decryptedFrame).not.toBeNull();
    const stateFromDecrypted = reduceRelay(emptyState, decryptedFrame as ServerFrame);
    expect(stateFromDecrypted.sessions['s1']).toBeDefined();
    expect(stateFromDecrypted.sessions['s1'].meta.cwd).toBe('/tmp/project');
    expect(stateFromDecrypted.sessions['s1'].meta.alive).toBe(true);
  });

  test('FIX 2 — a c2d (client->daemon) ciphertext is rejected when presented as a d2c frame', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const clientE2E = await pairClient(clientId);
    const { ackFrame, daemonKeys } = await daemonAck(clientE2E, daemonId);
    await clientE2E.decryptFrame(ackFrame);

    // Encrypt with c2d (the direction the DAEMON would decrypt with) and feed
    // it to the client's decryptFrame(), which only ever decrypts with d2c.
    const encFrame = await e2e.encryptPayload(daemonKeys.c2d, { kind: 'session.started', sessionId: 's1', cwd: '/x' }, 1, 's1');
    const wireFrame: IncomingFrame = { type: 'msg', payload: { enc: encFrame.enc, sessionId: 's1' } };

    const result = await clientE2E.decryptFrame(wireFrame);
    expect(result).toBeNull(); // wrong-direction ciphertext must not validate
  });

  test('tampered ciphertext is dropped (decryptFrame returns null), never reaches the reducer', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const clientE2E = await pairClient(clientId);
    const { ackFrame, daemonKeys } = await daemonAck(clientE2E, daemonId);
    await clientE2E.decryptFrame(ackFrame);

    const encFrame = await e2e.encryptPayload(daemonKeys.d2c, { kind: 'session.started', sessionId: 's1', cwd: '/x' }, 1, 's1');
    const tampered = encFrame.enc.slice(0, -1) + (encFrame.enc.slice(-1) === 'A' ? 'B' : 'A');
    const wireFrame: IncomingFrame = { type: 'msg', payload: { enc: tampered, sessionId: 's1' } };

    const result = await clientE2E.decryptFrame(wireFrame);
    expect(result).toBeNull();
  });

  test('replayed counter is dropped after the first delivery', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const clientE2E = await pairClient(clientId);
    const { ackFrame, daemonKeys } = await daemonAck(clientE2E, daemonId);
    await clientE2E.decryptFrame(ackFrame);

    const encFrame = await e2e.encryptPayload(daemonKeys.d2c, { kind: 'session.started', sessionId: 's1', cwd: '/x' }, 1, 's1');
    const wireFrame: IncomingFrame = { type: 'msg', payload: { enc: encFrame.enc, sessionId: 's1' } };

    const first = await clientE2E.decryptFrame(wireFrame);
    expect(first).not.toBeNull();
    const replay = await clientE2E.decryptFrame(wireFrame); // identical frame re-delivered
    expect(replay).toBeNull();
  });

  test('FIX 1 — two separate pairings for the same client identity derive different session keys (forward secrecy)', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();

    const firstClient = await pairClient(clientId);
    const { ackFrame: ack1 } = await daemonAck(firstClient, daemonId);
    await firstClient.decryptFrame(ack1);
    const sas1 = firstClient.status.sas;

    const secondClient = await pairClient(clientId); // fresh ephemeral+nonce, same identity
    const { ackFrame: ack2 } = await daemonAck(secondClient, daemonId);
    await secondClient.decryptFrame(ack2);
    const sas2 = secondClient.status.sas;

    expect(sas1).not.toBe(sas2); // different session keys are overwhelmingly likely to produce different SAS
  });

  test('a replayed pair.ack is ignored — it cannot reset the counter and resurrect old ciphertext', async () => {
    const clientId = await e2e.generateKeyPair();
    const daemonId = await e2e.generateKeyPair();
    const clientE2E = await pairClient(clientId);
    const { ackFrame, daemonKeys } = await daemonAck(clientE2E, daemonId);
    await clientE2E.decryptFrame(ackFrame);
    const sasBefore = clientE2E.status.sas;

    // Deliver a real daemon->client frame (counter 1) — accepted, advances recvCounter.
    const enc1 = await e2e.encryptPayload(daemonKeys.d2c, { kind: 'session.event', secret: 'first' }, 1, undefined);
    const frame1: IncomingFrame = { type: 'msg', payload: { enc: enc1.enc } };
    expect(await clientE2E.decryptFrame(frame1)).not.toBeNull();

    // Attacker replays the ORIGINAL pair.ack bytes. The guard must ignore it —
    // session unchanged, counter NOT reset, SAS unchanged.
    const replayAck = await clientE2E.decryptFrame(ackFrame);
    expect(replayAck).toBeNull();
    expect(clientE2E.status.sas).toBe(sasBefore); // same session, not re-derived

    // Now replay the captured counter-1 frame. With the counter intact it must
    // be rejected as a replay — NOT resurrected as new.
    const replayedOld = await clientE2E.decryptFrame(frame1);
    expect(replayedOld).toBeNull();
  });
});
