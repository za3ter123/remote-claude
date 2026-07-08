/**
 * Daemon-side E2E session: owns the persisted identity keypair, the (single)
 * active session established with the most recently paired client, replay-guard
 * counters, and the SAS console banner. See PROTOCOL.md M2 and
 * SECURITY-NOTES.md for the trust model and known gaps (notably: the wire
 * protocol carries no per-client sender id, so "per-client key" in the spec
 * is implemented here as one active session that a new completed pairing
 * replaces).
 */
import * as e2e from './crypto/e2e'
import { loadOrCreateKeypair } from './crypto/keystore'
import type { KeyPair } from './crypto/e2e'

type Dispatch = (payload: Record<string, unknown>) => void
type SendRaw = (payload: Record<string, unknown>) => void

interface ActiveSession {
  c2d: Uint8Array // decrypt client->daemon frames with this
  d2c: Uint8Array // encrypt daemon->client frames with this
  sendCounter: number
  recvCounter: number
}

interface QueuedSend {
  payload: Record<string, unknown>
  sendRaw: SendRaw
}

// Cap on payloads buffered before pairing completes (DoS guard).
const MAX_QUEUED_SENDS = 256

function sessionIdOf(payload: Record<string, unknown>): string | undefined {
  return typeof payload.sessionId === 'string' ? payload.sessionId : undefined
}

export class DaemonE2E {
  private keyPair: KeyPair | null = null
  private session: ActiveSession | null = null
  // Last completed pairing's client ephemeral + the ack we sent, so an
  // identical retried pair.hello is answered idempotently (no re-keying).
  private lastClientEph?: string
  private lastAck?: Record<string, unknown>
  private readonly ready: Promise<void>
  private sendChain: Promise<void> = Promise.resolve()
  // App payloads offered to send() before pairing completes are queued here
  // instead of going out in cleartext (see PROTOCOL.md M2, SECURITY-NOTES.md
  // "Known gaps" #2) — flushed in order through sendChain once completePairing()
  // derives a session key.
  private outboundQueue: QueuedSend[] = []
  // Serializes handleIncoming() calls: decrypt is async (WebCrypto + libsodium
  // WASM), so a burst of inbound frames could otherwise decrypt out of arrival
  // order — which would both dispatch out of order and make an in-order frame
  // "finishing late" look like a replay against our own counter. See
  // ClientE2E.decryptFrame() (web/src/e2eClient.ts) for the same pattern.
  private recvChain: Promise<void> = Promise.resolve()

  constructor(private stateDir: string) {
    this.ready = loadOrCreateKeypair(this.stateDir).then((kp) => {
      this.keyPair = kp
    })
  }

  /** True once a session key has been established with a client. */
  get paired(): boolean {
    return this.session !== null
  }

  /**
   * Route one incoming relayed payload. `pair.hello` is handled here and
   * never forwarded to `dispatch`. Encrypted payloads (`{ enc }`) are
   * decrypted, replay-checked, then handed to `dispatch` as plain objects —
   * callers never see ciphertext. Plaintext payloads are only accepted before
   * pairing (M1 fallback); once paired, plaintext is rejected and logged.
   */
  handleIncoming(payload: Record<string, unknown>, dispatch: Dispatch, sendRaw: SendRaw): Promise<void> {
    const step = this.recvChain.then(() => this.handleIncomingInner(payload, dispatch, sendRaw))
    this.recvChain = step.catch((err) => console.error('[e2e] handleIncoming failed:', err))
    return step
  }

  private async handleIncomingInner(payload: Record<string, unknown>, dispatch: Dispatch, sendRaw: SendRaw): Promise<void> {
    await this.ready
    if (payload.kind === 'pair.hello') {
      await this.completePairing(payload, sendRaw)
      return
    }
    if (typeof payload.enc === 'string') {
      if (!this.session) {
        console.error('[e2e] encrypted frame received before pairing — dropped')
        return
      }
      let decrypted: Awaited<ReturnType<typeof e2e.decryptPayload>>
      try {
        decrypted = await e2e.decryptPayload(this.session.c2d, { enc: payload.enc }, sessionIdOf(payload))
      } catch {
        console.error('[e2e] decrypt failed (tampered ciphertext or wrong key) — dropped')
        return
      }
      if (decrypted.counter <= this.session.recvCounter) {
        console.error(`[e2e] replay rejected — counter ${decrypted.counter} <= last seen ${this.session.recvCounter}`)
        return
      }
      this.session.recvCounter = decrypted.counter
      dispatch(decrypted.payload as Record<string, unknown>)
      return
    }
    // No plaintext app payloads, ever. `pair.hello` (handled above) is the only
    // plaintext frame the daemon accepts; every other payload must be `{ enc }`
    // (decrypted-and-dispatched in the branch above). Dropping the old
    // pre-pairing M1 fallback closes the downgrade where a relay that withholds
    // pair.hello/pair.ack could feed the daemon plaintext session.input/
    // permission.response indefinitely. Our client queues all app payloads until
    // paired (web/src/e2eClient.ts), so nothing legitimate is lost.
    console.error(`[e2e] plaintext payload rejected (kind=${String(payload.kind ?? '?')}) — E2E required`)
  }

