import { useCallback, useEffect, useMemo, useState } from 'react';
import { Connect } from './components/Connect';
import { SessionsSidebar } from './components/SessionsSidebar';
import { SettingsSheet } from './components/SettingsSheet';
import { TabBar, type TabId } from './components/TabBar';
import { IconMenu } from './components/Icons';
import { getPanels } from './panels/registry';
import type { PanelContext } from './panels/types';
import { useRelay, type Config } from './useRelay';

const DEFAULT_URL = 'ws://localhost:8787/ws';
const LS_URL = 'rc.relayUrl';
const LS_PAIR = 'rc.pairCode';
const LS_ACTIVE = 'rc.connected';

function loadConfig(): Config | null {
  if (localStorage.getItem(LS_ACTIVE) !== '1') return null;
  const url = localStorage.getItem(LS_URL);
  const pairCode = localStorage.getItem(LS_PAIR);
  if (!url || !pairCode) return null;
  return { url, pairCode, name: 'web' };
}

export function App() {
  const [config, setConfig] = useState<Config | null>(loadConfig);
  const [tab, setTab] = useState<TabId>('chat');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [pendingResumeId, setPendingResumeId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const relay = useRelay(config);
  const {
    state,
    startSession,
    sendInput,
    interrupt,
    endSession,
    respondPermission,
    setMode,
    setModel,
    setEffort,
    listDir,
    readFile,
    fetchHttp,
    captureScreen,
    discoverSessions,
    resumeSession,
  } = relay;

  // Auto-select the newest session when none picked or the active one vanished.
  useEffect(() => {
    if ((!activeSessionId || !state.sessions[activeSessionId]) && state.order.length > 0) {
      setActiveSessionId(state.order[state.order.length - 1]);
    }
  }, [state.order, state.sessions, activeSessionId]);

  // A resumed (previously-not-live) session goes live under the same id — once
  // it shows up in relay state, select it (see PROTOCOL.md "M3.5 additions").
  useEffect(() => {
    if (pendingResumeId && state.sessions[pendingResumeId]) {
      setActiveSessionId(pendingResumeId);
      setPendingResumeId(null);
    }
  }, [pendingResumeId, state.sessions]);

  const handleResume = useCallback(
    (sessionId: string, cwd: string) => {
      setPendingResumeId(sessionId);
      resumeSession(sessionId, cwd);
    },
    [resumeSession],
  );

  const onConnect = useCallback((url: string, pairCode: string) => {
    localStorage.setItem(LS_URL, url);
    localStorage.setItem(LS_PAIR, pairCode);
    localStorage.setItem(LS_ACTIVE, '1');
    setConfig({ url, pairCode, name: 'web' });
  }, []);

  const disconnect = useCallback(() => {
    localStorage.removeItem(LS_ACTIVE);
    setConfig(null);
  }, []);

  const panelContext: PanelContext = useMemo(
    () => ({
      state,
      activeSessionId,
      startSession,
      sendInput,
      interrupt,
      endSession,
      respondPermission,
      setMode,
      setModel,
      setEffort,
      listDir,
      readFile,
      fetchHttp,
      captureScreen,
      discoverSessions,
      resumeSession,
      openTerminal: relay.openTerminal,
      sendTerminal: relay.sendTerminal,
      closeTerminal: relay.closeTerminal,
      onTermData: relay.onTermData,
    }),
    [
      state,
      activeSessionId,
      startSession,
      sendInput,
      interrupt,
      endSession,
      respondPermission,
      setMode,
      setModel,
      setEffort,
      listDir,
      readFile,
      fetchHttp,
      captureScreen,
      discoverSessions,
      resumeSession,
      relay.openTerminal,
      relay.sendTerminal,
      relay.closeTerminal,
      relay.onTermData,
    ],
  );

  const activePanel = useMemo(() => getPanels().find((p) => p.id === tab), [tab]);

  if (!config) {
    return (
      <Connect
        initialUrl={localStorage.getItem(LS_URL) || DEFAULT_URL}
        initialPair={localStorage.getItem(LS_PAIR) || ''}
        onConnect={onConnect}
      />
    );
  }

  return (
    <div className="shell">
      <SessionsSidebar
        relay={state}
        discoverSessions={discoverSessions}
        resumeSession={handleResume}
        startSession={startSession}
        endSession={endSession}
        activeId={activeSessionId}
        onSelect={setActiveSessionId}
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
        <TabBar active={tab} onChange={setTab} />
        {activePanel?.component(panelContext)}
        <button className="disconnect" onClick={disconnect} title="Disconnect">
          {config.pairCode} · disconnect
        </button>
      </div>
      {settingsOpen && (
        <SettingsSheet
          initialUrl={config.url}
          initialPairCode={config.pairCode}
          onSaveReconnect={onConnect}
          onDisconnect={disconnect}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
