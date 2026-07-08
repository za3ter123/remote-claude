import { useCallback, useState } from 'react';
import { IconCamera, IconDownload } from './Icons';
import type { DaemonPayload } from '../protocol';

type CaptureScreen = (display: number) => Promise<Extract<DaemonPayload, { kind: 'screen.image' | 'screen.error' }>>;

type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; url: string; width: number; height: number };

const DISPLAYS = [0, 1, 2];

export function ScreenTab({ captureScreen }: { captureScreen: CaptureScreen }) {
  const [display, setDisplay] = useState(0);
  const [state, setState] = useState<State>({ status: 'idle' });

  const capture = useCallback(
    async (d: number) => {
      setState({ status: 'loading' });
      const reply = await captureScreen(d);
      if (reply.kind === 'screen.error') {
        setState({ status: 'error', message: reply.message });
        return;
      }
      setState({ status: 'ready', url: `data:${reply.mime};base64,${reply.dataB64}`, width: reply.width, height: reply.height });
    },
    [captureScreen],
  );

  const download = useCallback(() => {
    if (state.status !== 'ready') return;
    const a = document.createElement('a');
    a.href = state.url;
    a.download = `screen-${display}.png`;
    a.click();
  }, [state, display]);

  return (
    <div className="screen-tab">
      <div className="screen-controls">
        <div className="display-select">
          {DISPLAYS.map((d) => (
            <button
              key={d}
              type="button"
              className={`btn sm ${display === d ? 'primary' : 'ghost'}`}
              onClick={() => setDisplay(d)}
            >
              {d}
            </button>
          ))}
        </div>
        <button type="button" className="btn primary sm" onClick={() => void capture(display)}>
          <IconCamera size={15} /> {state.status === 'ready' ? 'Recapture' : 'Capture screen'}
        </button>
      </div>

      {state.status === 'error' && (
        <div className="banner err">
          {state.message}{' '}
          <button type="button" className="btn ghost sm" onClick={() => setDisplay((d) => (d + 1) % DISPLAYS.length)}>
            Try display {(display + 1) % DISPLAYS.length}
          </button>
        </div>
      )}
      {state.status === 'loading' && <div className="muted" style={{ padding: 16 }}>Capturing…</div>}
      {state.status === 'idle' && <div className="empty muted">Capture the daemon's desktop.</div>}
      {state.status === 'ready' && (
        <>
          <img src={state.url} alt="Screen capture" className="screen-image" />
          <div className="screen-meta muted">
            {state.width} × {state.height}
            <button type="button" className="btn ghost sm" onClick={download}>
              <IconDownload size={14} /> Download
            </button>
          </div>
        </>
      )}
    </div>
  );
}
