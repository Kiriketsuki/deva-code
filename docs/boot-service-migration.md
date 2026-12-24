# Move a Linux AppImage Service to the Boot Service

Use this guide on a Linux host that runs the Deva Code AppImage from a custom systemd user unit.

A custom AppImage unit runs the server without the managed service launcher.
Mobile and web clients then hide the remote update button because the server does not advertise the `boot-service` capability.
Moving to the `deva` boot service keeps your data and lets paired devices update the server remotely.

If you use the desktop window on that machine instead of a headless user service, keep running the AppImage directly.

## What stays the same

- **Data folder:** Both setups use `~/.deva-code` by default (`DEVA_HOME` overrides both) with state in `userdata/statev2.sqlite`.
- **Port:** Both setups default to port `3783`, and `DEVA_PORT` pins a custom port.
- **Environment identity:** The boot service reuses `userdata/environment-id`, so clients keep recognizing the same machine.
- **Paired clients and peer links:** Sessions, peer machine links, relay credentials, and keys live in `statev2.sqlite` and `userdata/secrets/`.
  Paired phones reconnect without pairing again.
- **GitHub login:** The server uses the same order: saved Settings token, `GH_TOKEN` or `GITHUB_TOKEN`, then `gh auth token`.

## What changes

- **Managed systemd unit:** `deva service install` writes `~/.config/systemd/user/devacode.service`.
  That unit runs `deva __service-launcher`, which supervises `deva serve`.
- **Loopback bind default:** A fresh `deva service install` writes `DEVA_LAN=false` into `~/.deva-code/service.env` when neither `DEVA_LAN` nor `DEVA_HOST` exists.
  With `DEVA_LAN=false`, the server listens on `127.0.0.1` only.
  If remote clients connect directly, set `DEVA_LAN=true` for private networks (LAN and tailnet) or set `DEVA_HOST` before starting.
- **Desktop-only files:** The boot service ignores `userdata/desktop-settings.json` and Electron `safeStorage` files such as `userdata/cloudflare-tunnel-token.enc`.
  Move any custom bind, port, Tailscale Serve, or named Cloudflare Tunnel settings into `~/.deva-code/service.env`.
- **Environment variables and `PATH`:** The unit sets `DEVA_HOME` and `DEVA_BOOT_SERVICE_UNIT` and inherits the systemd user manager environment.
  At startup, `deva serve` reads your login shell for `PATH`, `__MISE_DIFF`, `FNM_MULTISHELL_PATH`, `JAVA_HOME`, and `DEVA_FEATURE_FLAGS`.
  Keep `claude`, `codex`, `gh`, and `node` on your login shell `PATH`, or add a systemd user drop-in.
  Put other custom variables such as `GH_CONFIG_DIR` or proxy variables in `~/.deva-code/service.env`.
  The launcher ignores `PATH`, `DEVA_HOME`, `DEVA_BOOT_SERVICE_UNIT`, and `DEVA_SERVICE_LAUNCHER_CONTEXT` inside `service.env`.
- **Log file:** The boot service appends logs to `~/.deva-code/userdata/logs/boot-service.log` and rotates the file at 10 MiB.

## Before you move

- Confirm that the systemd user manager works and linger is active:

  ```sh
  systemctl --user is-system-running || systemctl --user status
  loginctl show-user "$USER" -p Linger
  ```

- Inspect your current AppImage unit for any custom port, bind host, `DEVA_HOME`, or environment variables:

  ```sh
  systemctl --user cat <old-unit>.service
  ```

- Check that your login shell finds every provider tool you use.
  Use your own login shell instead of `bash` where needed:

  ```sh
  bash -ilc 'command -v claude codex gh node'
  ```

- Record the current `environmentId` and `databaseMigration` from the running server:

  ```sh
  curl -fsS http://127.0.0.1:3783/.well-known/t3/environment
  ```

- Never run both services at once on one data folder.
  Both lock `userdata/server-owner.sqlite`, so the second server exits with code `78`.

