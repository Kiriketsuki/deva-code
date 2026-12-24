# Remote Access and Troubleshooting

Deva Code supports multi-machine work and mobile access across three remote transports:

1. **Self-hosted relay ([`infra/relay`](../infra/relay/README.md))**. Run the relay on your VPS with Docker or Node 24+, or as a Cloudflare Worker. Use `--mint-token` to create bearer JWTs and connect hosts and phones without Clerk.
2. **Cloudflare Tunnel (`cloudflared`)**. Expose a host over outbound HTTPS connections with `--publish-only` or a managed tunnel.
3. **Tailscale and direct peer links**. Connect over a tailnet or LAN with `vp run dev --share`, Tailscale routes, or desktop SSH and peer links. Servers can then coordinate work across machines.

For a direct connection, use the address and port in the host's pairing URL. Deva Code defaults to port `3783`. If you changed the port or Deva Code selected another available port, update any saved address or manual tunnel target.

See [05_remote.md](./internals/05_remote.md) and [04_environment-auth.md](./internals/04_environment-auth.md) for protocol and auth details.

## Troubleshooting

A remote connection passes through four stages:

1. **This device** reaches the relay or direct host address.
2. **The relay** verifies your bearer token and host link.
3. **The host's tunnel** forwards the request to the host.
4. **Deva Code on the host** answers.

Open **Settings -> Environments**, pick the environment, and check **Details** to see which stage failed. On the host, run `deva connect status` or inspect **Settings -> Access**.

### The host's tunnel is offline

The relay could not reach the host's tunnel. The host may be asleep or offline, Deva Code may have stopped, or a firewall may block outbound port 7844.

1. Confirm the host is awake and running Deva Code.
2. Run `deva connect status` on the host.
3. If the tunnel credentials expired or rotated, re-link the host (`deva connect link`) and restart the server.

### Port 7844 is blocked on the host

`cloudflared` connects outbound to Cloudflare on **TCP and UDP port 7844** (ordinary HTTPS still works when 7844 is blocked).

- **Tailscale exit node:** Run `tailscale set --exit-node=` on the host or allow outbound 7844 on the exit node.
- **Corporate VPN or firewall:** Allow outbound TCP/UDP 7844, or add a direct Tailscale or LAN route.

### The tunnel works but Deva Code does not answer

The tunnel works, but the local Deva Code server did not respond on `127.0.0.1`. Check whether the server crashed, still needs time to start, changed ports, or uses a non-loopback address through `DEVA_HOST`.

Restart Deva Code on the host (`deva service restart` for a background service) and run `deva connect status`.

### The relay address does not resolve or answer

The configured relay or tunnel address failed DNS, TLS, connection, or timed out.

1. Confirm the host and relay are online and run `deva connect status`.
2. Check DNS, VPN, or proxy settings (wait for stale DNS caches to expire).
3. If the host link changed, toggle the relay connection off and on in **Settings -> Access**, or run `deva connect link` and restart the server.

### This device cannot reach the relay

The failure happens between the client device and the relay:

1. Check for captive portals or offline Wi-Fi.
2. Temporarily disable VPNs, firewalls, or DNS filters (on iPhone, test turning off Wi-Fi **Connectivity Assist**).
3. Switch networks or connect over a direct Tailscale route.

### Sign-in, account, or link problems

- **Token or account mismatch:** Verify the bearer JWT minted for your user/email matches on both host and client.
- **Relay disabled on host:** Enable relay access in **Settings -> Access** or run `deva connect`.
- **Link not yet applied:** Restart Deva Code on the host (`deva service restart` or restart the desktop app).
- **Expired session:** Reconnect with a fresh minted token or pair again.
- **Waiting for device approval:** Approve the displayed code from an existing device or run `deva auth connect-device approve <code>` on the host.

### The clock is off

Signed proofs and bearer JWTs require an accurate system clock. Turn on automatic date and time on both the host and client device, then retry.

### The host runs an older Deva Code

Update Deva Code on the host machine to match the client wire version.
If a Linux host runs the AppImage from a custom systemd unit, follow [Move a Linux AppImage Service to the Boot Service](./boot-service-migration.md).

### Relay returned an error

| Error                                            | Fix                                                                                                                  |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `environment_link_limit_exceeded` / tunnel limit | Remove an unused linked host or raise `DEFAULT_MAX_TUNNELS` on your self-hosted relay, then restart.                 |
| `auth_invalid` / `invalid_bearer`                | Mint a new token with `--mint-token` or re-link the host, then restart the server.                                   |
| Expired or invalid link proof                    | Sync system clocks on both machines, update Deva Code, and restart.                                                  |
| HTTP 403 (unrecognized)                          | Approve pending devices if approval is enabled. Otherwise check proxies, reverse proxy headers, or Cloudflare rules. |
| HTTP 408, 429, or 5xx                            | Temporary error. Retry shortly or inspect relay logs.                                                                |
