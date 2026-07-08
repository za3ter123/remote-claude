import { useState } from 'react';
import { IconX } from './Icons';
import type { PermissionMode, EffortLevel } from '../protocol';
import type { SessionView } from '../useRelay';

type Props = {
  session: SessionView;
  onSetMode: (sessionId: string, mode: PermissionMode) => void;
  onSetModel: (sessionId: string, model: string) => void;
  onSetEffort: (sessionId: string, level: EffortLevel) => void;
  onClose: () => void;
};

const MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
const EFFORTS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh'];

const KNOWN_MODELS: { label: string; id: string }[] = [
  { label: 'Fable 5', id: 'claude-fable-5' },
  { label: 'Opus 4.8', id: 'claude-opus-4-8' },
  { label: 'Opus 4.8 (1M)', id: 'claude-opus-4-8[1m]' },
  { label: 'Sonnet 5', id: 'claude-sonnet-5' },
  { label: 'Haiku 4.5', id: 'claude-haiku-4-5-20251001' },
];

export function ModelSheet({ session, onSetMode, onSetModel, onSetEffort, onClose }: Props) {
  const sid = session.meta.sessionId;
  const currentMode = session.meta.permissionMode;
  const currentModel = session.meta.model;
  const currentEffort = session.meta.effort;
  const [customOpen, setCustomOpen] = useState(false);
  const [customModel, setCustomModel] = useState('');

  const submitCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const m = customModel.trim();
    if (m) onSetModel(sid, m);
  };

  const available = session.meta;
  const availableSummary = `${available.slashCommands?.length ?? 0} commands · ${available.skills?.length ?? 0} skills · ${available.tools?.length ?? 0} tools · ${available.agents?.length ?? 0} agents`;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <span>Session controls</span>
          <button type="button" className="btn ghost icon" onClick={onClose} title="Close">
            <IconX />
          </button>
        </div>

        <div className="sheet-section">
          <div className="sheet-label">Model</div>
          <div className="model-list">
            {KNOWN_MODELS.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`model-item ${m.id === currentModel ? 'active' : ''}`}
                onClick={() => onSetModel(sid, m.id)}
              >
                <span>{m.label}</span>
                <span className="mono muted">{m.id}</span>
              </button>
            ))}
          </div>
          <button type="button" className="btn ghost sm" onClick={() => setCustomOpen((v) => !v)}>
            Custom…
          </button>
          {customOpen && (
            <form className="model-row" onSubmit={submitCustom}>
              <input
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
                placeholder="e.g. claude-sonnet-4-5"
                className="mono"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
              <button type="submit" className="btn primary sm" disabled={!customModel.trim()}>
                Set
              </button>
            </form>
          )}
        </div>

        <div className="sheet-section">
          <div className="sheet-label">Effort</div>
          <div className="mode-grid">
            {EFFORTS.map((level) => (
              <button
                key={level}
                type="button"
                className={`btn sm ${level === currentEffort ? 'primary' : 'ghost'}`}
                onClick={() => onSetEffort(sid, level)}
              >
                {level}
              </button>
            ))}
          </div>
        </div>

        <div className="sheet-section">
          <div className="sheet-label">Permission mode</div>
          <div className="mode-grid">
            {MODES.map((m) => (
              <button
                key={m}
                type="button"
                className={`btn sm ${m === currentMode ? 'primary' : 'ghost'}`}
                onClick={() => onSetMode(sid, m)}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        <div className="sheet-section">
          <div className="sheet-label">Available</div>
          <div className="muted">{availableSummary}</div>
        </div>
      </div>
    </div>
  );
}