## Move steps

1. Install the `deva` CLI while the old service keeps running.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/Kiriketsuki/deva-code/main/scripts/install.sh | sh
   ```

   Pass `DEVA_VERSION=<version>` before `sh` if you want to pin a specific release.

2. Write `~/.deva-code/service.env` with your bind, port, and custom environment variables.

   ```sh
   cat > ~/.deva-code/service.env << 'EOF'
   DEVA_LAN=true
   DEVA_PORT=3783
   EOF
   ```

   Keep `DEVA_LAN=false` if only loopback or an outbound tunnel reaches this server.
   If the old setup used them, add `DEVA_TAILSCALE_SERVE`, `DEVA_CLOUDFLARE_TUNNEL`, `DEVA_CLOUDFLARE_TUNNEL_TOKEN`, or `DEVA_CLOUDFLARE_TUNNEL_URL` here.

3. Stop and disable the old AppImage user unit.

   ```sh
   systemctl --user disable --now <old-unit>.service
   ```

4. Back up the stopped database before starting the new service.

   ```sh
   mkdir -p ~/.deva-code/backups/pre-move
   cp -a ~/.deva-code/userdata/statev2.sqlite* ~/.deva-code/backups/pre-move/
   ```

   This copy lets you return to an older AppImage if a later release upgrades the database schema.

5. Install and start the managed boot service.

   ```sh
   ~/.local/bin/deva service install
   ```

   The command reuses the release unpacked in step 1, checks database compatibility, enables linger, and starts `devacode.service`.

6. If the installer printed a `PATH` reminder, add `~/.local/bin` to your shell profile `PATH`.

## Verify the move

1. Confirm that the boot service is active.

   ```sh
   ~/.local/bin/deva service status
   systemctl --user is-active devacode.service
   ```

2. Check the environment descriptor on the server port.

   ```sh
   curl -fsS http://127.0.0.1:3783/.well-known/t3/environment
   ```

   Verify that `environmentId` matches the old server, `serverVersion` matches the installed release, and `capabilities.serverSelfUpdate` equals `"boot-service"`.

3. When using `DEVA_LAN=true` or `DEVA_HOST`, check the listening socket.

   ```sh
   ss -tlnp | grep 3783
   ```

4. Open a paired mobile or web client and confirm it connects without pairing again.

   If this machine uses a managed relay tunnel, wait up to two minutes for the new tunnel address to settle.

5. Confirm that your existing projects, threads, peer machine links, and provider tools work.

6. Open **Settings -> Environments** on the client and check that remote updates are available for this machine.

## How remote updates work after the move

When a newer release exists, a paired client shows **Update to `<version>`** for this machine.
Tapping it downloads and verifies the release archive, checks database compatibility, and signals the service launcher.

The launcher backs up `statev2.sqlite`, stops the running server, and starts the new version on trial for up to 30 minutes.
Once the new server finishes startup and binds its port, the launcher commits the version and deletes the backup.
It then updates `devacode.service` and `~/.local/bin/deva` to the new release.

If the backup fails, the new server exits, or startup times out, the launcher stops the trial.
It then restores the database backup and restarts the previous version.

## Way back to the AppImage service

You can return directly to the old AppImage only while it supports the `databaseMigration` level in `statev2.sqlite`.
If a newer release raised `databaseMigration`, the older AppImage refuses to open that database.
Restore your pre-move database backup or update the AppImage to a matching version before starting the old unit.

1. Stop and remove the managed boot service.

   ```sh
   ~/.local/bin/deva service uninstall
   ```

   This disables and deletes `devacode.service` while keeping `~/.deva-code/userdata` intact.

2. If a newer release raised `databaseMigration`, remove `userdata/statev2.sqlite*` and copy your backup files into `userdata/`.

3. Enable and start the old AppImage user service.

   ```sh
   systemctl --user enable --now <old-unit>.service
   ```

4. Check `/.well-known/t3/environment` and confirm that your paired client connects to the restored server.
