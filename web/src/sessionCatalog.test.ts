import { describe, it, expect } from 'vitest';
import { mergeCatalog, formatRelativeTime } from './sessionCatalog';
import { initialState } from './reducer';
import type { CatalogSession } from './protocol';
import type { RelayState, SessionView } from './useRelay';

function makeView(id: string, cwd: string, alive: boolean): SessionView {
  return { meta: { sessionId: id, cwd, alive }, stream: initialState, permissions: [], exit: null, usage: null };
}

function relay(order: string[], sessions: Record<string, SessionView>): Pick<RelayState, 'order' | 'sessions'> {
  return { order, sessions };
}

describe('mergeCatalog', () => {
  const catalog: CatalogSession[] = [
    { id: 's1', cwd: 'C:/repo/a', title: 'Fix the bug in auth', lastActivity: 3000, messageCount: 4 },
    { id: 's2', cwd: 'C:/repo/b', title: 'Add sidebar', lastActivity: 2000, messageCount: 2 },
    { id: 's3', cwd: 'C:/repo/c', title: 'Refactor tests', lastActivity: 1000, messageCount: 9 },
  ];

  it('dedupes a session present in both catalog and live state into a single live row', () => {
    const r = relay(['s2'], { s2: makeView('s2', 'C:/repo/b', true) });
    const rows = mergeCatalog(catalog, r);
    const matches = rows.filter((row) => row.id === 's2');
    expect(matches).toHaveLength(1);
    expect(matches[0].live).toBe(true);
    expect(matches[0].title).toBe('Add sidebar'); // catalog title preserved
  });

  it('sorts live rows ahead of catalog-only rows regardless of lastActivity', () => {
    const r = relay(['s3'], { s3: makeView('s3', 'C:/repo/c', true) });
    const rows = mergeCatalog(catalog, r);
    expect(rows[0].id).toBe('s3'); // live, even though it has the oldest lastActivity
    expect(rows.slice(1).map((row) => row.id)).toEqual(['s1', 's2']);
  });

  it('preserves catalog lastActivity-desc order for non-live rows', () => {
    const r = relay([], {});
    const rows = mergeCatalog(catalog, r);
    expect(rows.map((row) => row.id)).toEqual(['s1', 's2', 's3']);
  });

  it('marks a live-but-exited session as not live (so tapping it resumes rather than just selects)', () => {
    const r = relay(['s1'], { s1: makeView('s1', 'C:/repo/a', false) });
    const rows = mergeCatalog(catalog, r);
    expect(rows.find((row) => row.id === 's1')?.live).toBe(false);
  });

  it('includes a live session with no catalog entry, falling back to cwd basename as title', () => {
    const r = relay(['s9'], { s9: makeView('s9', 'C:/repo/new-project', true) });
    const rows = mergeCatalog(catalog, r);
    const row = rows.find((x) => x.id === 's9');
    expect(row).toBeDefined();
    expect(row?.live).toBe(true);
    expect(row?.title).toBe('new-project');
  });
});

describe('formatRelativeTime', () => {
  const now = 1_000_000_000;

  it('formats sub-minute as "just now"', () => {
    expect(formatRelativeTime(now - 5000, now)).toBe('just now');
  });

  it('formats minutes', () => {
    expect(formatRelativeTime(now - 5 * 60000, now)).toBe('5m ago');
  });

  it('formats hours', () => {
    expect(formatRelativeTime(now - 2 * 3600000, now)).toBe('2h ago');
  });

  it('formats days', () => {
    expect(formatRelativeTime(now - 3 * 86400000, now)).toBe('3d ago');
  });
});
