import { useState } from 'react';
import { IconTerminal } from './Icons';

type Props = {
  initialUrl: string;
  initialPair: string;
  onConnect: (url: string, pairCode: string) => void;
};

export function Connect({ initialUrl, initialPair, onConnect }: Props) {
  const [url, setUrl] = useState(initialUrl);
  const [pair, setPair] = useState(initialPair);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const u = url.trim();
    const p = pair.trim();
    if (!u || p.length < 6) return;
    onConnect(u, p);
  };

  const pairOk = pair.trim().length >= 6;

  return (
    <div className="connect">
      <form className="connect-card" onSubmit={submit}>
        <div className="brand">
          <span className="brand-mark">
            <IconTerminal size={22} />
          </span>
          <div>
            <h1>Remote Claude</h1>
            <p className="muted">Drive your PC's Claude Code from anywhere.</p>
          </div>
        </div>

        <label className="field">
          <span>Relay URL</span>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="ws://localhost:8787/ws"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>

        <label className="field">
          <span>Pair code</span>
          <input
            value={pair}
            onChange={(e) => setPair(e.target.value.toUpperCase())}
            placeholder="ABC123"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            className="mono"
          />
          <small className="muted">Printed in your daemon's console at startup.</small>
        </label>

        <button type="submit" className="btn primary" disabled={!pairOk || !url.trim()}>
          Connect
        </button>
      </form>
    </div>
  );
}
