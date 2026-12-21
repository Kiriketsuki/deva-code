<h1 align="center">Deva Code</h1>

<p align="center">Personal multi-provider coding-agent control plane across desktop, web, mobile, and linked machines.</p>

## Why "Deva Code"

The name references the **Deva System** in _Persona_ (_Shin Megami Tensei: Persona_), the machine that manifests Personas from thought into reality. It reflects the idea of summoning distinct, purpose-built identities for different kinds of work.

Deva Code bakes that model directly into the orchestrator rather than keeping personas as loose prompt snippets:

- **Persona Threads:** Built-in role threads (Owner, Orchestrator, Worker, Reviewer, and specialist personas). Each role carries durable instructions, scope, and provider/model defaults in the thread model.
- **Long-Lived Bots:** Persistent background bots that stay running across sessions and linked machines. They watch repositories and work queues, coordinate child threads, and wake on schedules or events.

## Focus Areas

- **Multi-provider blending:** Run and switch across Claude (API, personal accounts, KLIProxy, GLM, and Z.AI), Codex, Antigravity, OpenCode, Pi, and local ACP agents. All providers share one thread system.
- **Self-hosted remote and multi-machine access:** Connect desktops, servers, and phones over a self-hosted relay ([`infra/relay`](./infra/relay/README.md)), Tailscale, Cloudflare Tunnel, or direct peer links. Local data stays isolated in `~/.deva-code`.
- **Thread workspace:** Event-sourced thread runtime with isolated Git worktrees, turn diffs, integrated terminals, and inline HTML previews. The desktop app also includes a lightweight embedded browser (Electron `<webview>` with cookie import, without a Playwright server runtime).

## In Action

Deva Code building itself: one Owner coordinating nested sub-groups across Antigravity, Codex, and Claude threads. Live PR queues and parallel mobile design workers run side by side.

<p align="center">
  <img src="./docs/assets/nested-agent-hierarchy-2026-12.png" alt="Deva Code sidebar showing nested thread groups, Owners, Orchestrators, parallel Build workers, and live PR badges across Antigravity, Codex, and Claude" width="520" />
</p>

## Development

Build and run from source (requires [Vite+](https://viteplus.dev/guide/)):

```sh
vp i
vp run dev
```

Start the Electron desktop client:

```sh
vp run dev:desktop
```

See [Development](./docs/development.md), [Remote Access](./docs/remote-access.md), and [Deva Connect Relay](./infra/relay/README.md) for setup, builds, and self-hosting details.

## License and Attribution

This repository uses the [MIT License](./LICENSE).

Deva Code is an independent, unofficial fork derived from the MIT-licensed T3 Code source code (`pingdotgg/t3code`). It has no affiliation with, endorsement from, or maintenance by T3 Tools, Inc.
