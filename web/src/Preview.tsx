// Dev-only visual fixture screen — gated behind ?preview=1. Not part of the real
// relay flow; renders the chat pieces with hard-coded data so the Claude-style
// restyle can be reviewed/screenshotted without a running daemon.
import { useState } from 'react';
import { ToolRow } from './components/ToolRow';
import { PermissionCard } from './components/PermissionCard';
import { StatusBar } from './components/StatusBar';
import { SlashPalette } from './components/SlashPalette';
import { ModelSheet } from './components/ModelSheet';
import { SessionsSidebar } from './components/SessionsSidebar';
import { SettingsSheet } from './components/SettingsSheet';
import { NewSessionPopover } from './components/NewSessionPopover';
import { Connect } from './components/Connect';
import { TabBar } from './components/TabBar';
import { IconSend, IconPlus, IconMenu, IconTrash, IconMessage, IconCheck } from './components/Icons';
import { TerminalPanel } from './panels/TerminalPanel';
import { useTheme } from './theme/useTheme';
import type { TermEvent } from './panels/types';
import type { Part } from './reducer';
import type { CatalogSession } from './protocol';
import type { SessionView, PermissionReq, RelayState } from './useRelay';

// Fake terminal wiring for the fixture — no daemon involved. Opens instantly
// and plays back a few canned lines so the panel has something to screenshot.
const FAKE_TERM_LINES = [
  '$ bun run build',
  'vite v5.4.11 building for production...',
  '✓ 214 modules transformed.',
  'dist/index.html                   0.46 kB',
  'dist/assets/index-a1b2c3.js      182.30 kB │ gzip: 58.12 kB',
  '✓ built in 1.42s',
  '$ _',
];
function useFakeTerminal() {
  const openTerminal = () => Promise.resolve({ termId: 'fixture-term' });
  const sendTerminal = () => {};
  const closeTerminal = () => {};
  const onTermData = (_termId: string, cb: (event: TermEvent) => void) => {
    let i = 0;
    const id = setInterval(() => {
      if (i >= FAKE_TERM_LINES.length) {
        clearInterval(id);
        return;
      }
      cb({ kind: 'data', data: FAKE_TERM_LINES[i] + '\n' });
      i += 1;
    }, 120);
    return () => clearInterval(id);
  };
  return { openTerminal, sendTerminal, closeTerminal, onTermData };
}

