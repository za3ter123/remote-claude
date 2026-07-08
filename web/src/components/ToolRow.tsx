import { useState } from 'react';
import { IconChevron } from './Icons';
import { toolSummary, type Part } from '../reducer';

type Tool = Extract<Part, { kind: 'tool' }>;

function pretty(v: unknown): string {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

export function ToolRow({ tool, defaultOpen }: { tool: Tool; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  const summary = toolSummary(tool.name, tool.input);
  const status = tool.isError ? 'error' : tool.done ? 'done' : 'running';

  return (
    <div className={`tool ${status}`}>
      <button className="tool-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className={`chev ${open ? 'open' : ''}`}>
          <IconChevron />
        </span>
        <span className="tool-name">{tool.name}</span>
        {summary && <span className="tool-summary mono">{summary}</span>}
        <span className={`dot ${status}`} title={status} />
      </button>
      {open && (
        <div className="tool-body">
          <div className="tool-section">
            <div className="tool-label">Input</div>
            <pre className="mono">{pretty(tool.input)}</pre>
          </div>
          {tool.result != null && (
            <div className="tool-section">
              <div className="tool-label">{tool.isError ? 'Error' : 'Output'}</div>
              <pre className={`mono ${tool.isError ? 'err' : ''}`}>{tool.result}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function RawRow({ raw }: { raw: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="tool raw">
      <button className="tool-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className={`chev ${open ? 'open' : ''}`}>
          <IconChevron />
        </span>
        <span className="tool-name">event</span>
        <span className="tool-summary mono">unrecognized stream-json</span>
      </button>
      {open && (
        <div className="tool-body">
          <pre className="mono">{pretty(raw)}</pre>
        </div>
      )}
    </div>
  );
}
