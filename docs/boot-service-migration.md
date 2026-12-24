# Move a Linux AppImage Service to the Boot Service

Use this guide on a Linux host that runs the Deva Code AppImage from a custom systemd user unit.

A custom AppImage unit runs the server without the managed service launcher.
Mobile and web clients then hide the remote update button because the server does not advertise the `boot-service` capability.
Moving to the `deva` boot service keeps your data and lets paired phones update the server remotely.

If you use the desktop window on that machine instead of a headless user service, keep running the AppImage directly.

## What stays the same

- **Data folder:** Both setups use `~/.deva-code` by default (`DEVA_HOME` overrides both) with state in `userdata/statev2.sqlite`.
- **Port:** Both setups default to port `3783`, and `DEVA_PORT` pins a custom port.
- **Environment identity:** The boot service reuses `userdata/environment-id`, so clients keep recognizing the same machine.
- **Paired phones and peer links:** Sessions, peer machine links, relay credentials, and keys live in `statev2.sqlite` and `userdata/secrets/`.
  Paired phones reconnect with their existing tokens without pairing again.
  Browser sessions may need a fresh sign-in if the server mode, port, or bind host changes.
- **GitHub login:** The server uses the same order: saved Settings token, `GH_TOKEN` or `GITHUB_TOKEN`, then `gh auth token`.

## What changes

- **Managed systemd unit:** `deva service install` writes `~/.config/systemd/user/devacode.service`.
  That unit runs `deva __service-launcher`, which supervises `deva serve`.
- **Loopback bind default:** A fresh `deva service install` writes `DEVA_LAN=false` into `service.env` when neither `DEVA_LAN` nor `DEVA_HOST` exists.
  With `DEVA_LAN=false`, the server listens on `127.0.0.1` only.
  If remote clients connect over LAN or tailnet, set `DEVA_LAN=true` before starting.
  `DEVA_LAN=true` closes connections from non-private network addresses.
  If the old unit accepted public addresses directly, set `DEVA_HOST` to the bind address instead.
- **Desktop-only files:** The boot service ignores `userdata/desktop-settings.json` and Electron `safeStorage` files such as `userdata/cloudflare-tunnel-token.enc`.
  Move any custom bind, port, Tailscale Serve, or named Cloudflare Tunnel settings into `$DEVA_HOME/service.env`.
- **Environment variables and `PATH`:** The unit sets `DEVA_HOME` and `DEVA_BOOT_SERVICE_UNIT` and inherits the systemd user manager environment.
  At startup, `deva serve` probes your login shell for `PATH`, `__MISE_DIFF`, `FNM_MULTISHELL_PATH`, `JAVA_HOME`, and `DEVA_FEATURE_FLAGS`.
  Keep `claude`, `codex`, `gh`, and `node` on your login shell `PATH`, or add a systemd user drop-in.
  Put other custom variables such as `GH_CONFIG_DIR` or proxy variables in `$DEVA_HOME/service.env`.
  The launcher ignores `PATH`, `DEVA_HOME`, `DEVA_BOOT_SERVICE_UNIT`, and `DEVA_SERVICE_LAUNCHER_CONTEXT` inside `service.env`.
- **Log file:** The boot service appends logs to `$DEVA_HOME/userdata/logs/boot-service.log` and rotates the file at 10 MiB.

## Before you move

- Run every move and rollback command from SSH or a local terminal outside Deva Code.
  Never run them from a Deva agent thread or integrated terminal on that host.
  Stopping the old unit kills that server session and leaves the host offline.

- Wait for active agent runs to finish or stop them first.
  Stopping the old server interrupts active runs, and the new server terminates leftover agent processes.

- Confirm that the systemd user manager works and linger is active:

  ```sh
  systemctl --user is-system-running || systemctl --user status
  loginctl show-user "$USER" -p Linger
  ```

- Inspect your current AppImage unit for custom `DEVA_HOME`, port, bind host, or environment variables.
  Also check whether any user timer or watchdog restarts it:

  ```sh
  systemctl --user cat <old-unit>.service
  systemctl --user list-timers --all
  grep -rn "<old-unit>.service" ~/.config/systemd/user/ || true
  ```

- Check your login shell `PATH` in a clean environment so the check does not inherit your SSH `PATH`:

  ```sh
  env -i HOME="$HOME" USER="$USER" SHELL="$SHELL" TERM=dumb "$SHELL" -ilc 'for c in claude codex gh node; do command -v "$c" || echo "MISSING $c"; done'
  ```

  If your login shell is `fish`, use `fish` loop syntax instead of the POSIX `for` loop.

- Record `environmentId`, `databaseMigration`, database size, and free disk space:

  ```sh
  curl -fsS http://127.0.0.1:3783/.well-known/t3/environment
  du -sh "${DEVA_HOME:-$HOME/.deva-code}/userdata"/statev2.sqlite*
  df -h "${DEVA_HOME:-$HOME/.deva-code}"
  ```

- Never run both services at once on one data folder.
  Both lock `userdata/server-owner.sqlite`, so the second server exits with code `78`.

## Move steps

1. Export `DEVA_HOME` before running any move command.

   ```sh
   export DEVA_HOME="${DEVA_HOME:-$HOME/.deva-code}"
   ```

   If your old unit sets a custom `DEVA_HOME`, export that exact path instead.

