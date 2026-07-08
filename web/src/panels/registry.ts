import type { Panel } from './types';

// Module-level mutable registry — populated by builtins.tsx at bootstrap,
// extended by plugin authors via window.RemoteClaude.registerPanel.
const registry: Panel[] = [];

export function registerPanel(panel: Panel): void {
  if (registry.some((p) => p.id === panel.id)) return;
  registry.push(panel);
}

/** Registered panels, sorted by `order` (default 0) then insertion order. */
export function getPanels(): Panel[] {
  return registry
    .map((panel, index) => ({ panel, index }))
    .sort((a, b) => (a.panel.order ?? 0) - (b.panel.order ?? 0) || a.index - b.index)
    .map(({ panel }) => panel);
}
