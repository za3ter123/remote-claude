/**
 * remote-claude E2E crypto (M2). See PROTOCOL.md "M2 — E2E encryption".
 *
 * Primitives:
 *  - X25519 (libsodium crypto_scalarmult) for ECDH key agreement. Each pairing
 *    uses a fresh EPHEMERAL X25519 keypair on both sides (generated in-memory,
 *    never persisted) in addition to each side's persistent identity keypair
 *    — the session key is derived only from the ephemeral ECDH, giving
 *    forward secrecy: compromising a long-term identity key afterwards can't
 *    recover a past session key.
 *  - HKDF-SHA256 (RFC 5869, implemented over WebCrypto HMAC — libsodium-wrappers
 *    has no crypto_kdf_hkdf_sha256_* export) to turn the raw ECDH point into
 *    two 32-byte directional symmetric keys (client→daemon / daemon→client).
 *    The HKDF info is domain-separated per direction and binds both parties'
 *    ephemeral AND identity public keys; the HKDF salt binds both parties'
 *    single-use pairing nonces. Together this means a replayed `pair.hello`
 *    can never rederive a previous pairing's key (the responder's ephemeral
 *    key + nonce are fresh every time), and ciphertext sent in one direction
 *    can never be replayed back as if it came from the other direction.
 *  - XChaCha20-Poly1305 (libsodium crypto_aead_xchacha20poly1305_ietf) AEAD for
 *    every msg.payload. Fresh random 24-byte nonce per frame, prepended to the
 *    ciphertext, base64-encoded.
 *  - A monotonic per-sender counter carried *inside* the encrypted plaintext
 *    guards against replay: the receiver rejects counters <= the last one seen
 *    from that peer.
 *
 * This module is copy-identical in daemon/src/crypto/e2e.ts and
 * web/src/crypto/e2e.ts (no shared build between the two packages — see
 * PROTOCOL.md M2 "Structure").
 */
import sodium from 'libsodium-wrappers'

export interface KeyPair {
  publicKey: Uint8Array
  privateKey: Uint8Array
}

export interface DirectionalKeys {
  c2d: Uint8Array // client -> daemon
  d2c: Uint8Array // daemon -> client
}

export interface EncryptedFrame {
  enc: string
}

export interface DecryptedFrame {
  counter: number
  payload: unknown
}

const EPH_CONTEXT_C2D = 'remote-claude-c2d'
const EPH_CONTEXT_D2C = 'remote-claude-d2c'
const SAS_CONTEXT = 'remote-claude-sas'
const HASH_LEN = 32 // SHA-256 output / HKDF salt length

let readyPromise: Promise<typeof sodium> | null = null

/** Resolve once libsodium's WASM is loaded. Safe to call repeatedly. */
async function ensureReady(): Promise<typeof sodium> {
  if (!readyPromise) readyPromise = sodium.ready.then(() => sodium)
  return readyPromise
}

// --- HKDF-SHA256 (RFC 5869) over WebCrypto HMAC-SHA256 ----------------------
// WebCrypto (crypto.subtle) is available in both the browser and Bun/Node, so
// this needs no extra dependency and keeps the daemon/web copies identical.

async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  // Copy into plain ArrayBuffer-backed views — WebCrypto's BufferSource type
  // (and newer TS DOM lib Uint8Array<ArrayBuffer> generics) reject the
  // libsodium-wrappers Uint8Array<ArrayBufferLike> views directly.
  const keyBuf = key.slice().buffer as ArrayBuffer
  const dataBuf = data.slice().buffer as ArrayBuffer
  const cryptoKey = await crypto.subtle.importKey('raw', keyBuf, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, dataBuf)
  return new Uint8Array(sig)
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

/** HKDF-SHA256 extract-then-expand over raw `info` bytes (RFC 5869). */
async function hkdfExpand(ikm: Uint8Array, salt: Uint8Array, infoBytes: Uint8Array, length: number): Promise<Uint8Array> {
  const prk = await hmacSha256(salt, ikm)
  let t: Uint8Array = new Uint8Array(0)
  let okm: Uint8Array = new Uint8Array(0)
  let counter = 1
  while (okm.length < length) {
    const input = concatBytes(t, infoBytes, Uint8Array.of(counter))
    t = await hmacSha256(prk, input)
    okm = concatBytes(okm, t)
    counter++
    if (counter > 255) throw new Error('hkdf: requested length too long')
  }
  return okm.slice(0, length)
}

/** HKDF-SHA256 with a UTF-8 string `info` (convenience wrapper over hkdfExpand). */
async function hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: string, length: number): Promise<Uint8Array> {
  return hkdfExpand(ikm, salt, new TextEncoder().encode(info), length)
}

/** Lexicographic compare of two byte arrays (equal-length keys/nonces here). */
function cmpBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return a.length - b.length
}

/** Order-independent byte concat: both peers concat the same two byte strings in the same order. */
function sortedConcat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const [first, second] = cmpBytes(a, b) <= 0 ? [a, b] : [b, a]
  return concatBytes(first, second)
}

/** HKDF `info` for one direction: context string || sorted(ephA,ephB) || sorted(idA,idB). */
function directionalInfo(context: string, ephA: Uint8Array, ephB: Uint8Array, idA: Uint8Array, idB: Uint8Array): Uint8Array {
  return concatBytes(new TextEncoder().encode(context), sortedConcat(ephA, ephB), sortedConcat(idA, idB))
}

// --- Public API --------------------------------------------------------------

