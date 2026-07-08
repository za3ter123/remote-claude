import { useEffect, useMemo, useRef, useState } from 'react';
import { ToolRow, RawRow } from './ToolRow';
import { PermissionCard } from './PermissionCard';
import { StatusBar } from './StatusBar';
import { SlashPalette } from './SlashPalette';
import { ModelSheet } from './ModelSheet';
import { E2EChip } from './E2EChip';
import { NewSessionPopover } from './NewSessionPopover';
import { IconSend, IconPlus, IconStop, IconTrash, IconMessage } from './Icons';
import { filterSlash } from '../relayState';
import type { PermissionMode, EffortLevel } from '../protocol';
import type { RelayState, SessionView } from '../useRelay';

type Actions = {
  startSession: (cwd: string | null) => void;
  sendInput: (sessionId: string, text: string) => void;
  interrupt: (sessionId: string) => void;
  endSession: (sessionId: string) => void;
  respondPermission: (sessionId: string, requestId: string, allow: boolean) => void;
  setMode: (sessionId: string, mode: PermissionMode) => void;
  setModel: (sessionId: string, model: string) => void;
  setEffort: (sessionId: string, level: EffortLevel) => void;
};

// Cap the visible slash palette so a machine with hundreds of commands/skills
// doesn't render an unbounded list — the fuzzy filter narrows it as you type.
const SLASH_PALETTE_LIMIT = 20;

type Props = {
  relay: RelayState;
  actions: Actions;
  activeSessionId: string | null;
};

function StatusPill({ relay }: { relay: RelayState }) {
  const online = relay.status === 'online';
  const label = !online ? (relay.status === 'connecting' ? 'connecting' : 'offline') : relay.daemonOnline ? 'daemon online' : 'no daemon';
  const cls = !online ? 'off' : relay.daemonOnline ? 'ok' : 'warn';
  return (
    <span className={`pill ${cls}`}>
      <span className="pill-dot" />
      {label}
    </span>
  );
}

function Transcript({ session, onRespond }: { session: SessionView; onRespond: (id: string, allow: boolean) => void }) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.stream.parts.length, session.permissions.length]);

  const empty = session.stream.parts.length === 0 && session.permissions.length === 0;

  return (
    <div className="transcript">
      {empty && (
        <div className="empty">
          <span className="empty-mark">
            <IconMessage size={20} />
          </span>
          <div className="empty-title">Ready when you are</div>
          <div className="empty-hint">Send a message to start this session, or pull a slash command up with &ldquo;/&rdquo;.</div>
        </div>
      )}
      {session.stream.parts.map((p) => {
        if (p.kind === 'text') return p.text ? <div key={p.id} className="msg assistant">{p.text}</div> : null;
        if (p.kind === 'tool') return <ToolRow key={p.id} tool={p} />;
        if (p.kind === 'raw') return <RawRow key={p.id} raw={p.raw} />;
        return (
          <div key={p.id} className={`result ${p.isError ? 'err' : ''}`}>
            <span className="result-label">{p.isError ? 'Error' : 'Result'}</span>
            {p.durationMs != null && <span className="muted"> {(p.durationMs / 1000).toFixed(1)}s</span>}
            {p.cost != null && <span className="muted"> · ${p.cost.toFixed(4)}</span>}
          </div>
        );
      })}
      {session.permissions.map((r) => (
        <PermissionCard key={r.requestId} req={r} onRespond={(id, allow) => onRespond(id, allow)} />
      ))}
      {session.exit != null && <div className="exit-notice">Session exited (code {session.exit})</div>}
      <div ref={endRef} />
    </div>
  );
}

