<h1 align="center">Deva Code</h1>

<p align="center">Personal coding-agent control plane and desktop client.</p>

> **Unofficial Fork Notice:** Deva Code is an unofficial personal fork derived from the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

## Overview

Deva Code runs local and remote coding agents behind one interface (`https://github.com/Kiriketsuki/deva-code`), with isolated local state in `~/.deva-code` (separate from `~/.t3`).

## Configured Providers

- **Claude (`claudeAgent`)** including API, personal, KLIProxy, and Anthropic-compatible endpoints (such as GLM / Z.AI)
- **Codex (`codex`)**
- **Antigravity (`antigravity`)**
- **OpenCode (`opencode`)** including GLM / Z.AI and custom provider configs
- **Pi (`pi`)** including GLM / Z.AI and custom provider configs
- **ACP Registry (`acpRegistry`)** kept for `Replay (dev)` and custom local ACP commands

## Development

Build and run from source (requires [Vite+](https://viteplus.dev/guide/)):

```sh
vp i
vp run dev
```

For desktop development:

```sh
vp run dev:desktop
```

## License and Trademarks

The source code in this repository is licensed under the [MIT License](./LICENSE).

MIT applies **only to the source code** and grants no rights to T3 Tools, Inc. trademarks, wordmarks, logos, or brand assets. Replace remaining icon PNGs in `assets/` and `apps/web/public/` before distributing public builds. See [TRADEMARK.md](./TRADEMARK.md).
