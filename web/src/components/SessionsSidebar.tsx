import { useEffect, useRef, useState } from 'react';
import { IconPlus, IconRefresh, IconChevron, IconGear, IconTrash, IconMessage } from './Icons';
import { NewSessionPopover } from './NewSessionPopover';
import { mergeCatalog, formatRelativeTime, type SessionRow } from '../sessionCatalog';
import type { CatalogSession } from '../protocol';
import type { RelayState } from '../useRelay';

const LS_COLLAPSED = 'rc.sidebarCollapsed';

type DiscoverResult = { kind: 'sessions.catalog'; reqId: string; sessions: CatalogSession[] } | { kind: 'sessions.error'; reqId: string; message: string };

type Props = {
  relay: RelayState;
  discoverSessions: () => Promise<DiscoverResult>;
  resumeSession: (sessionId: string, cwd: string) => void;
  startSession: (cwd: string | null) => void;
  endSession: (sessionId: string) => void;
  activeId: string | null;
  onSelect: (id: string) => void;
  open: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
};

function SessionRowButton({
  row,
  active,
  onPick,
  onEndSession,
}: {
  row: SessionRow;
  active: boolean;
  onPick: () => void;
  onEndSession: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const folder = row.cwd.split(/[/\\]/).filter(Boolean).pop() || row.cwd || 'session';

  if (confirming) {
    return (
      <div className={`sidebar-row ${active ? 'active' : ''}`}>
        <div className="sidebar-row-confirm">
          <span className="muted">End session?</span>
          <button
            type="button"
            className="btn deny sm"
            onClick={() => {
              onEndSession(row.id);
              setConfirming(false);
            }}
          >
            Yes
          </button>
          <button type="button" className="btn ghost sm" onClick={() => setConfirming(false)}>
            No
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`sidebar-row ${active ? 'active' : ''} ${row.live ? 'live' : ''}`}>
      <span className="sidebar-row-icon">
        <IconMessage size={14} />
      </span>
      <button type="button" className="sidebar-row-main" onClick={onPick}>
        <div className="sidebar-row-title">{row.title}</div>
        <div className="sidebar-row-meta muted">
          {row.live && <span className="sidebar-live-dot" title="Live" />}
          {folder} · {formatRelativeTime(row.lastActivity)}
        </div>
      </button>
      {row.live && (
        <button
          type="button"
          className="btn ghost icon sm sidebar-row-end"
          title="End session"
          onClick={(e) => {
            e.stopPropagation();
            setConfirming(true);
          }}
        >
          <IconTrash size={14} />
        </button>
      )}
    </div>
  );
}

export function SessionsSidebar({
  relay,
  discoverSessions,
  resumeSession,
  startSession,
  endSession,
  activeId,
  onSelect,
  open,
  onClose,
  onOpenSettings,
}: Props) {
  const [catalog, setCatalog] = useState<CatalogSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(LS_COLLAPSED) === '1');
  // Collapse only applies on desktop — the mobile drawer is unaffected even if
  // a desktop session left `collapsed` set in localStorage.
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia('(min-width: 900px)').matches);
  const fetchedRef = useRef(false);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 900px)');
    const handler = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const effectiveCollapsed = collapsed && isDesktop;

  const toggleCollapsed = () => {
    setCollapsed((v) => {
      const next = !v;
      localStorage.setItem(LS_COLLAPSED, next ? '1' : '0');
      return next;
    });
  };

  const refresh = () => {
    setLoading(true);
    setError(null);
    discoverSessions()
      .then((res) => {
        if (res.kind === 'sessions.error') setError(res.message);
        else setCatalog(res.sessions);
      })
      .catch(() => setError('Failed to load sessions'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = mergeCatalog(catalog, relay);
  const liveRows = rows.filter((r) => r.live);
  const recentRows = rows.filter((r) => !r.live);

  const createSession = (cwd: string | null) => {
    startSession(cwd);
    setShowNew(false);
    onClose();
  };

  const pick = (row: SessionRow) => {
    if (row.live) onSelect(row.id);
    else resumeSession(row.id, row.cwd);
    onClose();
  };

  return (
    <>
      {open && <div className="sidebar-scrim" onClick={onClose} />}
      <aside className={`sidebar ${open ? 'open' : ''} ${effectiveCollapsed ? 'collapsed' : ''}`}>
        <div className="sidebar-head">
          <div className="sidebar-head-row">
            <button
              type="button"
              className="btn ghost icon sidebar-collapse-btn"
              onClick={toggleCollapsed}
              title={effectiveCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <IconChevron size={16} className={effectiveCollapsed ? '' : 'sidebar-collapse-icon-open'} />
            </button>
            {!effectiveCollapsed && (
              <button
                type="button"
                className="btn ghost icon"
                onClick={() => {
                  onOpenSettings();
                  onClose();
                }}
                title="Settings"
              >
                <IconGear size={16} />
              </button>
            )}
          </div>
          <button
            type="button"
            className={effectiveCollapsed ? 'btn primary icon sidebar-new-collapsed' : 'btn primary sidebar-new'}
            onClick={() => setShowNew((v) => !v)}
            title="New session"
          >
            <IconPlus />
            {!effectiveCollapsed && ' New session'}
          </button>
          {showNew && (
            <NewSessionPopover onStart={createSession} onCancel={() => setShowNew(false)} />
          )}
        </div>

        {!effectiveCollapsed && (
          <>
            <div className="sidebar-list-head">
              <span>Sessions on this machine</span>
              <button type="button" className="btn ghost icon sidebar-refresh" title="Refresh" onClick={refresh} disabled={loading}>
                <IconRefresh />
              </button>
            </div>

            <div className="sidebar-list">
              {loading && rows.length === 0 && <div className="sidebar-empty muted">Loading…</div>}
              {error && <div className="sidebar-empty err">{error}</div>}
              {!loading && !error && rows.length === 0 && <div className="sidebar-empty muted">No sessions yet.</div>}
              {liveRows.length > 0 && <div className="sidebar-list-head">Live</div>}
              {liveRows.map((row) => (
                <SessionRowButton key={row.id} row={row} active={row.id === activeId} onPick={() => pick(row)} onEndSession={endSession} />
              ))}
              {recentRows.length > 0 && <div className="sidebar-list-head">Recent</div>}
              {recentRows.map((row) => (
                <SessionRowButton key={row.id} row={row} active={row.id === activeId} onPick={() => pick(row)} onEndSession={endSession} />
              ))}
            </div>
          </>
        )}

        {effectiveCollapsed && (
          <div className="sidebar-rail">
            {rows.map((row) => (
              <button
                key={row.id}
                type="button"
                className={`sidebar-rail-item ${row.id === activeId ? 'active' : ''} ${row.live ? 'live' : ''}`}
                title={row.title}
                onClick={() => pick(row)}
              >
                <IconMessage size={14} />
              </button>
            ))}
          </div>
        )}
      </aside>
    </>
  );
}
