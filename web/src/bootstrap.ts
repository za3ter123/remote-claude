// Plugin bootstrap — registers built-in panels and exposes the third-party
// extension surface (window.RemoteClaude) before first render. See PLUGINS.md.
import { registerBuiltinPanels } from './panels/builtins';
import { registerPanel } from './panels/registry';
import { registerTheme } from './theme/themes';
import type { Panel } from './panels/types';
import type { Theme } from './theme/themes';

declare global {
  interface Window {
    RemoteClaude?: {
      registerTheme: (theme: Theme) => void;
      registerPanel: (panel: Panel) => void;
    };
  }
}

export function bootstrap(): void {
  registerBuiltinPanels();
  window.RemoteClaude = window.RemoteClaude ?? { registerTheme, registerPanel };
}