/** Generate a fresh X25519 keypair (used for both persistent identity keys and per-pairing ephemeral keys). */
export async function generateKeyPair(): Promise<KeyPair> {
  const s = await ensureReady()
  const kp = s.crypto_kx_keypair()
  return { publicKey: kp.publicKey, privateKey: kp.privateKey }
}

/** Generate a fresh random 16-byte single-use pairing nonce. */
export async function generateNonce(): Promise<Uint8Array> {
  const s = await ensureReady()
  return s.randombytes_buf(16)
}

/**
 * Derive the two directional session keys (client→daemon, daemon→client) from
 * a fresh ECDH of this pairing's EPHEMERAL keypairs. Forward secret — the
 * ephemeral private keys never touch disk and are discarded once the pairing
 * completes. Binds both parties' ephemeral and identity public keys (info)
 * and both parties' single-use pairing nonces (salt), so:
 *  - a replayed `pair.hello` combined with the responder's fresh ephemeral
 *    key + nonce always derives a key different from any prior pairing's —
 *    ciphertext captured under an old key cannot be replayed into validity;
 *  - the two directions get cryptographically distinct keys, so a ciphertext
 *    sent in one direction can never be replayed/decrypted as if sent in the
 *    other (reflection).
 * Order-independent: both sides pass their own material as "my*" and the
 * peer's as "their*" and get the same two keys out, labeled the same way.
 */
export async function deriveSessionKeys(
  myEphPriv: Uint8Array,
  theirEphPub: Uint8Array,
  myIdPub: Uint8Array,
  theirIdPub: Uint8Array,
  myNonce: Uint8Array,
  theirNonce: Uint8Array,
): Promise<DirectionalKeys> {
  const s = await ensureReady()
  const myEphPub = s.crypto_scalarmult_base(myEphPriv)
  const shared = s.crypto_scalarmult(myEphPriv, theirEphPub)
  // Reject the degenerate all-zero output (small-subgroup / low-order point attack).
  if (shared.every((b) => b === 0)) {
    throw new Error('e2e: degenerate ECDH shared secret (low-order public key)')
  }
  const salt = sortedConcat(myNonce, theirNonce)
  const c2d = await hkdfExpand(shared, salt, directionalInfo(EPH_CONTEXT_C2D, myEphPub, theirEphPub, myIdPub, theirIdPub), 32)
  const d2c = await hkdfExpand(shared, salt, directionalInfo(EPH_CONTEXT_D2C, myEphPub, theirEphPub, myIdPub, theirIdPub), 32)
  return { c2d, d2c }
}

/**
 * Encrypt a payload object for the wire. Wraps `{ c: counter, p: payload }` in
 * XChaCha20-Poly1305 with a fresh random nonce, AAD = sessionId (if given).
 * Returns `{ enc: base64(nonce || ciphertext) }` — the shape that replaces
 * `msg.payload` on the wire.
 */
export async function encryptPayload(
  key: Uint8Array,
  payload: unknown,
  counter: number,
  aadSessionId?: string,
): Promise<EncryptedFrame> {
  const s = await ensureReady()
  const nonce = s.randombytes_buf(s.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES)
  const plaintext = new TextEncoder().encode(JSON.stringify({ c: counter, p: payload }))
  const aad = aadSessionId !== undefined ? new TextEncoder().encode(aadSessionId) : null
  const ciphertext = s.crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, aad, null, nonce, key)
  const combined = concatBytes(nonce, ciphertext)
  return { enc: s.to_base64(combined, s.base64_variants.ORIGINAL) }
}

/**
 * Decrypt a `{ enc }` wire frame back to `{ counter, payload }`. Throws on any
 * authentication failure (tampered ciphertext, wrong key, wrong AAD/sessionId).
 * Does NOT enforce the replay guard — callers must compare `counter` against
 * the last seen counter for that peer/session themselves (see PROTOCOL.md).
 */
export async function decryptPayload(
  key: Uint8Array,
  frame: EncryptedFrame,
  aadSessionId?: string,
): Promise<DecryptedFrame> {
  const s = await ensureReady()
  const combined = s.from_base64(frame.enc, s.base64_variants.ORIGINAL)
  const nonceLen = s.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES
  if (combined.length < nonceLen) throw new Error('e2e: ciphertext too short')
  const nonce = combined.slice(0, nonceLen)
  const ciphertext = combined.slice(nonceLen)
  const aad = aadSessionId !== undefined ? new TextEncoder().encode(aadSessionId) : null
  const plaintext = s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, ciphertext, aad, nonce, key)
  const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as { c: number; p: unknown }
  if (typeof parsed.c !== 'number') throw new Error('e2e: malformed plaintext (missing counter)')
  return { counter: parsed.c, payload: parsed.p }
}

/** Deterministic 6-digit SAS (short authentication string) from one of the session keys. */
export async function sasDigits(key: Uint8Array): Promise<string> {
  const salt = new Uint8Array(HASH_LEN)
  const bytes = await hkdfSha256(key, salt, SAS_CONTEXT, 4)
  const n = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, false)
  return String(n % 1_000_000).padStart(6, '0')
}

/** base64 helpers for sending raw key/nonce bytes over the wire (pair.hello/pair.ack). */
export async function pubKeyToB64(pub: Uint8Array): Promise<string> {
  const s = await ensureReady()
  return s.to_base64(pub, s.base64_variants.ORIGINAL)
}

export async function pubKeyFromB64(b64: string): Promise<Uint8Array> {
  const s = await ensureReady()
  return s.from_base64(b64, s.base64_variants.ORIGINAL)
}