function ThemePickerFixture() {
  const { themeId, setTheme, themes } = useTheme();
  return (
    <div className="theme-grid" style={{ padding: '0 16px 16px' }}>
      {themes.map((t) => (
        <button
          key={t.id}
          type="button"
          className={`theme-swatch ${themeId === t.id ? 'active' : ''}`}
          onClick={() => setTheme(t.id)}
          title={t.name}
          style={{ background: t.vars['--bg-2'], borderColor: t.vars['--border-hi'] }}
        >
          <span className="theme-swatch-dots">
            <span className="theme-swatch-dot" style={{ background: t.vars['--accent'] }} />
            <span className="theme-swatch-dot" style={{ background: t.vars['--text'] }} />
          </span>
          <span className="theme-swatch-name" style={{ color: t.vars['--text'] }}>{t.name}</span>
          {themeId === t.id && (
            <span className="theme-swatch-check">
              <IconCheck size={14} />
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

const toolPart: Extract<Part, { kind: 'tool' }> = {
  id: 't1',
  kind: 'tool',
  toolId: 't1',
  name: 'Read',
  input: { file_path: 'src/components/Chat.tsx' },
  inputBuf: '',
  result: "1\timport { useEffect } from 'react';\n2\t...",
  isError: false,
  done: true,
};

const runningToolPart: Extract<Part, { kind: 'tool' }> = {
  id: 't2',
  kind: 'tool',
  toolId: 't2',
  name: 'Bash',
  input: { command: 'bun run build' },
  inputBuf: '',
  isError: false,
  done: false,
};

const permission: PermissionReq = {
  requestId: 'p1',
  toolName: 'Edit',
  input: { file_path: 'src/App.tsx', old_string: 'const x = 1', new_string: 'const x = 2' },
};

const session: SessionView = {
  meta: {
    sessionId: 's1',
    cwd: '/Users/win/projects/remote-claude',
    alive: true,
    model: 'claude-sonnet-4-5',
    effort: 'high',
    permissionMode: 'default',
    slashCommands: ['compact', 'clear', 'help', 'review', 'cost'],
    skills: ['brainstorming', 'code-review', 'deep-research'],
    tools: ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob'],
    agents: ['general-purpose', 'code-reviewer', 'planner'],
  },
  stream: { parts: [], curMsg: null, seq: 0 },
  permissions: [],
  exit: null,
  usage: { ctxPct: 42, totalTokens: 42000, contextWindow: 200000 },
};

const rateLimits = {
  fiveHour: { usedPct: 61, resetsAt: Math.floor(Date.now() / 1000) + 3600 * 3 },
  sevenDay: { usedPct: 22, resetsAt: Math.floor(Date.now() / 1000) + 86400 * 4 },
};

// Fixture data for the SessionsSidebar — one live session (matches `session`
// above) plus catalog-only sessions discovered on disk but not currently running.
const fakeCatalog: CatalogSession[] = [
  { id: 's1', cwd: '/Users/win/projects/remote-claude', title: 'Can you restyle the composer to match Claude’s rounded pill look?', lastActivity: Date.now() - 2 * 60000, messageCount: 6 },
  { id: 's2', cwd: '/Users/win/projects/lookout', title: 'Add a left sessions sidebar so I can switch between running Claude sessions', lastActivity: Date.now() - 2 * 3600000, messageCount: 14 },
  { id: 's3', cwd: '/Users/win/projects/agent-ide/brain', title: 'Why does the skill registry cache stale entries after a hot reload', lastActivity: Date.now() - 3 * 86400000, messageCount: 3 },
];

// Fixture-only values for the SettingsSheet preview — never a real credential.
const fakeRelayUrl = 'ws://localhost:8787/ws';
const fakePairCode = 'FIXTURE';

const fakeRelayState: RelayState = {
  status: 'online',
  daemonOnline: true,
  paired: true,
  error: null,
  sessions: { s1: session },
  order: ['s1'],
  rateLimits,
  e2e: { paired: true, sas: '482913', error: null },
};

export function Preview() {
  const [draft, setDraft] = useState('/rev');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const slashItems = ['review', 'revert'];

  return (
    <>
    <div className="shell" style={{ height: '100vh' }}>
      <SessionsSidebar
        relay={fakeRelayState}
        discoverSessions={() => Promise.resolve({ kind: 'sessions.catalog', reqId: 'preview', sessions: fakeCatalog })}
        resumeSession={() => {}}
        startSession={() => {}}
        endSession={() => {}}
        activeId="s1"
        onSelect={() => {}}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <div className="app">
      <div className="mobile-topbar">
        <button type="button" className="btn ghost icon" onClick={() => setSidebarOpen(true)} title="Sessions">
          <IconMenu />
        </button>
        <span className="mobile-topbar-title">remote-claude</span>
      </div>
      <TabBar active="chat" onChange={() => {}} />
      <div className="chat">
        <header className="topbar">
          <div className="topbar-left">
            <span className="topbar-title">remote-claude</span>
            <button className="btn ghost icon" title="New session" onClick={() => setNewSessionOpen((v) => !v)}>
              <IconPlus />
            </button>
            {newSessionOpen && (
              <NewSessionPopover onStart={() => setNewSessionOpen(false)} onCancel={() => setNewSessionOpen(false)} />
            )}
          </div>
          <div className="topbar-right">
            <button className="btn ghost icon" title="End session">
              <IconTrash size={16} />
            </button>
            <span className="pill ok">
              <span className="pill-dot" />
              daemon online
            </span>
          </div>
        </header>

        <div className="transcript">
          <div className="msg user">Can you restyle the composer to match Claude's rounded pill look?</div>
          <div className="msg assistant">
            Done. The composer is now a rounded field with a coral send button, matching the reference
            screenshots. Let me know if you want the corner radius adjusted further.
          </div>
          <ToolRow tool={toolPart} defaultOpen />
          <ToolRow tool={runningToolPart} />
          <PermissionCard req={permission} onRespond={() => {}} />
        </div>

        <StatusBar session={session} rateLimits={rateLimits} aliveCount={2} onModelTap={() => setControlsOpen(true)} />

        <div className="composer-wrap">
          <SlashPalette items={slashItems} activeIdx={0} onPick={() => {}} />
          <form className="composer" onSubmit={(e) => e.preventDefault()}>
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={1} />
            <button type="submit" className="btn primary icon">
              <IconSend />
            </button>
          </form>
        </div>
      </div>
      </div>
      {controlsOpen && (
        <ModelSheet
          session={session}
          onSetMode={() => {}}
          onSetModel={() => {}}
          onSetEffort={() => {}}
          onClose={() => setControlsOpen(false)}
        />
      )}
      {settingsOpen && (
        <SettingsSheet
          initialUrl={fakeRelayUrl}
          initialPairCode={fakePairCode}
          onSaveReconnect={() => setSettingsOpen(false)}
          onDisconnect={() => setSettingsOpen(false)}
          onClose={() => setSettingsOpen(false)}
        />
      )}

    </div>

    {/* ---- extra fixture panels: surfaces not reachable from the main app shell above ---- */}
    <div>
      <div style={{ borderTop: '1px solid var(--border)' }}>
        <div style={{ padding: '16px 16px 0', fontFamily: 'var(--serif)', fontSize: 13, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.06em' }}>
          Connect screen
        </div>
        <div style={{ height: 480 }}>
          <Connect initialUrl="ws://localhost:8787/ws" initialPair="" onConnect={() => {}} />
        </div>
      </div>

      <div style={{ borderTop: '1px solid var(--border)' }}>
        <div style={{ padding: '16px 16px 0', fontFamily: 'var(--serif)', fontSize: 13, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.06em' }}>
          Empty chat state
        </div>
        <div className="transcript" style={{ height: 260 }}>
          <div className="empty">
            <span className="empty-mark">
              <IconMessage size={20} />
            </span>
            <div className="empty-title">Ready when you are</div>
            <div className="empty-hint">Send a message to start this session, or pull a slash command up with &ldquo;/&rdquo;.</div>
          </div>
        </div>
      </div>

      <div style={{ borderTop: '1px solid var(--border)', display: 'flex' }}>
        <div style={{ padding: 16, fontFamily: 'var(--serif)', fontSize: 13, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.06em' }}>
          Collapsed sidebar rail
        </div>
        <aside className="sidebar collapsed" style={{ position: 'static', height: 220 }}>
          <div className="sidebar-head" style={{ alignItems: 'center' }}>
            <div className="sidebar-head-row">
              <button type="button" className="btn ghost icon sidebar-collapse-btn"><IconMenu size={16} /></button>
            </div>
            <button type="button" className="btn primary icon sidebar-new-collapsed"><IconPlus /></button>
          </div>
          <div className="sidebar-rail">
            <button type="button" className="sidebar-rail-item active live" title="Active session"><IconMessage size={14} /></button>
            <button type="button" className="sidebar-rail-item" title="Older session"><IconMessage size={14} /></button>
            <button type="button" className="sidebar-rail-item" title="Older session"><IconMessage size={14} /></button>
          </div>
        </aside>
      </div>

      <div style={{ borderTop: '1px solid var(--border)' }}>
        <div style={{ padding: '16px 16px 0', fontFamily: 'var(--serif)', fontSize: 13, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.06em' }}>
          Theme picker
        </div>
        <ThemePickerFixture />
      </div>

      <div style={{ borderTop: '1px solid var(--border)' }}>
        <div style={{ padding: '16px 16px 0', fontFamily: 'var(--serif)', fontSize: 13, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.06em' }}>
          Terminal panel
        </div>
        <div style={{ height: 320, display: 'flex' }}>
          <TerminalPanelFixture />
        </div>
      </div>
    </div>
    </>
  );
}

function TerminalPanelFixture() {
  const fake = useFakeTerminal();
  return (
    <TerminalPanel
      openTerminal={fake.openTerminal}
      sendTerminal={fake.sendTerminal}
      closeTerminal={fake.closeTerminal}
      onTermData={fake.onTermData}
    />
  );
}
