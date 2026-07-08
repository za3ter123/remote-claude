# Remote Claude

**Drive your PC's Claude Code from any device — phone, laptop, anything with a browser.**
Relay-first so it works from anywhere (not just the same Wi-Fi), 100% local, zero accounts, end-to-end encrypted.

It's your machine running Claude Code — so you get *all* of it remotely: every skill, slash command, tool, MCP server, your model and effort settings, your files, your dev servers.

![Remote Claude demo](docs/demo.gif)

---

## Why

Claude Code lives in your terminal, tied to one machine. Remote Claude puts that same session behind a browser you can open from your couch, your commute, or another country — without exposing your machine to the internet or trusting a server with your data. A dumb relay only ever sees ciphertext.

- **Anywhere, not just same Wi-Fi** — a relay routes between your PC and your device; neither needs a public IP.
- **100% local, no accounts** — no sign-up, no cloud sync. The daemon runs on your machine; you're the only one who can pair.
- **End-to-end encrypted** — X25519 ephemeral ECDH per pairing + XChaCha20-Poly1305. The relay stores nothing and can't read anything. A 6-digit safety code (SAS) catches man-in-the-middle.
- **Full parity** — model, effort (low/medium/high/xhigh), permission mode, every skill and slash command, chat, and streaming tool calls — exactly as in your terminal.
- **See your machine** — browse files Claude creates, preview your localhost dev servers, screenshot the desktop, and open a real terminal.
- **Extensible** — swap themes and add panels (like the built-in terminal) via a tiny plugin API. See [PLUGINS.md](PLUGINS.md).

## Architecture

```
  ┌────────────┐        ┌───────────────┐        ┌──────────────┐
  │  web client │  wss   │     relay     │  wss   │    daemon    │
  │  (browser)  │◀──────▶│ (dumb router, │◀──────▶│ (your PC,    │
  │  any device │  E2E   │  stores none) │  E2E   │  wraps claude)│
  └────────────┘        └───────────────┘        └──────────────┘
       ciphertext ───────────────────────────────▶ plaintext only
                                                    inside the daemon
```

- **daemon** — runs on your PC, spawns `claude` in stream-json mode, bridges the permission/control protocol, and exposes files/http/screen/terminal.
- **relay** — a stateless WebSocket router. Pairs a daemon and its clients by a room code and forwards encrypted frames verbatim. Deploy it anywhere (or run it locally).
- **web** — a React client. Chat, session controls, files, preview, screen, terminal, themes.

## Quickstart

**Prerequisites:** [Bun](https://bun.sh) ≥ 1.1 and [Claude Code](https://claude.com/claude-code) (`claude` on your PATH, already logged in).

```bash
git clone https://github.com/za3ter123/remote-claude
cd remote-claude
bun run setup     # install deps for relay, daemon, web
bun run start     # boots relay + daemon + web together
```

The daemon prints a **pair code**. Open the web URL it shows (default `http://localhost:5173`), enter the pair code, and confirm the 6-digit safety code matches on both ends. That's it — you're driving Claude Code in the browser.

Run the tests with `bun run test`.

## Going remote (beyond localhost)

By default everything runs on `localhost`. To reach your PC from another network:

1. Deploy the `relay/` package to any host with a public address (a $5 VPS, Fly.io, Railway, etc.) behind `wss://`.
2. Start the daemon pointed at it: `RELAY_URL=wss://your-relay.example/ws bun run src/daemon.ts` (from `daemon/`).
3. On your device, open the web client and set the same relay URL + pair code.

The relay only ever sees ciphertext, so an untrusted host is fine — but always use `wss://` (TLS) in transit. See [SECURITY-NOTES.md](SECURITY-NOTES.md) for the full threat model and known gaps.

## Configuration

| Env | Where | Default | Meaning |
|-----|-------|---------|---------|
| `PORT` | relay | `8787` | relay listen port |
| `RELAY_URL` | daemon | `ws://localhost:8787/ws` | relay to dial |
| `PAIR_CODE` | daemon | random 6-char | fixed pairing code (else printed at startup) |
| `RC_ROOT` | daemon | user home | filesystem allow-root for the Files pillar |

## Docs

- [PROTOCOL.md](PROTOCOL.md) — the wire protocol (pairing, sessions, files/http/screen, terminal).
- [SECURITY-NOTES.md](SECURITY-NOTES.md) — E2E design, trust model, known gaps.
- [PLUGINS.md](PLUGINS.md) — add a theme or a panel with `window.RemoteClaude`.

## Status

v0.1 — works and is verified end-to-end (chat, control parity, files/preview/screen/terminal, E2E). Known limitations: the daemon serves one client at a time; effort/model changes are optimistic (no ack-based rollback). Contributions welcome.

## License

[MIT](LICENSE) © za3ter123. Not affiliated with Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic.
