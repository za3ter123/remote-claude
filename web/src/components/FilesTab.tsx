import { useCallback, useEffect, useState } from 'react';
import { IconArrowUp, IconDownload, IconFile, IconFolder, IconRefresh } from './Icons';
import { b64ToBytes, bytesToB64, concatBytes } from '../lib/binary';
import type { DaemonPayload, FsEntry } from '../protocol';

type Lister = (path: string | null) => Promise<Extract<DaemonPayload, { kind: 'fs.listing' | 'fs.error' }>>;
type Reader = (
  path: string,
  offset?: number,
  maxBytes?: number,
) => Promise<Extract<DaemonPayload, { kind: 'fs.chunk' | 'fs.error' }>>;

type Props = { listDir: Lister; readFile: Reader };

const TEXT_EXT = new Set(['md', 'txt', 'ts', 'tsx', 'js', 'jsx', 'json', 'html', 'css']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);
const VIDEO_EXT = new Set(['mp4', 'webm']);
const TEXT_CAP_BYTES = 1_000_000;

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i === -1 ? '' : name.slice(i + 1).toLowerCase();
}

function kindOf(name: string): 'image' | 'text' | 'pdf' | 'video' | 'other' {
  const ext = extOf(name);
  if (IMAGE_EXT.has(ext)) return 'image';
  if (TEXT_EXT.has(ext)) return 'text';
  if (ext === 'pdf') return 'pdf';
  if (VIDEO_EXT.has(ext)) return 'video';
  return 'other';
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtDate(ms: number): string {
  return ms ? new Date(ms).toLocaleString() : '';
}

function joinPath(dir: string | null, name: string): string {
  if (!dir) return name;
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

function parentOf(p: string): string | null {
  const sep = p.includes('\\') ? '\\' : '/';
  const trimmed = p.replace(/[\\/]+$/, '');
  const idx = trimmed.lastIndexOf(sep);
  if (idx <= 0) return null;
  return trimmed.slice(0, idx);
}

/** Fetch a whole file across fs.read chunks (decoding each chunk to bytes before
 * concatenating — base64 chunk boundaries are not 3-byte aligned). */
async function readWhole(readFile: Reader, path: string, cap = Infinity): Promise<{ bytes: Uint8Array; mime: string }> {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let total = Infinity;
  let mime = 'application/octet-stream';
  for (;;) {
    const reply = await readFile(path, offset);
    if (reply.kind === 'fs.error') throw new Error(reply.message);
    mime = reply.mime;
    total = reply.total;
    const bytes = b64ToBytes(reply.dataB64);
    chunks.push(bytes);
    offset += bytes.length;
    if (bytes.length === 0 || offset >= total || offset >= cap) break;
  }
  return { bytes: concatBytes(chunks), mime };
}

type DetailState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; url?: string; text?: string };

function FileDetail({ path, readFile, onBack }: { path: string; readFile: Reader; onBack: () => void }) {
  const name = path.split(/[\\/]/).pop() ?? path;
  const kind = kindOf(name);
  const [state, setState] = useState<DetailState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    (async () => {
      try {
        if (kind === 'other') {
          if (!cancelled) setState({ status: 'ready' });
          return;
        }
        if (kind === 'text') {
          const { bytes } = await readWhole(readFile, path, TEXT_CAP_BYTES);
          if (!cancelled) setState({ status: 'ready', text: new TextDecoder().decode(bytes) });
          return;
        }
        const { bytes, mime } = await readWhole(readFile, path);
        if (!cancelled) setState({ status: 'ready', url: `data:${mime};base64,${bytesToB64(bytes)}` });
      } catch (err) {
        if (!cancelled) setState({ status: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, kind, readFile]);

  const download = useCallback(async () => {
    const { bytes, mime } = await readWhole(readFile, path);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }, [readFile, path, name]);

  return (
    <div className="file-detail">
      <button type="button" className="btn ghost sm" onClick={onBack}>
        <IconArrowUp size={14} className="chev-back" /> Back
      </button>
      <div className="file-detail-name mono">{name}</div>
      {state.status === 'loading' && <div className="muted" style={{ padding: 16 }}>Loading…</div>}
      {state.status === 'error' && <div className="banner err">{state.message}</div>}
      {state.status === 'ready' && kind === 'image' && <img src={state.url} alt={name} className="file-image" />}
      {state.status === 'ready' && kind === 'pdf' && <embed src={state.url} type="application/pdf" className="file-pdf" />}
      {state.status === 'ready' && kind === 'video' && <video src={state.url} controls className="file-video" />}
      {state.status === 'ready' && kind === 'text' && <pre className="file-text mono">{state.text}</pre>}
      {state.status === 'ready' && kind === 'other' && (
        <button type="button" className="btn primary" onClick={download}>
          <IconDownload size={14} /> Download
        </button>
      )}
    </div>
  );
}

export function FilesTab({ listDir, readFile }: Props) {
  const [path, setPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);

  const load = useCallback(
    async (p: string | null) => {
      setLoading(true);
      setError(null);
      const reply = await listDir(p);
      setLoading(false);
      if (reply.kind === 'fs.error') {
        setError(reply.message);
        return;
      }
      setPath(reply.path);
      setEntries([...reply.entries].sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1)));
    },
    [listDir],
  );

  useEffect(() => {
    load(null);
  }, [load]);

  if (detail) {
    return <FileDetail path={detail} readFile={readFile} onBack={() => setDetail(null)} />;
  }

  const parent = path ? parentOf(path) : null;

  return (
    <div className="files-tab">
      <div className="files-toolbar">
        <button type="button" className="btn ghost icon sm" title="Up" disabled={!path || parent === null} onClick={() => load(parent)}>
          <IconArrowUp size={16} />
        </button>
        <div className="files-path mono muted">{path ?? '…'}</div>
        <button type="button" className="btn ghost icon sm" title="Refresh" onClick={() => load(path)}>
          <IconRefresh size={16} />
        </button>
      </div>
      {error && <div className="banner err">{error}</div>}
      {loading && <div className="muted" style={{ padding: 16 }}>Loading…</div>}
      {!loading && !error && entries.length === 0 && <div className="empty muted">Empty directory.</div>}
      <div className="files-list">
        {entries.map((e) => (
          <button
            key={e.name}
            type="button"
            className="file-row"
            onClick={() => (e.dir ? load(joinPath(path, e.name)) : setDetail(joinPath(path, e.name)))}
          >
            {e.dir ? <IconFolder className="file-icon folder" /> : <IconFile className="file-icon" />}
            <span className="file-name">{e.name}</span>
            {!e.dir && <span className="file-meta muted">{fmtSize(e.size)}</span>}
            <span className="file-meta muted">{fmtDate(e.mtime)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
