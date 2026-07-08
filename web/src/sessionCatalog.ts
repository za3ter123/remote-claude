// Pure merge/format helpers for the sessions sidebar (M3.5). Kept separate from
// relayState.ts because the discovered catalog is component-local fetched state,
// not part of the relay reducer — see PROTOCOL.md "M3.5 additions".
import type { CatalogSession } from './protocol';
import type { RelayState } from './useRelay';

export type SessionRow = {
  id: string;
  cwd: string;
  title: string;
  lastActivity: number;
  live: boolean;
};

function basename(cwd: string): string {
  return cwd.split(/[/\\]/).filter(Boolean).pop() || cwd;
}

// The daemon falls back to the literal string '(large session)' for transcripts
// too big to title cheaply — render something more graceful instead.
function titleFor(rawTitle: string | undefined, cwd: string): string {
  if (rawTitle && rawTitle !== '(large session)') return rawTitle;
  const folder = basename(cwd);
  if (rawTitle === '(large session)') return folder ? `${folder} session` : 'Large session';
  return folder || 'New session';
}

/**
 * Merge the daemon's discovered-session catalog with the sessions currently
 * tracked live in relay state. Live sessions are deduped against the catalog
 * by id, marked `live`, and sorted to the top (most-recently-started first).
 * Catalog-only rows keep the server's lastActivity-desc order.
 */
export function mergeCatalog(catalog: CatalogSession[], relay: Pick<RelayState, 'order' | 'sessions'>): SessionRow[] {
  const liveIds = new Set(relay.order);
  const catalogById = new Map(catalog.map((c) => [c.id, c]));

  const liveRows: SessionRow[] = [...relay.order].reverse().map((id) => {
    const view = relay.sessions[id];
    const cat = catalogById.get(id);
    const cwd = cat?.cwd || view?.meta.cwd || '';
    return {
      id,
      cwd,
      title: titleFor(cat?.title, cwd),
      lastActivity: cat?.lastActivity ?? Date.now(),
      live: view?.meta.alive ?? true,
    };
  });

  const catalogRows: SessionRow[] = catalog
    .filter((c) => !liveIds.has(c.id))
    .map((c) => ({ id: c.id, cwd: c.cwd, title: titleFor(c.title, c.cwd), lastActivity: c.lastActivity, live: false }));

  return [...liveRows, ...catalogRows];
}

/** "2h ago" / "3d ago" style relative time for sidebar rows. */
export function formatRelativeTime(ts: number, now: number = Date.now()): string {
  const diffMs = now - ts;
  if (diffMs < 60000) return 'just now';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(months / 12);
  return `${years}y ago`;
}
