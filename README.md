<h1 align="center">Deva Code</h1>

<p align="center">Personal multi-provider coding-agent control plane across desktop, web, mobile, and linked machines.</p>

## Why "Deva Code"

The name references the **Deva System** in _Persona_ (_Shin Megami Tensei: Persona_) — the machine that manifests Personas from thought into reality — and the idea of summoning distinct, purpose-built identities for different kinds of work.

Deva Code bakes that model directly into the orchestrator rather than keeping personas as loose prompt snippets:

- **Persona Threads:** First-class role threads (such as Owner, Orchestrator, Worker, Reviewer, and specialist personas) with durable instructions, scope, and provider/model defaults built into the thread model.
- **Long-Lived Bots:** Persistent background bots that stay running across sessions and linked machines, watch repositories and work queues, coordinate child threads, and wake on schedules or events.

## Focus Areas

- **Multi-provider blending:** Run and switch across Claude (API, personal accounts, KLIProxy, and Anthropic-compatible endpoints such as GLM and Z.AI), Codex, Antigravity, OpenCode, Pi, and local ACP agents inside one thread system.
- **Self-hosted remote and multi-machine access:** Connect desktops, servers, and phones over a self-hosted relay ([`infra/relay`](./infra/relay/README.md)), Tailscale, Cloudflare Tunnel, or direct peer links. Local data stays isolated in `~/.deva-code`.
- **Thread workspace:** Event-sourced thread runtime with isolated Git worktrees, turn diffs, integrated terminals, inline HTML previews, and a lightweight embedded desktop browser (Electron `<webview>` with cookie import, without a Playwright server runtime).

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

The source code in this repository is licensed under the [MIT License](./LICENSE).

Deva Code is an independent, unofficial fork derived from the MIT-licensed T3 Code source code (`pingdotgg/t3code`). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.
