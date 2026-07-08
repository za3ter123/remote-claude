import { describe, it, expect } from 'vitest';
import { reduceRelay, emptyState, filterSlash, type RelayState } from './relayState';
import type { ServerFrame } from './protocol';

function feed(frames: ServerFrame[]): RelayState {
  return frames.reduce<RelayState>((s, f) => reduceRelay(s, f), emptyState);
}
const msg = (payload: unknown): ServerFrame => ({ type: 'msg', payload } as ServerFrame);

describe('reduceRelay — M1.5 frame kinds', () => {
  it('stores session.meta fields (model, mode, slashCommands, cwd) on the session', () => {
    const s = feed([
      msg({
        kind: 'session.meta',
        sessionId: 's1',
        model: 'claude-opus-4-8',
        effort: 'high',
        permissionMode: 'plan',
        slashCommands: ['compact', 'model'],
        cwd: 'C:/repo/app',
        claudeSessionId: 'uuid-1',
      }),
    ]);
    const meta = s.sessions.s1.meta;
    expect(meta.model).toBe('claude-opus-4-8');
    expect(meta.effort).toBe('high');
    expect(meta.permissionMode).toBe('plan');
    expect(meta.slashCommands).toEqual(['compact', 'model']);
    expect(meta.cwd).toBe('C:/repo/app');
    expect(meta.claudeSessionId).toBe('uuid-1');
  });

  it('merges a later session.meta without clobbering fields it omits', () => {
    const s = feed([
      msg({ kind: 'session.meta', sessionId: 's1', model: 'claude-opus-4-8', slashCommands: ['a'] }),
      msg({ kind: 'session.meta', sessionId: 's1', permissionMode: 'acceptEdits' }),
    ]);
    const meta = s.sessions.s1.meta;
    expect(meta.model).toBe('claude-opus-4-8'); // preserved
    expect(meta.slashCommands).toEqual(['a']); // preserved
    expect(meta.permissionMode).toBe('acceptEdits'); // updated
  });

  it('stores session.usage snapshot on the session', () => {
    const s = feed([msg({ kind: 'session.usage', sessionId: 's1', ctxPct: 42, totalTokens: 84000, contextWindow: 200000 })]);
    expect(s.sessions.s1.usage).toEqual({ ctxPct: 42, totalTokens: 84000, contextWindow: 200000 });
  });

  it('stores status rateLimits at the top level and accepts null', () => {
    const s1 = feed([
      msg({
        kind: 'status',
        rateLimits: { fiveHour: { usedPct: 10, resetsAt: 1751800000 }, sevenDay: { usedPct: 11, resetsAt: 1752300000 } },
      }),
    ]);
    expect(s1.rateLimits?.fiveHour).toEqual({ usedPct: 10, resetsAt: 1751800000 });
    expect(s1.rateLimits?.sevenDay?.usedPct).toBe(11);

    const s2 = reduceRelay(s1, msg({ kind: 'status', rateLimits: null }));
    expect(s2.rateLimits).toBeNull();
  });

  it('ignores unknown payload kinds without crashing or mutating state', () => {
    const before = feed([msg({ kind: 'session.usage', sessionId: 's1', ctxPct: 5, totalTokens: 1, contextWindow: 200000 })]);
    const after = reduceRelay(before, msg({ kind: 'totally.new.kind', whatever: true }));
    expect(after).toBe(before); // unchanged reference — no-op
  });
});

describe('filterSlash', () => {
  const cmds = ['compact', 'model', 'clear', 'config', 'cost'];

  it('returns all commands unchanged for a bare slash / empty query', () => {
    expect(filterSlash(cmds, '/')).toEqual(cmds);
    expect(filterSlash(cmds, '')).toEqual(cmds);
  });

  it('fuzzy-filters by subsequence and drops non-matches', () => {
    const r = filterSlash(cmds, '/mo');
    expect(r).toContain('model');
    expect(r).not.toContain('clear');
  });

  it('ranks a prefix match ahead of a mid-string match', () => {
    // "co": "cost" is a prefix (first char at 0); "taco" matches but starts at index 1.
    const r = filterSlash(['taco', 'cost'], '/co');
    expect(r[0]).toBe('cost');
    expect(r).toEqual(['cost', 'taco']);
  });

  it('breaks ties among equal-scoring prefixes by length', () => {
    // all start "co", identical span score → shorter command wins the tiebreak
    expect(filterSlash(['compact', 'config', 'cost'], '/co')).toEqual(['cost', 'config', 'compact']);
  });

  it('strips the leading slash before matching', () => {
    expect(filterSlash(cmds, '/clear')).toEqual(['clear']);
  });
});
