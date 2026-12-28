# Deva Code

Deva Code is a personal control plane for coding agents. A Node WebSocket server wraps installed provider CLIs and agents (Claude Code, Codex, Antigravity, OpenCode, Pi, and local ACP agents). It serves web, Electron desktop, and mobile clients.

## Architecture Principles

- **Simple systems:** Do not add machinery for its own sake. Understand the real constraint and pick the smallest design that behaves predictably.
- **Performance first:** Watch WebSocket payload budgets, GPU-heavy animations, and large list renders.
- **Remote ready:** Every feature should work over local connections, Tailscale, Cloudflare Tunnel, peer links, and the self-hosted relay.
- **Shared surfaces:** Keep `apps/web`, `apps/desktop`, and `apps/mobile` aligned through shared logic in `packages/client-runtime` and schema contracts in `packages/contracts`.

Note: Development of Deva Code often runs from inside Deva Code itself. Avoid killing unrelated processes or touching live user data.

## Guardrails

1. **Never kill by pattern.** Never run `pkill -f`, `pgrep | kill`, or match a path/name to terminate processes. Kill only a PID captured at spawn, or confirm the owner PID matches your worktree.
2. **Never write to live user data.** `~/.deva-code` (and legacy `~/.t3/userdata`) holds active runtime state. Reading or copying from it is fine. Never start a dev server against it, open it read-write, or clean it up.
3. **Never bake origins in dev.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` during development. Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known` on a single origin. Baking origins breaks remote browsers.

## Multi-surface Checklist

Before finishing user-facing changes, check what applies:

- **Entry points:** Chat view, Settings, command palette, and keybindings.
- **Clients:** Web, Electron desktop (shell/IPC), and mobile (`apps/mobile` React Native), with shared runtime logic in `packages/client-runtime`.
- **Providers:** Decide explicitly for each kept provider (`claudeAgent`, `codex`, `antigravity`, `opencode`, `pi`, `acpRegistry`), even if unsupported there.
- **Agents:** Expose user-triggered capabilities as Effect service methods reachable by MCP tools and scheduled tasks, not inline handler code.
- **Contracts:** Put wire schema changes in `packages/contracts`.
- **Reverse states:** Pair every state transition with an inverse action and visible status (snooze/unsnooze, close/reopen).
- **Connection modes:** Local, Tailscale, Cloudflare Tunnel, self-hosted relay, and peer links.
- **Translations:** Update user-facing copy in `apps/{web,mobile}/src/i18n/translations` (`vp run i18n:generate` / `vp run i18n:check`). See [14_i18n.md](docs/internals/14_i18n.md).

## Dev Servers and Test Data

See [docs/development.md](docs/development.md) for setup, ports, seeding (`vp run migrate-dev-db`), and reusable dev credentials.

- **Worktree setup:** Wait if `.t3/setup-running` names a live PID. Do not run `vp i` concurrently.
- **Process lifecycle:** Start dev servers, Metro, and builds from your own shell so they exit with the session. Do not detach with `nohup`, `setsid`, `systemd-run`, or `tmux` unless asked.
- **Sharing (`vp run dev --share`):** Wait for `pairingUrl:` and hand the full URL to the user without consuming the one-time pairing token.
- **Test data:** Always copy in (never symlink) and refresh `statev2.sqlite`.
- **Extra checkouts:** Place extra `git worktree add` directories next to this checkout, not in `/tmp`, and remove them when done.

## Verification

- Before pushing, run `vp run check:changed`. It runs the changed test files and the tests beside changed files. `.github/workflows/tests.yml` runs every Vitest suite and the Rust tests. It also runs the Kotlin tests of the mobile modules. The workflow runs on each PR to `main`, on `main` and each night. Leave the full suites to it unless asked. No workflow runs the scenarios in `scripts/scenarios` or the Swift tests of the mobile modules.
- Iterate with `vp test run <files>` and `vp run check <paths>` (which runs `effect-tsgo vp check` for format, lint, type checks, and Effect rules). Stock `vp lint` / `vp check` fail on `effecttsgo`.
- Follow [15_testing.md](docs/internals/15_testing.md) for deterministic async draining, browser tests, and scenario checks.
- Verify user-visible UI changes directly (`test-t3-app` for web, `test-t3-mobile` for mobile from the primary agent) using `Replay (dev)` unless a real provider is required.

