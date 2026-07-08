// Flagship plugin panel — a lightweight terminal (no xterm/native-pty deps).
// Opens a daemon-side shell on mount, streams stdout/stderr as text chunks,
// and sends line input back. Styled purely from theme CSS vars, proving
// plugin surfaces inherit whatever theme is active. See PLUGINS.md.
import { useEffect, useRef, useState } from 'react';
import type { TermEvent } from './types';

type Props = {
  openTerminal: () => Promise<{ termId: string }>;
  sendTerminal: (termId: string, data: string) => void;
  closeTerminal: (termId: string) => void;
  onTermData: (termId: string, cb: (event: TermEvent) => void) => () => void;
};

type State = { status: 'opening' } | { status: 'error'; message: string } | { status: 'ready'; termId: string };

export function TerminalPanel({ openTerminal, sendTerminal, closeTerminal, onTermData }: Props) {
  const [state, setState] = useState<State>({ status: 'opening' });
  const [lines, setLines] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const bufRef = useRef('');
  const outRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    let openedTermId: string | null = null;

    void openTerminal().then(({ termId }) => {
      if (cancelled) return;
      openedTermId = termId;
      setState({ status: 'ready', termId });
      unsubscribe = onTermData(termId, (event) => {
        if (event.kind === 'data') {
          bufRef.current += event.data;
          const parts = bufRef.current.split('\n');
          bufRef.current = parts.pop() ?? '';
          if (parts.length > 0) setLines((prev) => [...prev, ...parts]);
        } else {
          setLines((prev) => [...prev, `[process exited with code ${event.code}]`]);
        }
      });
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
      if (openedTermId) closeTerminal(openedTermId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open/subscribe once per mount, not per prop identity
  }, []);

  useEffect(() => {
    outRef.current?.scrollTo({ top: outRef.current.scrollHeight });
  }, [lines]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (state.status !== 'ready' || !draft) return;
    sendTerminal(state.termId, draft + '\n');
    setDraft('');
  };

  return (
    <div className="terminal-panel">
      <div className="terminal-output" ref={outRef}>
        {state.status === 'opening' && <div className="terminal-hint">Opening terminal…</div>}
        {state.status === 'error' && <div className="terminal-hint terminal-error">{state.message}</div>}
        {lines.map((line, i) => (
          <div key={i} className="terminal-line">{line}</div>
        ))}
      </div>
      <form className="terminal-input-row" onSubmit={submit}>
        <span className="terminal-prompt">$</span>
        <input
          className="terminal-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={state.status !== 'ready'}
          placeholder={state.status === 'ready' ? 'Type a command…' : ''}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      </form>
    </div>
  );
}
