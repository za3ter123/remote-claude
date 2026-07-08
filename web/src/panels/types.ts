import type { ReactNode } from 'react';
import type { RelayState } from '../useRelay';
import type { DaemonPayload, PermissionMode, EffortLevel } from '../protocol';

// Everything a panel needs to render itself — a superset of what useRelay
// returns, plus the currently-active session id.
export type PanelContext = {
  state: RelayState;
  activeSessionId: string | null;
  startSession: (cwd: string | null) => void;
  sendInput: (sessionId: string, text: string) => void;
  interrupt: (sessionId: string) => void;
  endSession: (sessionId: string) => void;
  respondPermission: (sessionId: string, requestId: string, allow: boolean) => void;
  setMode: (sessionId: string, mode: PermissionMode) => void;
  setModel: (sessionId: string, model: string) => void;
  setEffort: (sessionId: string, level: EffortLevel) => void;
  listDir: (path: string | null) => Promise<Extract<DaemonPayload, { kind: 'fs.listing' | 'fs.error' }>>;
  readFile: (
    path: string,
    offset?: number,
    maxBytes?: number,
  ) => Promise<Extract<DaemonPayload, { kind: 'fs.chunk' | 'fs.error' }>>;
  fetchHttp: (port: number, path: string) => Promise<Extract<DaemonPayload, { kind: 'http.response' | 'http.error' }>>;
  captureScreen: (display: number) => Promise<Extract<DaemonPayload, { kind: 'screen.image' | 'screen.error' }>>;
  discoverSessions: () => Promise<Extract<DaemonPayload, { kind: 'sessions.catalog' | 'sessions.error' }>>;
  resumeSession: (sessionId: string, cwd: string) => void;
  openTerminal: () => Promise<{ termId: string }>;
  sendTerminal: (termId: string, data: string) => void;
  closeTerminal: (termId: string) => void;
  onTermData: (termId: string, cb: (event: TermEvent) => void) => () => void;
};

export type TermEvent = { kind: 'data'; data: string } | { kind: 'exit'; code: number };

export type Panel = {
  id: string;
  label: string;
  icon: ReactNode;
  order?: number;
  component: (ctx: PanelContext) => ReactNode;
};
