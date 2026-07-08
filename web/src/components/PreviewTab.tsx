import { useCallback, useState } from 'react';
import { IconRefresh } from './Icons';
import { b64ToBytes } from '../lib/binary';
import type { DaemonPayload } from '../protocol';

type FetchHttp = (port: number, path: string) => Promise<Extract<DaemonPayload, { kind: 'http.response' | 'http.error' }>>;

type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; statusCode: number; html: string };

export function PreviewTab({ fetchHttp }: { fetchHttp: FetchHttp }) {
  const [port, setPort] = useState('3000');
  const [path, setPath] = useState('/');
  const [state, setState] = useState<State>({ status: 'idle' });

  const go = useCallback(async () => {
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setState({ status: 'error', message: 'Enter a valid port (1-65535).' });
      return;
    }
    setState({ status: 'loading' });
    const reply = await fetchHttp(p, path.trim() || '/');
    if (reply.kind === 'http.error') {
      setState({ status: 'error', message: reply.message });
      return;
    }
    const html = new TextDecoder().decode(b64ToBytes(reply.bodyB64));
    setState({ status: 'ready', statusCode: reply.status, html });
  }, [fetchHttp, port, path]);

  return (
    <div className="preview-tab">
      <form
        className="preview-controls"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <input
          className="mono"
          value={port}
          onChange={(e) => setPort(e.target.value)}
          placeholder="3000"
          inputMode="numeric"
          aria-label="Port"
        />
        <input
          className="mono"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Path"
        />
        <button type="submit" className="btn primary sm">Go</button>
        {state.status === 'ready' && (
          <button type="button" className="btn ghost icon sm" title="Refresh" onClick={() => void go()}>
            <IconRefresh size={16} />
          </button>
        )}
      </form>

      {state.status === 'error' && <div className="banner err">{state.message}</div>}
      {state.status === 'loading' && <div className="muted" style={{ padding: 16 }}>Loading…</div>}
      {state.status === 'idle' && <div className="empty muted">Enter a local dev-server port and tap Go.</div>}
      {state.status === 'ready' && (
        <>
          <div className="preview-meta muted">
            HTTP {state.statusCode} — rendered via srcdoc; JS/asset-heavy single-page apps may not fully render yet.
          </div>
          <iframe className="preview-frame" sandbox="allow-scripts" srcDoc={state.html} title="preview" />
        </>
      )}
    </div>
  );
}
