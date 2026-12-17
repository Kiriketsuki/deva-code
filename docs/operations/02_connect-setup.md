# Remote & Multi-Machine Setup (Deva Connect)

Deva Code supports three ways to connect multiple computers and mobile devices remotely without relying on hosted proprietary accounts:

1. **Tailscale (`$0`)** — Direct peer-to-peer tailnet HTTPS (`tailscale serve`).
2. **Standalone Cloudflare Tunnel (`$0`)** — Built into the Deva server (`cloudflared`) with Quick (`trycloudflare.com`) or Named (`TUNNEL_TOKEN`) modes, zero relay needed.
3. **Self-Hosted VPS Relay (`$0–$5/mo`)** — Host discovery, environment switching across machines, and mobile live status hosted on your own server (`infra/relay`), with optional Cloudflare managed tunnel provisioning.

---

## 1. Tailscale (`$0`, peer-to-peer)

1. Sign into Tailscale on your host machine and on any client laptop or phone.
2. Open **Settings → Access → Tailscale HTTPS** in the desktop app (or run `tailscale serve --bg http://127.0.0.1:<port>` on Linux/Windows/macOS servers).
3. Copy the HTTPS pairing link and open it in Deva Code on your other desktop or phone.

---

## 2. Standalone Cloudflare Tunnel (`$0`, no VPS)

Runs `cloudflared` directly inside the Deva backend and exposes a direct HTTPS pairing endpoint.

### Desktop App

Open **Settings → Access → Cloudflare Tunnel**:

- **Quick (`$0`)**: Instant random `https://<random>.trycloudflare.com` URL on every restart (zero Cloudflare account setup).
- **Named**: Paste your Cloudflare Zero Trust tunnel token (`TUNNEL_TOKEN`) and configured public HTTPS URL (e.g. `https://deva.example.com`), then click **Apply & restart**.

### CLI / Headless Server

Quick ephemeral URL:

```bash
t3 serve --cloudflare-tunnel quick
```

Named stable domain:

```bash
t3 serve \
  --cloudflare-tunnel token \
  --cloudflare-tunnel-token "$CLOUDFLARE_TUNNEL_TOKEN" \
  --cloudflare-tunnel-url https://deva.example.com
```

Wait until a Tailscale/Cloudflare tunnel is running, then mint a pairing link for mobile/desktop:

```bash
t3 pair --cloudflare-tunnel
```

---

## 3. Self-Hosted VPS Relay (`infra/relay`, zero Clerk)

Use a self-hosted relay when you want multi-machine discovery from any network, publish-only Tailscale/Cloudflare host registration, or mobile remote wake-up without Clerk.

See [infra/relay/README.md](../../infra/relay/README.md) for Docker Compose and Node setup.

### Host Machine Setup

1. Authenticate with the relay using your minted token (works with `--publish-only` alongside Tailscale/standalone Cloudflare Tunnel, or managed tunnels if the relay has `CF_*` configured):
   ```bash
   t3 connect link --publish-only --relay-url https://relay.example.com --token "<jwt>"
   ```
2. Start the server (`t3 serve` or `t3 up`).

### Desktop / Web / Mobile Client Setup

- **Desktop / Web:** **Settings → Access → Self-hosted relay** → enter your Relay URL (`https://relay.example.com`) and minted token → click **Connect**.
- **Mobile:** **Settings → Environments → Self-hosted relay** → enter your Relay URL and minted token → tap **Connect**.

You can also pre-configure clients at build time with `VITE_DEVA_RELAY_URL` / `VITE_DEVA_RELAY_TOKEN` (web) or `EXPO_PUBLIC_DEVA_RELAY_URL` / `EXPO_PUBLIC_DEVA_RELAY_TOKEN` (mobile).