2. Install the `deva` CLI while the old service keeps running.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/Kiriketsuki/deva-code/main/scripts/install.sh | sh
   ```

   Pass `DEVA_VERSION=<version>` before `sh` to pin a specific release.

3. Update `$DEVA_HOME/service.env` without erasing existing entries.

   ```sh
   mkdir -p "$DEVA_HOME"
   if [ -f "$DEVA_HOME/service.env" ]; then
     cp -a "$DEVA_HOME/service.env" "$DEVA_HOME/service.env.bak"
     chmod 600 "$DEVA_HOME/service.env.bak"
   fi
   touch "$DEVA_HOME/service.env"
   chmod 600 "$DEVA_HOME/service.env"
   ```

   Edit `$DEVA_HOME/service.env` to keep existing entries and set `DEVA_LAN=true` and `DEVA_PORT=3783`.
   If only loopback or an outbound tunnel reaches this server, keep `DEVA_LAN=false`.
   If the old unit accepted public addresses directly, set `DEVA_HOST` instead of `DEVA_LAN=true`.
   If the old setup used them, add `DEVA_TAILSCALE_SERVE`, `DEVA_CLOUDFLARE_TUNNEL`, `DEVA_CLOUDFLARE_TUNNEL_TOKEN`, or `DEVA_CLOUDFLARE_TUNNEL_URL`.
   Verify key names without printing secret values:

   ```sh
   cut -d= -f1 "$DEVA_HOME/service.env"
   ```

4. Stop and disable the old AppImage user unit.

   ```sh
   systemctl --user disable --now <old-unit>.service
   ```

5. Back up the stopped database into an owner-only folder.

   ```sh
   mkdir -p "$DEVA_HOME/backups/pre-move"
   chmod 700 "$DEVA_HOME/backups" "$DEVA_HOME/backups/pre-move"
   cp -a "$DEVA_HOME/userdata"/statev2.sqlite* "$DEVA_HOME/backups/pre-move/"
   ```

   This copy lets you return to an older AppImage if a later release upgrades the database schema.

6. Install and start the managed boot service.

   ```sh
   ~/.local/bin/deva service install
   ```

   The command reads exported `DEVA_HOME`, reuses the unpacked release, checks database compatibility, enables linger, and starts `devacode.service`.

7. If the installer printed a `PATH` reminder, add `~/.local/bin` to your shell profile `PATH`.

## Verify the move

1. Confirm that the boot service is active.

   ```sh
   ~/.local/bin/deva service status
   systemctl --user is-active devacode.service
   ```

2. Wait for the server to listen and check the environment descriptor.

   ```sh
   curl -fsS --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:3783/.well-known/t3/environment
   ```

   The unit uses `Type=simple`, so systemd reports `active` before the server finishes binding its port.
   Verify that `environmentId` matches the old server, `serverVersion` matches the installed release, and `capabilities.serverSelfUpdate` equals `"boot-service"`.

3. When using `DEVA_LAN=true` or `DEVA_HOST`, check the listening socket.

   ```sh
   ss -tlnp | grep 3783
   ```

4. Open a paired phone and confirm it connects without pairing again.

   If this machine uses a managed relay tunnel, wait up to two minutes for the new tunnel address to settle.

5. Confirm that your existing projects, threads, peer machine links, and provider tools work.

6. Confirm remote update support on the phone.

   The `"boot-service"` value in step 2 proves that the host supports remote updates.
   On a phone session with the `environment:maintain` permission, open **Settings -> Environments** and tap **Check for updates**.
   If you installed the newest release, expect **You are up to date.**

## How remote updates work after the move

Open **Settings -> Environments** on a paired client with the `environment:maintain` permission and tap **Check for updates**.
When a newer release exists, the client shows **Update to `<version>`** for this machine.
Tapping it downloads and verifies the release archive, checks database compatibility, and signals the service launcher.

The launcher backs up `statev2.sqlite`, stops the running server, and starts the new version on trial for up to 30 minutes.
Once the new server finishes startup and binds its port, the launcher commits the version and deletes the backup.
It then updates `devacode.service` and `~/.local/bin/deva` to the new release.

If the backup fails, the new server exits, or startup times out, the launcher stops the trial.
It then restores the database backup, retains a copy, and restarts the previous version.

## Way back to the AppImage service

Run these steps from SSH or a local terminal outside Deva Code.
If your host uses a non-default data folder, export the same `DEVA_HOME` value.

You can return directly to the old AppImage only while it supports the `databaseMigration` level in `statev2.sqlite`.
If a newer release raised `databaseMigration`, prefer updating the AppImage to a release that supports that migration level.
That keeps every thread and pairing created after the move.

Restoring the pre-move database backup discards every thread, message, and pairing created after the move.
Move the live database files aside rather than deleting them so you keep a recoverable copy.

1. Stop and remove the managed boot service.

   ```sh
   export DEVA_HOME="${DEVA_HOME:-$HOME/.deva-code}"
   ~/.local/bin/deva service uninstall
   ```

   This disables and deletes `devacode.service` while keeping `$DEVA_HOME/userdata` intact.

2. If a newer release raised `databaseMigration` and you choose backup restore, move live files aside first.

   ```sh
   POST_DIR="$DEVA_HOME/backups/post-move-$(date +%Y%m%d%H%M%S)"
   mkdir -p "$POST_DIR"
   chmod 700 "$DEVA_HOME/backups" "$POST_DIR"
   mv "$DEVA_HOME/userdata"/statev2.sqlite* "$POST_DIR/"
   cp -a "$DEVA_HOME/backups/pre-move"/statev2.sqlite* "$DEVA_HOME/userdata/"
   ```

3. Enable and start the old AppImage user service.

   ```sh
   systemctl --user enable --now <old-unit>.service
   ```

4. Wait for the restored server and check `/.well-known/t3/environment` and your paired phone.

   ```sh
   curl -fsS --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:3783/.well-known/t3/environment
   ```
