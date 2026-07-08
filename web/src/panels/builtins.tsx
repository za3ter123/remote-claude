// Registers the four built-in panels (chat, files, preview, screen) plus the
// flagship terminal panel. Called once from bootstrap.ts before first render.
import { Chat } from '../components/Chat';
import { FilesTab } from '../components/FilesTab';
import { PreviewTab } from '../components/PreviewTab';
import { ScreenTab } from '../components/ScreenTab';
import { TerminalPanel } from './TerminalPanel';
import { IconMessage, IconFolder, IconRefresh, IconCamera, IconTerminal } from '../components/Icons';
import { registerPanel } from './registry';
import type { PanelContext } from './types';

export function registerBuiltinPanels(): void {
  registerPanel({
    id: 'chat',
    label: 'Chat',
    icon: <IconMessage size={16} />,
    order: 0,
    component: (ctx: PanelContext) => (
      <Chat
        relay={ctx.state}
        actions={{
          startSession: ctx.startSession,
          sendInput: ctx.sendInput,
          interrupt: ctx.interrupt,
          endSession: ctx.endSession,
          respondPermission: ctx.respondPermission,
          setMode: ctx.setMode,
          setModel: ctx.setModel,
          setEffort: ctx.setEffort,
        }}
        activeSessionId={ctx.activeSessionId}
      />
    ),
  });

  registerPanel({
    id: 'files',
    label: 'Files',
    icon: <IconFolder size={16} />,
    order: 1,
    component: (ctx: PanelContext) => <FilesTab listDir={ctx.listDir} readFile={ctx.readFile} />,
  });

  registerPanel({
    id: 'preview',
    label: 'Preview',
    icon: <IconRefresh size={16} />,
    order: 2,
    component: (ctx: PanelContext) => <PreviewTab fetchHttp={ctx.fetchHttp} />,
  });

  registerPanel({
    id: 'screen',
    label: 'Screen',
    icon: <IconCamera size={16} />,
    order: 3,
    component: (ctx: PanelContext) => <ScreenTab captureScreen={ctx.captureScreen} />,
  });

  registerPanel({
    id: 'terminal',
    label: 'Terminal',
    icon: <IconTerminal size={16} />,
    order: 4,
    component: (ctx: PanelContext) => (
      <TerminalPanel
        openTerminal={ctx.openTerminal}
        sendTerminal={ctx.sendTerminal}
        closeTerminal={ctx.closeTerminal}
        onTermData={ctx.onTermData}
      />
    ),
  });
}
