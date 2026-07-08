// Theme system — a Theme is a named palette of the color/shadow/focus-ring CSS
// vars declared in styles.css (:root, ~lines 1-47). Spacing/type/motion vars
// are shared across all themes and never touched here.
export type Theme = {
  id: string;
  name: string;
  vars: Record<string, string>;
};

// Exact values copied from styles.css :root (dark) block.
const CLAUDE_DARK: Theme = {
  id: 'claude-dark',
  name: 'Claude Dark',
  vars: {
    '--bg': '#262624',
    '--bg-2': '#30302E',
    '--bg-3': '#3A3935',
    '--bg-raised': '#35342F',
    '--border': '#3E3D38',
    '--border-hi': '#4A4944',
    '--text': '#F0EEE6',
    '--muted': '#A6A39B',
    '--accent': '#D97757',
    '--accent-hi': '#C96442',
    '--accent-wash': 'rgba(217, 119, 87, .14)',
    '--ok': '#7D9B76',
    '--warn': '#D4A27F',
    '--err': '#C0453B',
    '--shadow-sm': '0 1px 2px rgba(0, 0, 0, .35)',
    '--shadow-md': '0 8px 24px rgba(0, 0, 0, .38)',
    '--shadow-lg': '0 16px 48px rgba(0, 0, 0, .45)',
    '--focus-ring': '0 0 0 3px rgba(217, 119, 87, .35)',
  },
};

// Exact values copied from styles.css @media (prefers-color-scheme: light) block.
const CLAUDE_LIGHT: Theme = {
  id: 'claude-light',
  name: 'Claude Light',
  vars: {
    '--bg': '#FAF9F5',
    '--bg-2': '#FFFFFF',
    '--bg-3': '#F0EEE6',
    '--bg-raised': '#FFFFFF',
    '--border': '#E8E6DE',
    '--border-hi': '#DCD9CD',
    '--text': '#3D3929',
    '--muted': '#77746C',
    '--accent': '#D97757',
    '--accent-hi': '#C96442',
    '--accent-wash': 'rgba(217, 119, 87, .09)',
    '--ok': '#7D9B76',
    '--warn': '#D4A27F',
    '--err': '#C0453B',
    '--shadow-sm': '0 1px 2px rgba(61, 57, 41, .06)',
    '--shadow-md': '0 6px 20px rgba(61, 57, 41, .09)',
    '--shadow-lg': '0 18px 44px rgba(61, 57, 41, .14)',
    '--focus-ring': '0 0 0 3px rgba(217, 119, 87, .35)',
  },
};

const MIDNIGHT: Theme = {
  id: 'midnight',
  name: 'Midnight',
  vars: {
    '--bg': '#0B0F1A',
    '--bg-2': '#111726',
    '--bg-3': '#182036',
    '--bg-raised': '#141B2E',
    '--border': '#232C45',
    '--border-hi': '#2E3A5A',
    '--text': '#E7EBF7',
    '--muted': '#8792AD',
    '--accent': '#5B8DEF',
    '--accent-hi': '#4876D6',
    '--accent-wash': 'rgba(91, 141, 239, .16)',
    '--ok': '#5FBF8F',
    '--warn': '#E0B15C',
    '--err': '#E0596B',
    '--shadow-sm': '0 1px 2px rgba(0, 0, 0, .45)',
    '--shadow-md': '0 8px 24px rgba(0, 0, 0, .5)',
    '--shadow-lg': '0 16px 48px rgba(0, 0, 0, .6)',
    '--focus-ring': '0 0 0 3px rgba(91, 141, 239, .35)',
  },
};

const PAPER: Theme = {
  id: 'paper',
  name: 'Paper',
  vars: {
    '--bg': '#F7F2E9',
    '--bg-2': '#FFFDF8',
    '--bg-3': '#EFE7D6',
    '--bg-raised': '#FFFDF8',
    '--border': '#E2D8C2',
    '--border-hi': '#D3C4A3',
    '--text': '#2E2A21',
    '--muted': '#7A7160',
    '--accent': '#A8562F',
    '--accent-hi': '#8F4726',
    '--accent-wash': 'rgba(168, 86, 47, .10)',
    '--ok': '#5E7D4E',
    '--warn': '#B4802F',
    '--err': '#A8402F',
    '--shadow-sm': '0 1px 2px rgba(46, 42, 33, .08)',
    '--shadow-md': '0 6px 20px rgba(46, 42, 33, .10)',
    '--shadow-lg': '0 18px 44px rgba(46, 42, 33, .16)',
    '--focus-ring': '0 0 0 3px rgba(168, 86, 47, .30)',
  },
};

const TERMINAL_GREEN: Theme = {
  id: 'terminal-green',
  name: 'Terminal Green',
  vars: {
    '--bg': '#050805',
    '--bg-2': '#0A100A',
    '--bg-3': '#101B10',
    '--bg-raised': '#0D140D',
    '--border': '#1C2E1C',
    '--border-hi': '#284228',
    '--text': '#C9FFC9',
    '--muted': '#5F9E5F',
    '--accent': '#3FE23F',
    '--accent-hi': '#2FC92F',
    '--accent-wash': 'rgba(63, 226, 63, .14)',
    '--ok': '#3FE23F',
    '--warn': '#E2D33F',
    '--err': '#E2513F',
    '--shadow-sm': '0 1px 2px rgba(0, 0, 0, .5)',
    '--shadow-md': '0 8px 24px rgba(0, 0, 0, .55)',
    '--shadow-lg': '0 16px 48px rgba(0, 0, 0, .65)',
    '--focus-ring': '0 0 0 3px rgba(63, 226, 63, .35)',
  },
};

const NORD: Theme = {
  id: 'nord',
  name: 'Nord',
  vars: {
    '--bg': '#2E3440',
    '--bg-2': '#333A48',
    '--bg-3': '#3B4252',
    '--bg-raised': '#3B4252',
    '--border': '#434C5E',
    '--border-hi': '#4C566A',
    '--text': '#ECEFF4',
    '--muted': '#9AA5B8',
    '--accent': '#88C0D0',
    '--accent-hi': '#81A1C1',
    '--accent-wash': 'rgba(136, 192, 208, .16)',
    '--ok': '#A3BE8C',
    '--warn': '#EBCB8B',
    '--err': '#BF616A',
    '--shadow-sm': '0 1px 2px rgba(0, 0, 0, .3)',
    '--shadow-md': '0 8px 24px rgba(0, 0, 0, .35)',
    '--shadow-lg': '0 16px 48px rgba(0, 0, 0, .45)',
    '--focus-ring': '0 0 0 3px rgba(136, 192, 208, .35)',
  },
};

export const BUILTIN_THEMES: Theme[] = [CLAUDE_DARK, CLAUDE_LIGHT, MIDNIGHT, PAPER, TERMINAL_GREEN, NORD];

// Module-level mutable registry — seeded with builtins, extended by plugin
// authors via window.RemoteClaude.registerTheme (see bootstrap.ts).
const registry: Theme[] = [...BUILTIN_THEMES];

export function registerTheme(theme: Theme): void {
  if (registry.some((t) => t.id === theme.id)) return;
  registry.push(theme);
}

export function getThemes(): Theme[] {
  return registry;
}
