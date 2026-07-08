import { useEffect, useState } from 'react';
import type { RateLimit, RateLimits } from '../protocol';
import type { SessionView } from '../useRelay';

type Props = {
  session: SessionView | undefined;
  rateLimits: RateLimits | null;
  /** Count of live sessions ("shells") across the daemon — mirrors the terminal statusline. */
  aliveCount: number;
  onModelTap: () => void;
};

// Friendly labels for the permission mode, mirroring the terminal's "auto mode on".
const MODE_LABEL: Record<string, string> = {
  default: 'default',
  acceptEdits: 'auto-edit',
  bypassPermissions: 'auto',
  plan: 'plan',
};

// Local clock that re-renders once a minute so the reset countdown ticks down.
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function ctxClass(pct: number): string {
  return pct >= 90 ? 'err' : pct >= 70 ? 'warn' : 'ok';
}
function rateClass(leftPct: number): string {
  return leftPct <= 10 ? 'err' : leftPct <= 30 ? 'warn' : 'ok';
}
function shortModel(model: string): string {
  return model.replace(/^claude-/, '');
}
function fmtCountdown(secsLeft: number): string {
  if (secsLeft <= 0) return '0m';
  const d = Math.floor(secsLeft / 86400);
  const h = Math.floor((secsLeft % 86400) / 3600);
  const m = Math.floor((secsLeft % 3600) / 60);
  return d > 0 ? `${d}d${h}h` : `${h}h${m}m`;
}

function RateSeg({ label, rl, now }: { label: string; rl: RateLimit; now: number }) {
  const left = Math.max(0, 100 - rl.usedPct);
  const secsLeft = rl.resetsAt - Math.floor(now / 1000);
  return (
    <span className={`seg ${rateClass(left)}`} title={`${label} limit`}>
      <span className="seg-k">{label}</span>
      {left}% <span className="seg-sub">{fmtCountdown(secsLeft)}</span>
    </span>
  );
}

export function StatusBar({ session, rateLimits, aliveCount, onModelTap }: Props) {
  const now = useNow(60000);
  const meta = session?.meta;
  const usage = session?.usage;
  const folder = meta?.cwd ? meta.cwd.split(/[/\\]/).filter(Boolean).pop() : undefined;
  const model = meta?.model;
  const mode = meta?.permissionMode;
  const five = rateLimits?.fiveHour;
  const seven = rateLimits?.sevenDay;

  if (!folder && !model && !usage && !five && !seven && aliveCount === 0) return null;

  return (
    <div className="statusbar">
      {folder && (
        <span className="seg" title={meta?.cwd}>
          <span className="seg-k">dir</span>
          {folder}
        </span>
      )}
      {model && (
        <button type="button" className="seg seg-btn" onClick={onModelTap} title="Change mode / model">
          <span className="seg-k">model</span>
          {shortModel(model)}
          {meta?.effort ? ` · ${meta.effort}` : ''}
        </button>
      )}
      {mode && (
        <button type="button" className="seg seg-btn" onClick={onModelTap} title="Permission mode — tap to change">
          <span className="seg-k">mode</span>
          {MODE_LABEL[mode] ?? mode}
        </button>
      )}
      {aliveCount > 0 && (
        <span className="seg" title="Live sessions running on your PC">
          <span className="seg-k">shells</span>
          {aliveCount}
        </span>
      )}
      {usage && (
        <span className={`seg ${ctxClass(usage.ctxPct)}`} title="Context used">
          <span className="seg-k">ctx</span>
          {usage.ctxPct}%
        </span>
      )}
      {five && <RateSeg label="5h" rl={five} now={now} />}
      {seven && <RateSeg label="7d" rl={seven} now={now} />}
    </div>
  );
}
