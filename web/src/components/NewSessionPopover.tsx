// Small popover/card for starting a new session — shared by Chat's topbar
// button and the sidebar's new-session button (both anchor the same shape).
import { useState } from 'react';

type Props = {
  onStart: (cwd: string | null) => void;
  onCancel: () => void;
};

export function NewSessionPopover({ onStart, onCancel }: Props) {
  const [cwd, setCwd] = useState('');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    onStart(cwd.trim() || null);
  };

  return (
    <>
      <div className="popover-backdrop" onClick={onCancel} />
      <form className="new-session-pop" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <label className="field">
          <span>Working directory</span>
          <input
            value={cwd}
            onChange={(e) => setCwd(e.target.value)}
            placeholder="blank = daemon default"
            autoFocus
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <small className="muted">Leave blank to use the daemon's default working directory.</small>
        </label>
        <div className="new-session-pop-actions">
          <button type="button" className="btn ghost sm" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn primary sm">Start</button>
        </div>
      </form>
    </>
  );
}
