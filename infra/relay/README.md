# Deva Connect Relay

Self-hosted relay and Cloudflare Worker service for Deva Connect.

The relay supports two deployment modes with identical wire compatibility across Desktop, Web, Mobile, and CLI clients:

1. **Self-hosted VPS / Docker / Node (`src/nodeServer.ts`)** — Zero Clerk, zero Cloudflare Workers/Durable Objects required. Uses file-backed embedded PGlite by default (or Postgres via `DATABASE_URL`) and signs/verifies bearer tokens with an auto-generated HS256 secret (`--mint-token` or `RELAY_AUTH_SECRET`).
2. **Cloudflare Worker (`src/worker.ts`)** — Optional Alchemy-managed Worker deployment (`pnpm plan` / `pnpm deploy`).

---

## Self-Hosted Quick Start (Docker Compose)

1. Point a domain (for example `https://relay.example.com`) at port `8787` using Caddy, nginx, or a standalone Cloudflare Tunnel.
2. Start the relay:

```bash
cd infra/relay
RELAY_ISSUER="https://relay.example.com" docker compose up -d --build
```

3. Mint a bearer JWT for your account:

```bash
docker compose exec deva-relay node infra/relay/src/nodeServer.ts --mint-token --sub me --email me@example.com
```

4. Connect each surface with zero Clerk login:
   - **Web / Desktop:** **Settings → Access → Self-hosted relay**, enter the relay URL and minted token, click **Connect**.
   - **Mobile:** **Settings → Environments → Self-hosted relay**, enter the relay URL and minted token, tap **Connect**.
   - **CLI / Headless Host:**
     ```bash
     t3 connect link --publish-only --relay-url https://relay.example.com --token <jwt>
     ```

---

## Running Directly with Node 24+

```bash
RELAY_DATA_DIR=./data PORT=8787 RELAY_ISSUER=https://relay.example.com node infra/relay/src/nodeServer.ts
```

Or mint a token without binding the HTTP port:

```bash
node infra/relay/src/nodeServer.ts --mint-token --sub alice --data-dir ./data
```

---

## Environment Variables (Self-Hosted Node)

| Variable                                                                        | Default                                          | Purpose                                                                                                                        |
| ------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `HOST`                                                                          | `0.0.0.0`                                        | Listen address                                                                                                                 |
| `PORT`                                                                          | `8787`                                           | Listen port                                                                                                                    |
| `RELAY_DATA_DIR`                                                                | `./data`                                         | Stores PGlite data (`pgdata`), `mint-key.json`, `auth-secret`, and `hook-inbox.json`                                           |
| `RELAY_ISSUER`                                                                  | `http://<host>:<port>`                           | Public HTTPS base URL recorded as JWT `aud` for host link proofs                                                               |
| `RELAY_AUTH_SECRET`                                                             | Auto-generated in `<RELAY_DATA_DIR>/auth-secret` | HMAC-SHA256 secret used for signing/verifying client JWTs                                                                      |
| `RELAY_AUDIENCE`                                                                | `deva-relay`                                     | Expected JWT audience (`aud`) claim                                                                                            |
| `RELAY_STATIC_TOKENS`                                                           | Unset                                            | Optional comma-separated `userId:token` or `userId:email:token` entries                                                        |
| `DATABASE_URL`                                                                  | Unset                                            | Optional external PostgreSQL connection string (uses embedded PGlite when unset)                                               |
| `DEFAULT_MAX_TUNNELS`                                                           | `10`                                             | Default per-user managed tunnel limit when Cloudflare REST provisioning is enabled                                             |
| `CF_API_TOKEN`, `CF_ACCOUNT_ID`, `CF_ZONE_ID`, `CF_BASE_DOMAIN`, `CF_NAMESPACE` | Unset                                            | Optional Cloudflare v4 REST API config for issuing managed host tunnels (`--publish-only` is not needed when all five are set) |

---

## Tests

```bash
vp test run infra/relay/src/auth/SelfHostedIdentityProvider.test.ts infra/relay/src/nodeServer.test.ts
vp test run infra/relay/stories/
```