## Evals

`evals/` checks model behavior against agent instructions, MCP tool schemas, and generated titles. Read [evals/README.md](evals/README.md) before changing model-facing text and add a regression case when fixing a model behavior bug.

## Documentation

Most code changes do not require doc edits. Agents can read the source directly.

- Keep `docs/internals/` focused on cross-component architecture, trust boundaries, and non-obvious invariants. Link source paths instead of duplicating types or fields.
- Keep user and setup docs concise in [docs/development.md](docs/development.md) and [docs/remote-access.md](docs/remote-access.md).
- Do not commit scratch notes or temporary plans inside the worktree.

## Codebase Layout

- `apps/server` - Node WebSocket server, event-sourced orchestration (`Orchestrator` -> `EventSink` -> `EffectWorker`), providers, peer links, and checkpoints. Read [02_effect-services.md](docs/internals/02_effect-services.md) and `.repos/effect/LLMS.md`.
- `apps/web` - React/Vite web UI (`apps/desktop` wraps it for Electron).
- `apps/mobile` - React Native mobile client for iOS and Android.
- `infra/relay` - Self-hosted Node relay and optional Cloudflare Worker relay.
- `packages/contracts` - Effect Schema wire contracts and small derived helpers.
- `packages/shared` - Shared runtime utilities exported by subpath (no barrel).
- `packages/client-runtime` - Shared connection, auth, RPC, and client state runtime.
- `.repos/effect/LLMS.md` - Read-only Effect v4 reference sheet. Never edit or import it.

### Internal Docs by Area

Read the relevant internal doc before modifying code in that area:

| Area                                  | Doc                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------- |
| Architecture and orchestration        | [01_architecture.md](docs/internals/01_architecture.md)                                     |
| Server Effect services and errors     | [02_effect-services.md](docs/internals/02_effect-services.md)                               |
| Providers and ACP                     | [03_providers.md](docs/internals/03_providers.md)                                           |
| Auth, MCP, assets, and security       | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md) |
| Constitution rights and helpers       | [18_constitution-rights.md](docs/internals/18_constitution-rights.md)                       |
| Remote routes and peer links          | [05_remote.md](docs/internals/05_remote.md), [remote-access.md](docs/remote-access.md)      |
| Client connection and sync runtime    | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                         |
| Web UI primitives and React Compiler  | [10_web-ui.md](docs/internals/10_web-ui.md)                                                 |
| Translations and UI copy              | [14_i18n.md](docs/internals/14_i18n.md)                                                     |
| Writing and reviewing tests           | [15_testing.md](docs/internals/15_testing.md)                                               |
| Wire budgets and performance checks   | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)               |
| Setup and desktop build prerequisites | [development.md](docs/development.md)                                                       |

## Style and Conventions

- Put complexity at adapter boundaries. Keep orchestration pure and UI components thin.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom`. Keep raw RPC clients inside `rpc/`.
- Server features use Effect services with `Effect.fn("Service.operation")` and thin transport handlers ([02_effect-services.md](docs/internals/02_effect-services.md)).
- `apps/web/src/components/ui` owns its styling (`shadcn/no-restyle`). See [10_web-ui.md](docs/internals/10_web-ui.md).
- Prefer inferred types over annotations and avoid `any`.
- Write comments only when a constraint or invariant is not clear from the code (`1-4` lines max, `t3code/no-low-value-comments`).
- Use React effects only to synchronize with external systems (`t3code/no-unreasoned-state-sync`).
- Avoid continuously repainting animations that peg high-refresh GPUs.
