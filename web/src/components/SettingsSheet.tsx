import { useState } from 'react';
import { IconCheck, IconX } from './Icons';
import { useTheme } from '../theme/useTheme';

type Props = {
  initialUrl: string;
  initialPairCode: string;
  onSaveReconnect: (url: string, pairCode: string) => void;
  onDisconnect: () => void;
  onClose: () => void;
};

export function SettingsSheet({ initialUrl, initialPairCode, onSaveReconnect, onDisconnect, onClose }: Props) {
  const [url, setUrl] = useState(initialUrl);
  const [pairCode, setPairCode] = useState(initialPairCode);
  const { themeId, setTheme, themes } = useTheme();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const u = url.trim();
    const p = pairCode.trim();
    if (!u || !p) return;
    onSaveReconnect(u, p);
    onClose();
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <span>Settings</span>
          <button type="button" className="btn ghost icon" onClick={onClose} title="Close">
            <IconX />
          </button>
        </div>

        <form className="sheet-section" onSubmit={submit}>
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
              value={pairCode}
              onChange={(e) => setPairCode(e.target.value.toUpperCase())}
              placeholder="ABC123"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              className="mono"
            />
          </label>

          <button type="submit" className="btn primary" disabled={!url.trim() || !pairCode.trim()}>
            Save &amp; reconnect
          </button>
        </form>

        <div className="sheet-section">
          <span className="sheet-label">Theme</span>
          <div className="theme-grid">
            {themes.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`theme-swatch ${themeId === t.id ? 'active' : ''}`}
                onClick={() => setTheme(t.id)}
                title={t.name}
                style={{ background: t.vars['--bg-2'], borderColor: t.vars['--border-hi'] }}
              >
                <span className="theme-swatch-dots">
                  <span className="theme-swatch-dot" style={{ background: t.vars['--accent'] }} />
                  <span className="theme-swatch-dot" style={{ background: t.vars['--text'] }} />
                </span>
                <span className="theme-swatch-name" style={{ color: t.vars['--text'] }}>{t.name}</span>
                {themeId === t.id && (
                  <span className="theme-swatch-check">
                    <IconCheck size={14} />
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <button type="button" className="btn deny" onClick={onDisconnect}>
          Disconnect
        </button>
      </div>
    </div>
  );
}
