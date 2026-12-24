# Deva Code Docs

## Guides

- [Development and Build Prerequisites](./development.md): Local checkout, dev runners, `vp run check`, reusable dev credentials, and desktop installer prerequisites.
- [Remote Access and Troubleshooting](./remote-access.md): Self-hosted relay, Tailscale, Cloudflare Tunnel, mobile pairing, peer links, and troubleshooting steps.
- [Move a Linux AppImage Service to the Boot Service](./boot-service-migration.md): Move a custom Linux AppImage user unit to the managed `deva` boot service for remote updates.
- [Deva Connect Relay](../infra/relay/README.md): Docker Compose and standalone Node relay server setup.

## Internals

- [01 · Architecture](./internals/01_architecture.md)
- [02 · Effect services](./internals/02_effect-services.md)
- [03 · Providers](./internals/03_providers.md)
- [04 · Environment auth](./internals/04_environment-auth.md)
- [05 · Remote environments](./internals/05_remote.md)
- [09 · Connection runtime](./internals/09_connection-runtime.md)
- [10 · Web UI](./internals/10_web-ui.md)
- [14 · Translating the UI (i18n)](./internals/14_i18n.md)
- [15 · Testing](./internals/15_testing.md)
- [16 · Performance regression checks](./internals/16_performance-regressions.md)
