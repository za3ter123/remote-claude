import { useState } from 'react';
import type { E2EStatus } from '../e2eClient';

type Props = {
  e2e: E2EStatus;
  /** Only warn once we're actually talking to a daemon — avoids a flash during connect. */
  daemonOnline: boolean;
};

/**
 * M2 — shows the 6-digit SAS once paired (dismissible after the user
 * confirms it matches the daemon console) or a persistent "NOT ENCRYPTED"
 * warning when the session fell back to M1 plaintext. See PROTOCOL.md M2.
 */
export function E2EChip({ e2e, daemonOnline }: Props) {
  const [dismissed, setDismissed] = useState(false);

  if (e2e.paired && e2e.sas) {
    if (dismissed) return null;
    return (
      <div className="banner e2e-sas">
        <span>
          Encrypted. Safety check — the number on your PC's terminal should read{' '}
          <strong className="mono">{e2e.sas}</strong>. (Just confirm it matches — you never type this.)
        </span>
        <button type="button" className="btn ghost sm" onClick={() => setDismissed(true)}>
          It matches
        </button>
      </div>
    );
  }

  // Non-dismissible, never suppressed: pairing was attempted and failed/timed
  // out. Messages queued behind it were dropped, not sent in cleartext — see
  // e2eClient.ts failPairing() / SECURITY-NOTES.md "Known gaps".
  if (e2e.error) {
    return <div className="banner error e2e-error">{e2e.error}</div>;
  }

  // Truly-legacy fallback only: a peer that never implements pair.hello/pair.ack
  // at all. See SECURITY-NOTES.md "Backward-compat / fallback (M1 plaintext)".
  if (daemonOnline && !e2e.paired) {
    return <div className="banner warn e2e-warn">NOT ENCRYPTED — this session is plaintext (M1 fallback).</div>;
  }

  return null;
}
