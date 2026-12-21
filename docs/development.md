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

## Migration Ids

A new server migration takes the next id above the highest id on `main`. The server runs only the ids above the highest id that a database recorded. So a lower id that merges later never runs there.

`scripts/check-migration-ids.mjs` compares the migration ids of a head commit with a base commit. It treats a commented-out entry in `migrationEntries` as absent. It exits with code 2 when `migrationEntries` holds anything other than plain entries, such as a conditional spread. It runs in three places:

- Pull requests and pushes to `main` compare with the base commit. A new id at or below the highest base id fails. A new file that reuses a base id fails. A dropped base id, or a new manifest name for an unchanged file, prints a warning and passes. So you can renumber an id that no release has.
- The `migration-ids` job of Build Platforms compares with the built commit of every published release. Here a dropped or renamed id also fails.
- The publish job runs the release check again before the release becomes public. One publish job runs at a time across all versions.

To check a branch by hand, run `node scripts/check-migration-ids.mjs --base origin/main`. To check it against every published release, run `bash scripts/check-released-migration-ids.sh` with `GITHUB_REPOSITORY` set.

The server refuses a database with a `BadState` migration error in two cases. In both cases the server did not change the database. Do not edit the `effect_sql_migrations` table by hand. A row for a migration that did not run hides missing tables and columns.

### "does not support database migration N"

The database recorded migration N, and this build does not have N. You started an older build than the one that wrote the database.

1. Stop the server.
2. Copy `statev2.sqlite`, with its `-wal` and `-shm` files, to a backup folder.
3. Update to a release that includes migration N, or start the build that wrote the database.
4. If N came from a development branch that later renumbered N, start that branch again. For test data, copy in a fresh `statev2.sqlite` instead.

### "would skip N"

The database recorded an id at or above N, and its row for N does not match migration N of this build. The error ends with `(recorded: ...)`. It names the recorded name for N, or `nothing` when the database has no row for N. The migrator never runs N on this database.

1. Stop the server.
2. Copy `statev2.sqlite`, with its `-wal` and `-shm` files, to a backup folder.
3. Read the recorded history: `SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`.
4. To keep working now, start the build that wrote the database.
5. If the row for N has a name, the database ran a different migration under id N. Do not renumber. A renumber can run that migration again under its new id. Open an issue with the recorded history.
6. If the database has no row for N, migration N merged after a higher id ran. Give migration N a new id above the highest id of every published release. Remove its old id.
7. Run `bash scripts/check-released-migration-ids.sh`. It fails with "drops migration N" when a published release has N. In that case, do not merge the renumber. Open an issue with the recorded history.
8. Publish a release with the renumber, then update. The server runs the renumbered migration.

An issue from step 5 or step 7 needs an upgrade path in `apps/server/src/persistence/Migrations.ts`, like the one for the V2 preview ids. A renumber cannot fix these cases, because it strands databases or runs a migration twice.

## Release Publish

Run Build Platforms from the Actions tab to publish a release. The publish job makes the tag at the commit of the run, uploads the assets to a draft release, and then publishes the draft. If a step fails, a rerun continues with the draft.

- A failed platform build stops the publish, and a skipped platform does not. At least one platform build and the JS bundle build must pass.
- A public release is final. If a dispatch run finds the release of the tag already public, the job changes no asset and fails. To ship a new build, publish a new version.
- A release that a person publishes by hand also starts Build Platforms. That run uploads only the assets that the release does not have yet. It never deletes or replaces an asset.
- That release event path makes the release public before its assets exist. An update check on that release fails until the run ends. The dispatch path above is the safe path.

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