  /**
   * Encrypt (if paired) and hand the wire frame to `sendRaw`. Before pairing
   * completes, the payload is queued rather than sent in cleartext (see
   * SECURITY-NOTES.md "Known gaps" #2 — this closes that gap) and flushed, in
   * order, once completePairing() derives a session key.
   */
  send(payload: Record<string, unknown>, sendRaw: SendRaw): void {
    if (!this.session) {
      // Bound the pre-pairing queue so a peer holding a half-paired connection
      // open can't drive unbounded memory growth (availability DoS).
      if (this.outboundQueue.length >= MAX_QUEUED_SENDS) {
        console.error('[e2e] outbound queue full while unpaired — dropping payload')
        return
      }
      this.outboundQueue.push({ payload, sendRaw })
      return
    }
    this.enqueueEncryptedSend(payload, sendRaw)
  }

  /**
   * Serializes overlapping async encrypt calls via a chain so wire order
   * matches call order — otherwise two concurrent encryptPayload() calls
   * could resolve out of order and trip the receiver's own replay guard.
   */
  private enqueueEncryptedSend(payload: Record<string, unknown>, sendRaw: SendRaw): void {
    this.sendChain = this.sendChain
      .then(() => this.buildWireFrame(payload))
      .then((wire) => sendRaw(wire))
      .catch((err) => console.error('[e2e] encrypt failed, frame dropped:', err))
  }

  private async buildWireFrame(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const session = this.session
    if (!session) return payload // should not happen — callers only reach here once paired
    session.sendCounter += 1
    const sessionId = sessionIdOf(payload)
    const frame = await e2e.encryptPayload(session.d2c, payload, session.sendCounter, sessionId)
    return sessionId ? { ...frame, sessionId } : frame
  }

  /**
   * Handle `pair.hello { ephPub, idPub, nonce }`: generate a fresh ephemeral
   * keypair + nonce for THIS pairing, derive both directional session keys
   * from the ephemeral ECDH (see crypto/e2e.ts deriveSessionKeys), and reply
   * with `pair.ack`. The session is only ever replaced here, with a freshly
   * derived key — so a replayed `pair.hello` cannot reproduce a prior
   * session's key (our ephemeral + nonce differ every time), and any
   * ciphertext captured under an earlier key fails to decrypt under the new
   * one instead of validating. See PROTOCOL.md M2 / SECURITY-NOTES.md.
   */
  private async completePairing(payload: Record<string, unknown>, sendRaw: SendRaw): Promise<void> {
    const clientEphB64 = typeof payload.ephPub === 'string' ? payload.ephPub : ''
    const clientIdB64 = typeof payload.idPub === 'string' ? payload.idPub : ''
    const clientNonceB64 = typeof payload.nonce === 'string' ? payload.nonce : ''
    if (!clientEphB64 || !clientIdB64 || !clientNonceB64 || !this.keyPair) return

    // Idempotent retry: the client re-sends an IDENTICAL pair.hello every 2s
    // until it sees our ack (reconnect-churn guard). If this hello matches the
    // one that produced the current session, re-send the SAME ack and keep the
    // session — do NOT re-derive, or we'd switch to a key the client (which
    // already paired on the first ack) no longer has, causing decrypt failures.
    if (clientEphB64 === this.lastClientEph && this.lastAck && this.session) {
      sendRaw(this.lastAck)
      return
    }

    let keys: Awaited<ReturnType<typeof e2e.deriveSessionKeys>>
    let ephKeyPair: KeyPair
    let nonce: Uint8Array
    try {
      const clientEphPub = await e2e.pubKeyFromB64(clientEphB64)
      const clientIdPub = await e2e.pubKeyFromB64(clientIdB64)
      const clientNonce = await e2e.pubKeyFromB64(clientNonceB64)
      ephKeyPair = await e2e.generateKeyPair()
      nonce = await e2e.generateNonce()
      keys = await e2e.deriveSessionKeys(
        ephKeyPair.privateKey,
        clientEphPub,
        this.keyPair.publicKey,
        clientIdPub,
        nonce,
        clientNonce,
      )
    } catch (err) {
      console.error('[e2e] pairing failed — bad client pairing material:', err)
      return
    }

    this.session = { c2d: keys.c2d, d2c: keys.d2c, sendCounter: 0, recvCounter: 0 }
    const ack: Record<string, unknown> = {
      kind: 'pair.ack',
      // Echo the client ephemeral key this ack answers. The relay broadcasts
      // daemon->client frames to EVERY client in the room, so a client must be
      // able to tell "is this ack for MY pair.hello?" — otherwise, with more
      // than one client (or a dev double-connect), a client could lock onto an
      // ack meant for another and end up with a key the daemon isn't using.
      forEph: clientEphB64,
      ephPub: await e2e.pubKeyToB64(ephKeyPair.publicKey),
      idPub: await e2e.pubKeyToB64(this.keyPair.publicKey),
      nonce: await e2e.pubKeyToB64(nonce),
    }
    // Remember this pairing so an identical retried pair.hello is answered
    // idempotently (see the early-return above) instead of re-keying.
    this.lastClientEph = clientEphB64
    this.lastAck = ack
    sendRaw(ack)
    const sas = await e2e.sasDigits(keys.c2d)
    printSas(sas)

    const queued = this.outboundQueue
    this.outboundQueue = []
    for (const { payload: queuedPayload, sendRaw: queuedSendRaw } of queued) {
      this.enqueueEncryptedSend(queuedPayload, queuedSendRaw)
    }
  }
}

function printSas(code: string): void {
  const spaced = code.split('').join(' ')
  console.log('')
  console.log('  ================================')
  console.log(`   E2E paired — SAS: ${spaced}`)
  console.log('   Confirm this matches the client.')
  console.log('  ================================')
  console.log('')
}
