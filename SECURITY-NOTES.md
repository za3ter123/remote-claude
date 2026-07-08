# SECURITY-NOTES — M2 E2E Encryption

Scope: `PROTOCOL.md` "M2 — E2E encryption". Documents the scheme as actually
implemented after two independent security review rounds. Read alongside
`daemon/src/crypto/e2e.ts` / `web/src/crypto/e2e.ts` (byte-identical) and
`daemon/src/e2eSession.ts` / `web/src/e2eClient.ts` (per-side wiring).

## Primitives (libsodium-wrappers, both sides)

- **Key agreement:** X25519 ECDH via `crypto_scalarmult` over **fresh ephemeral
  keypairs generated per pairing** (forward secrecy — the session key exists
  only as long as the ephemeral keys, which are never persisted). Each side also
  has a **persistent identity keypair** (daemon: on disk; client: IndexedDB)
  mixed into key derivation to bind "who this is." The all-zero degenerate ECDH
  output (low-order/small-subgroup point) is explicitly rejected.
- **KDF:** HKDF-SHA256 (RFC 5869), hand-implemented over WebCrypto
  `crypto.subtle` HMAC-SHA256 (`libsodium-wrappers@0.8.4` has no HKDF export;
  WebCrypto exists in both browser and Bun/Node, keeping the two `e2e.ts` copies
  identical). Two **directional** keys are derived from the one ECDH point:
  - `c2d = HKDF(ikm=ECDH, salt=sorted(nonceA,nonceB), info="remote-claude-c2d" || sorted(ephA,ephB) || sorted(idA,idB))`
  - `d2c` = same, with `info="remote-claude-d2c"`.
  Binding both ephemeral **and** identity pubkeys plus both per-party 16-byte
  nonces means (a) the key differs every pairing, and (b) a replayed `pair.hello`
  can never reproduce a prior key. Distinct `info` per direction makes `c2d` and
  `d2c` cryptographically independent — a frame reflected back at its sender
  fails to authenticate.
  - SAS: `HKDF(ikm=c2d, info="remote-claude-sas")` → 6 digits. Deterministic and
    equal on both ends; binds the actual ephemeral exchange, so a substituted
    key changes the SAS on both sides.
- **AEAD:** XChaCha20-Poly1305 (`crypto_aead_xchacha20poly1305_ietf`). Fresh
  random 24-byte nonce per message, prepended to ciphertext, base64 → `{ enc }`.
  AAD = the message's `sessionId` when present.
- **Replay guard:** a monotonic counter is carried *inside* the encrypted
  plaintext (`{ c, p }`), authenticated by the AEAD tag. Each side tracks the
  last-seen counter **per direction** and rejects `counter <= lastSeen`.

## Wire shape

```
msg.payload = { enc: "<base64 nonce(24) || ciphertext+tag>", sessionId?: "s1" }
```

`sessionId` rides in cleartext alongside `enc` and doubles as AEAD associated
data: the relay learns *which session* a message is for, nothing about content.

`pair.hello` / `pair.ack` are the only payloads never wrapped in `{ enc }`
(no key exists yet). They carry `{ ephPub, idPub, nonce }` and are sent as
ordinary `msg` payloads so the relay needs zero frame-type changes.

## Handshake

1. Client generates a fresh ephemeral keypair + nonce, sends `pair.hello`
   `{ ephPub, idPub, nonce }` right after `hello.ok`.
2. Daemon generates its own fresh ephemeral keypair + nonce, derives the two
   directional keys, replies `pair.ack { ephPub, idPub, nonce }`.
3. Client derives the same two keys from the ack.
4. Both compute + display the 6-digit SAS (daemon → console, client → chip).
   Advisory MITM-detection aid; not a hard gate.

**Pair exactly once per connection.** Both sides refuse to reprocess a pairing
message once a session exists: the daemon only ever *replaces* its session on a
genuinely new `pair.hello` (fresh ephemeral each time), and the client **ignores
any duplicate `pair.ack`** (`ClientE2E.decryptFrameInner`) and discards its
ephemeral material after first use. This closes the replay-a-captured-handshake
→ reset-counter → resurrect-old-ciphertext attack in both directions.

## Threat model

**Relay sees:** frame types, sender role, and `sessionId` metadata. Never
payload content once paired.

