# Development

## First Checkout

Install [Vite+](https://viteplus.dev/guide/) (`vp` provides the pinned Node version from `package.json`):

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

On Windows, clone with long paths enabled so `.repos/` checks out cleanly:

```powershell
git clone -c core.longpaths=true https://github.com/Kiriketsuki/deva-code.git
```

From the repository root:

```sh
vp i
vp run dev
```

Open the pairing URL printed by the dev runner (the bare origin does not authenticate a new browser).

## Running Dev Servers

The packaged desktop app and CLI server default to port `3783`. Set `DEVA_PORT` to choose another port. The CLI flag `--port` takes precedence over `DEVA_PORT`. The dev runner selects separate ports.

- `vp run dev` (server + web), `vp run dev:desktop` (Electron), `vp run dev:server`, `vp run dev:web`. See [apps/mobile/README.md](../apps/mobile/README.md) for mobile.
- To load a trusted frontend, run `vp run dev:web` in its worktree. In the open desktop app, paste the local URL into **View -> Use Custom Frontend...**.
- Pass flags directly after the task name (for example `vp run dev --home-dir /tmp/deva-dev`).
- **State and ports:** Linked worktrees use `<worktree>/.t3/userdata` even if you set `DEVA_HOME`. They seed from a read-only snapshot when available. Use `--no-seed` or `DEVA_DEV_SEED=0` to skip seeding. Run `vp run migrate-dev-db` to refresh the snapshot. Main checkouts default to `~/.deva-code/dev` (or `~/.t3/dev`). Never start a dev server against live user data. Read ports from `[dev-runner]` output (`DEVA_PORT_OFFSET` / `DEVA_DEV_INSTANCE` override).
- **Resource monitor:** On first start, Cargo builds `native/resource-monitor` if missing. Without Rust, the dev server runs without process telemetry.
- **Sharing:** `vp run dev --share` exposes the web port over Tailscale and prints a pairing URL. Add `--built` to serve `apps/web/dist` via `vp build --watch`. Never set `VITE_HTTP_URL` or `VITE_WS_URL` in dev. Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known` through one origin.

### Optional local secret detection

Set `DEVA_DEKIDE_URL=http://127.0.0.1:8080` on the server to enable classification by a local llama.cpp server.
The clients send suspicious pasted tokens and environment assignments to the connected Deva Code server after the built-in detector finds no match.
The server calls `/v1/chat/completions` on its own loopback interface. It refuses redirects and bypasses proxies.
Use a local model with request logging disabled. Unset the variable to use only the client detector.

### Replay Provider

`vp run dev` registers `Replay (dev)` ([dev-replay-agent.ts](../apps/server/scripts/dev-replay-agent.ts)), a local ACP agent that streams recorded transcripts without calling a paid model.

### Reusable dev credential

Only use this on a hostname where you trust every service (browsers share cookies across ports on the same hostname). Generate a secret once and place it in the main checkout's gitignored `.env` (`t3.json` links it into worktrees):

```sh
openssl rand -hex 32
# Add to .env: DEVA_DEV_AUTH_TOKEN=<value>
```

Restart `vp run dev --share` and open its printed pairing URL once per browser profile. Never commit or publish the token or startup URLs. Desktop and non-dev servers ignore the token. See [environment auth](./internals/04_environment-auth.md#reusable-dev-credential).

## Checks

- `vp run check:changed` checks formatting, lint, knip, i18n catalogs, affected types, nearby tests, and React Compiler coverage.
- Focused iteration: `vp test run <files>`, `vp run check <paths>`, `vp run knip:check`, `vp run lint:mobile`.
- `apps/web` uses real Chromium (`*.browser.test.{ts,tsx}`) for DOM/React tests and Node for `*.test.ts`.
- `vp run check` runs `effect-tsgo vp check` across the workspace (format, lint, type checks, Effect rules). Stock `vp lint` and `vp check` fail on the `effecttsgo` plugin.

## Releases

Run `gh workflow run build-platforms.yml --ref main -f publish_release=true -f build_android=true` to publish.
Never publish by hand. The workflow checks migration order and uploads all files to a draft before publication.
If a run fails, check the release and tag before you retry.
Fix the cause and dispatch again. The workflow replaces an incomplete draft.
If the version is public or its tag points to another commit, use a new version.

## Desktop Artifacts

Unsigned local builds write to `release/`:

```sh
vp run dist:desktop:dmg
vp run dist:desktop:linux
vp run dist:desktop:win
# Linux ARM64: vp run dist:desktop:artifact --platform linux --target AppImage --arch arm64
```

Run `vp run dist:desktop:artifact --help` for `--arch`, `--signed`, and `--keep-stage`.

### Linux AppImage prerequisites

Build on Linux (the browser-secret helper links against `libsecret`). Install Rust stable (`rustup`), C/C++ build tools, `libsecret` dev headers, `pkg-config`, ImageMagick, and Electron runtime libs (`gtk3`, `nss`, `alsa`, `gbm`):

```sh
# Ubuntu 24.04 / Debian 13 (on 22.04/Debian 12 use libgtk-3-0 and libasound2)
sudo apt-get install build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1

# Fedora
sudo dnf install gcc gcc-c++ make libsecret-devel pkgconf-pkg-config ImageMagick gtk3 nss alsa-lib mesa-libgbm

# Arch
sudo pacman -S base-devel libsecret pkgconf imagemagick gtk3 nss alsa-lib mesa
```

### macOS DMG prerequisites

Install Xcode Command Line Tools (`xcode-select --install`) and Rust. For cross-arch/universal builds:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

### Windows installer prerequisites

Install Rust, Python 3, and Visual Studio Build Tools (**Desktop development with C++**, Windows SDK, MSVC build tools, Spectre-mitigated libraries), then add the Rust target:

```powershell
rustup target add x86_64-pc-windows-msvc   # or aarch64-pc-windows-msvc
```