export function Chat({ relay, actions, activeSessionId }: Props) {
  const [draft, setDraft] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setConfirmEnd(false);
  }, [activeSessionId]);

  const session = activeSessionId ? relay.sessions[activeSessionId] : undefined;
  const alive = session?.meta.alive ?? false;
  const canSend = relay.status === 'online' && !!session && alive && draft.trim().length > 0;

  // Slash palette: the full set of what's reachable remotely — every slash
  // command plus every skill (skills are invoked the same way, via `/name`),
  // deduped and sorted. Opens when the draft is a single leading-slash token.
  const fullSlashList = useMemo(() => {
    const cmds = session?.meta.slashCommands ?? [];
    const skills = session?.meta.skills ?? [];
    return [...new Set([...cmds, ...skills])].sort();
  }, [session?.meta.slashCommands, session?.meta.skills]);
  const slashTyping = draft.startsWith('/') && !draft.includes(' ') && !draft.includes('\n');
  const slashFiltered = slashTyping ? filterSlash(fullSlashList, draft) : [];
  const slashItems = slashFiltered.slice(0, SLASH_PALETTE_LIMIT);
  const slashMoreCount = Math.max(0, slashFiltered.length - SLASH_PALETTE_LIMIT);
  const slashOpen = slashItems.length > 0 && !slashDismissed;
  const slashActiveIdx = Math.min(slashIdx, slashItems.length - 1);

  const pickSlash = (cmd: string) => {
    setDraft('/' + cmd + ' ');
    setSlashIdx(0);
    setSlashDismissed(false);
    taRef.current?.focus();
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !draft.trim()) return;
    actions.sendInput(session.meta.sessionId, draft.trim());
    setDraft('');
  };

  const createSession = (cwd: string | null) => {
    actions.startSession(cwd);
    setShowNew(false);
  };

  const sessionList = useMemo(() => relay.order.map((id) => relay.sessions[id]).filter(Boolean), [relay.order, relay.sessions]);
  const aliveCount = useMemo(() => sessionList.filter((s) => s.meta.alive).length, [sessionList]);
  const sessionLabel = session ? (session.meta.cwd || 'session').split(/[/\\]/).pop() + (alive ? '' : ' (ended)') : 'No session';

  return (
    <div className="chat">
      <header className="topbar">
        <div className="topbar-left">
          <span className="topbar-title" title={session?.meta.cwd}>{sessionLabel}</span>
          <button type="button" className="btn ghost icon" title="New session" onClick={() => setShowNew((v) => !v)}>
            <IconPlus />
          </button>
          {showNew && <NewSessionPopover onStart={createSession} onCancel={() => setShowNew(false)} />}
        </div>
        <div className="topbar-right">
          {session && alive && (
            confirmEnd ? (
              <span className="topbar-end-confirm">
                <span className="muted">End?</span>
                <button
                  type="button"
                  className="btn deny sm"
                  onClick={() => {
                    actions.endSession(session.meta.sessionId);
                    setConfirmEnd(false);
                  }}
                >
                  Yes
                </button>
                <button type="button" className="btn ghost sm" onClick={() => setConfirmEnd(false)}>
                  No
                </button>
              </span>
            ) : (
              <button type="button" className="btn ghost icon" title="End session" onClick={() => setConfirmEnd(true)}>
                <IconTrash size={16} />
              </button>
            )
          )}
          <StatusPill relay={relay} />
        </div>
      </header>

      {relay.error && <div className="banner err">{relay.error}</div>}
      {!relay.daemonOnline && relay.status === 'online' && (
        <div className="banner warn">Waiting for the daemon to join this room…</div>
      )}
      <E2EChip e2e={relay.e2e} daemonOnline={relay.daemonOnline} />

      {session ? (
        <Transcript session={session} onRespond={(id, allow) => actions.respondPermission(session.meta.sessionId, id, allow)} />
      ) : (
        <div className="transcript">
          <div className="empty">
            <span className="empty-mark">
              <IconMessage size={20} />
            </span>
            <div className="empty-title">No session yet</div>
            <div className="empty-hint">Tap the + above to start one, or pick a recent session from the sidebar.</div>
          </div>
        </div>
      )}

      <StatusBar session={session} rateLimits={relay.rateLimits} aliveCount={aliveCount} onModelTap={() => setSheetOpen(true)} />

      <div className="composer-wrap">
        {slashOpen && <SlashPalette items={slashItems} activeIdx={slashActiveIdx} onPick={pickSlash} moreCount={slashMoreCount} />}
        <form className="composer" onSubmit={submit}>
          {session && alive && (
            <button type="button" className="btn ghost icon" title="Interrupt" onClick={() => actions.interrupt(session.meta.sessionId)}>
              <IconStop />
            </button>
          )}
          <textarea
            ref={taRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setSlashIdx(0);
              setSlashDismissed(false);
            }}
            onKeyDown={(e) => {
              if (slashOpen) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIdx((i) => (i + 1) % slashItems.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIdx((i) => (i - 1 + slashItems.length) % slashItems.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  pickSlash(slashItems[slashActiveIdx]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashDismissed(true);
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit(e);
              }
            }}
            placeholder={alive ? 'Message Claude…' : 'Start or select a live session'}
            rows={1}
            disabled={!session || !alive}
          />
          <button type="submit" className="btn primary icon" disabled={!canSend}>
            <IconSend />
          </button>
        </form>
      </div>

      {sheetOpen && session && (
        <ModelSheet
          session={session}
          onSetMode={actions.setMode}
          onSetModel={actions.setModel}
          onSetEffort={actions.setEffort}
          onClose={() => setSheetOpen(false)}
        />
      )}
    </div>
  );
}
