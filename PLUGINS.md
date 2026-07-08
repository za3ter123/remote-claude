# remote-claude plugin guide

remote-claude exposes two extension points at runtime via `window.RemoteClaude`:
custom **themes** and custom **panels** (tabs). Both are additive — register
them from any script loaded after the app boots (e.g. a browser extension, a
userscript, or a small `<script>` injected into a fork) and they show up
immediately, no rebuild required.

The Terminal panel (`web/src/panels/TerminalPanel.tsx`) ships as the worked
example: it's a real panel built the same way a third party would build one,
wired to a new daemon capability (`term.*`) added the same way a third party
would add one.

## Registering a theme

A `Theme` is an id, a display name, and a map of the app's color/shadow/focus
CSS variables (see `web/src/theme/themes.ts` for the full var list — `--bg`,
`--text`, `--accent`, `--ok`/`--warn`/`--err`, `--shadow-*`, `--focus-ring`,
etc). Spacing, type-scale, and motion vars are shared and not themeable.

```js
window.RemoteClaude.registerTheme({
  id: 'my-theme',
  name: 'My Theme',
  vars: {
    '--bg': '#0d0d12',
    '--bg-2': '#15151d',
    '--bg-3': '#1c1c26',
    '--bg-raised': '#181822',
    '--border': '#2a2a38',
    '--border-hi': '#38384a',
    '--text': '#e8e8f0',
    '--muted': '#8a8aa0',
    '--accent': '#8b5cf6',
    '--accent-hi': '#7c4de0',
    '--accent-wash': 'rgba(139, 92, 246, .14)',
    '--ok': '#4ade80',
    '--warn': '#fbbf24',
    '--err': '#f87171',
    '--shadow-sm': '0 1px 2px rgba(0,0,0,.4)',
    '--shadow-md': '0 8px 24px rgba(0,0,0,.45)',
    '--shadow-lg': '0 16px 48px rgba(0,0,0,.55)',
    '--focus-ring': '0 0 0 3px rgba(139, 92, 246, .35)',
  },
});
```

Registered themes appear in Settings → Theme alongside the six built-ins
(`claude-dark`, `claude-light`, `midnight`, `paper`, `terminal-green`,
`nord`). Selecting one applies every var as an inline style on `<html>`
(inline always beats the stylesheet, including its `prefers-color-scheme`
block) and persists the choice to `localStorage['rc.theme']`.

## Registering a panel

A `Panel` is an id, label, icon, optional sort `order`, and a `component`
function that receives a `PanelContext` (see `web/src/panels/types.ts`) —
everything `useRelay` exposes (relay state, session actions, fs/http/screen
requests, terminal requests) plus the currently active session id.

```jsx
window.RemoteClaude.registerPanel({
  id: 'my-panel',
  label: 'My Panel',
  order: 10, // higher = further right in the tab bar; builtins use 0-4
  icon: <MyIcon />,
  component: (ctx) => <MyPanelComponent relay={ctx.state} sessionId={ctx.activeSessionId} />,
});
```

The panel shows up in the tab bar automatically. `PanelContext` is a plain
object rebuilt each render (memoized in `App.tsx`) — treat it as read-only
props, not a store.

## Worked example: the Terminal panel

`web/src/panels/builtins.tsx` registers it exactly like a third party would:

```jsx
registerPanel({
  id: 'terminal',
  label: 'Terminal',
  icon: <IconTerminal size={16} />,
  order: 4,
  component: (ctx) => (
    <TerminalPanel
      openTerminal={ctx.openTerminal}
      sendTerminal={ctx.sendTerminal}
      closeTerminal={ctx.closeTerminal}
      onTermData={ctx.onTermData}
    />
  ),
});
```

`TerminalPanel` itself is a plain scrollable output buffer + single-line
input — no `xterm.js`, no native pty binding. It opens a terminal on mount,
appends `term.data` chunks split on `\n`, sends `input + '\n'` on Enter, and
closes the terminal on unmount. It styles purely from theme CSS vars
(`var(--bg)`, `var(--text)`, `var(--mono)`, ...), which is why switching
themes recolors it along with the rest of the app — plugin surfaces inherit
theming for free as long as they use the same vars.

## The `term.*` protocol

New client↔daemon payload kinds (see `web/src/protocol.ts` for the exact
types), carried through the same E2E-encrypted `msg` channel as every other
payload — the daemon dispatches them post-decrypt, same as `session.*`:

| Direction | kind | fields |
|---|---|---|
| client → daemon | `term.open` | `reqId` |
| client → daemon | `term.input` | `termId`, `data` |
| client → daemon | `term.close` | `termId` |
| daemon → client | `term.opened` | `reqId`, `termId` |
| daemon → client | `term.data` | `termId`, `data` (utf8 chunk) |
| daemon → client | `term.exit` | `termId`, `code` |

`term.open` is a request/response pair (matched by `reqId`, same mechanism
as `fs.list`/`screen.shot`). `term.data`/`term.exit` are unsolicited
streaming frames — `useRelay`'s `onTermData(termId, cb)` subscribes a
listener per terminal instead of folding them into app state (they're too
high-frequency and ephemeral to belong in `relayState`).

On the daemon, `daemon/src/terminal.ts` (`TerminalManager`) spawns one
persistent shell per open terminal — `powershell.exe -NoLogo -NoProfile` on
Windows, `$SHELL`/`bash` elsewhere — streams stdout+stderr as `term.data`,
writes `term.input` to stdin, and caps concurrent terminals at 8. It runs
arbitrary shell input by design: this is the owner's own machine, gated by
the same E2E pairing as everything else in the app.