**Relay cannot:** decrypt `{ enc }` (no key material crosses it), forge a valid
payload (AEAD tag), replay an old payload (per-direction counter guard), replay
a captured handshake to reset counters (fresh ephemeral + once-only pairing),
or reflect a frame back at its sender (directional keys). It *can* drop/reorder
frames (delivery/order is enforced client/daemon-side, not by any relay
contract).

**No plaintext downgrade.** The daemon accepts exactly one plaintext payload —
`pair.hello`; every other payload must be `{ enc }`, else it is dropped and
logged. The client queues all app payloads until paired and hard-fails after a
10s pairing timeout (`failPairing`) rather than ever sending cleartext. So a
relay that withholds `pair.hello`/`pair.ack` cannot coax sensitive plaintext out
of either side — pairing simply never completes and sends are refused.

**MITM posture:** an on-path attacker could substitute its own ephemeral key
during pairing (classic DH MITM). **The SAS is the defense** — substitution
changes the 6 digits on both ends, so an operator who compares them detects it.
Inherent to any QR/code-less initial pairing without an out-of-band channel
(same tradeoff as Signal safety numbers). SAS is advisory; a user who ignores
it gets no MITM protection.

## Key storage

- **Daemon identity keypair:** base64 JSON in `<stateDir>/e2e-keypair.json`.
  `chmod 0600` best-effort; **not** a real boundary on Windows (NTFS ≠ POSIX
  modes) — same trust assumption as `~/.claude/.credentials.json`.
- **Client identity keypair:** IndexedDB, never `localStorage`. Not
  hardware-backed / not encrypted-at-rest — a successful XSS with IndexedDB
  access can exfiltrate the raw key (libsodium's raw X25519 API can't produce a
  non-extractable WebCrypto key). Ephemeral keypairs + nonces are memory-only
  and discarded after pairing.

## Availability

Pre-pairing outbound queues on both sides are capped (`MAX_QUEUED_SENDS = 256`);
payloads past the cap are dropped with a log, so a peer holding a half-paired
connection open can't drive unbounded memory growth.

## Ordering (why serialized async chains exist)

`encrypt/decryptPayload` are async (WebCrypto + WASM). Outbound sends and inbound
frames are each serialized through a promise chain (`sendChain`/`recvChain`) on
both sides so wire/dispatch order matches call/arrival order — otherwise a
lower-counter frame could land after a higher one and the per-direction replay
guard would false-positive.

## Review history

- Round 1 found CRITICAL (static-key `pair.hello` replay resets counter) + HIGH
  (single non-directional key → reflection) + MEDIUM (indefinite plaintext
  downgrade). Fix: ephemeral per-pairing keys + nonces, directional keys,
  queue-until-paired.
- Round 2 confirmed HIGH closed, but found the fix left the **client-side**
  mirror of the CRITICAL open (a replayed `pair.ack` reset the client counter).
  Fix (this revision): client ignores duplicate `pair.ack` and discards
  ephemeral material after use; daemon drops the last plaintext fallback
  entirely; both queues capped. Regression test:
  `web/src/e2e-integration.test.ts` "a replayed pair.ack is ignored…".

## Known gaps (remaining, lower severity)

1. **No true per-client daemon keys.** The relay forwards frames with no sender
   id, so the daemon keeps **one** active session, replaced by the most recent
   completed `pair.hello`. Two simultaneous clients: last to pair wins, the
   other's next message is rejected — a functional limitation, not a confiden-
   tiality hole. A real fix needs a per-connection id on forwarded frames
   (a relay wire change PROTOCOL.md deferred).
2. **SAS advisory, not enforced** (by design — spec says non-blocking).
3. **Daemon keypair has no real ACL on Windows** (chmod 0600 best-effort).
4. **Client key extractable from IndexedDB** under XSS (no non-extractable
   option with raw X25519).
5. **No key rotation / revocation** short of deleting the daemon state dir.
6. **Transport is `ws://`.** App-layer E2E is independent of transport, but a
   **public deployment MUST also use `wss://`** — otherwise connection metadata
   (IPs, timing, room/pairCode, peer join/leave) is exposed to the network path.
   This is the last must-do before exposing the relay publicly.
