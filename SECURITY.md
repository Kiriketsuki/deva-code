# Security

Report security vulnerabilities through GitHub Security Advisories or issues on `Kiriketsuki/deva-code`.

This document defines whom Deva Code trusts with what, which boundaries a valid security finding crosses, and what behavior is intentional. See [04_environment-auth.md](docs/internals/04_environment-auth.md), [05_remote.md](docs/internals/05_remote.md), and [remote-access.md](docs/remote-access.md) before auditing or triaging reports in those areas.

## Trust Model Summary

An environment is a Deva Code server running as an OS user. It intentionally runs agents and terminals with that user's OS privileges. Clients get authority by pairing or token exchange, which issues a scoped session. A full-scope session equals a shell as the server's OS user (`terminal:operate` opens a PTY, and `orchestration:operate` starts full-access agents). Security focuses on who gets a session, what each grant can reach, and whether revocations and ceilings hold.

## Principals

| Principal                                                                                         | How it enters                                   | Allowed capabilities                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unauthenticated caller                                                                            | Network                                         | Read the environment descriptor, redeem a one-time pairing credential, or run OAuth flows. Nothing else.                                                                                           |
| Full-scope client (desktop, paired browser/phone, `deva auth session issue`, relay-linked device) | Pairing, token exchange, relay mint             | Everything the server's OS user can do (default grant).                                                                                                                                            |
| Narrow client                                                                                     | Pairing link with explicit scopes               | Only the RPCs and routes its granted scopes permit. Cannot widen its grant.                                                                                                                        |
| MCP client (`mcp-client`)                                                                         | OAuth on `/mcp`                                 | Only `/mcp`, within a read-only grant or a runtime-mode ceiling.                                                                                                                                   |
| Linked environment (peer link)                                                                    | OAuth client `t3code-peer-link`                 | Carries `linkOrigin` and never exceeds paired access. Only a local user of the receiving environment can adopt a moved thread.                                                                     |
| Agent run by Deva Code                                                                            | Thread runtime mode and thread credential       | Within thread runtime mode, managed policy, and per-tool MCP access rules.                                                                                                                         |
| Signed asset URL                                                                                  | Minted with `filesystem:read`                   | Single file, bound by device and inode identity until expiry.                                                                                                                                      |
| Webhook sender                                                                                    | Task webhook URL (plus optional signing secret) | Triggers that single task run. Request input stays untrusted beyond signature validation.                                                                                                          |
| Self-hosted / Cloudflare relay                                                                    | Environment link                                | Trusted broker for mint requests. Never holds environment session tokens. With `requireConnectDeviceApproval` enabled, new device keys also require approval from a client holding `access:write`. |
| Host enrollment request                                                                           | `deva connect --for`, signed by environment key | Files, polls, and cancels its own request. Becomes linked only after an approved user accepts its exact key.                                                                                       |
| Managed policy                                                                                    | Admin policy file read at startup               | Enforces global ceilings and locks across clients.                                                                                                                                                 |
| Preview pages, HTML renders, file previews, agent output                                          | Rendered by clients                             | Untrusted content. Isolated from app-origin script execution, preload APIs, and Electron IPC.                                                                                                      |

## Security Boundaries

1. **Unauthenticated session grant:** Any route or socket granting access without a valid credential, or a pairing credential redeemable more than once.
2. **Scope escalation:** An RPC, HTTP route, or MCP tool running without its declared scope. Also a pairing or token exchange that widens a grant, or a read-only MCP grant that calls a write tool.
3. **Mode or policy escalation:** An agent, MCP client, or peer link acting above its runtime-mode ceiling, `linkOrigin`, `T3-Mode-Limit`, or managed policy.
4. **Failed revocation:** A revoked session, device key, pairing link, or peer link that continues to authorize requests. Two cases are intentional. Signed asset URLs remain valid until expiry. A relay isolate can cache an accepted environment credential for up to 30 seconds.
5. **Credential leakage:** Session tokens or signing keys written to logs, traces, the relay, query strings (outside short-lived tickets), or error output. Also tokens sent over plain HTTP to unverified hosts.
6. **Impersonation and egress (SSRF):** Another process or relay impersonating an environment, or endpoint discovery, previews, or webhooks reaching unintended internal hosts.
7. **Client-side script execution:** Untrusted content running scripts in the web origin, desktop renderer, or reaching preload/IPC.
8. **Workspace path escapes:** Filesystem writes escaping workspace path guards (`filesystem:read` intentionally covers the OS user's readable paths).

## Intentional Behavior (Non-Vulnerabilities)

- Full-scope or `terminal:operate` / `orchestration:operate` sessions already confer OS-user shell access. Boundaries stop only at separate device keys, name-guarded secret references, managed-policy locks, and post-revocation access.
- Plain HTTP on a LAN or tailnet is an explicit user transport choice. `deva serve` warns before binding a non-loopback HTTP address.
- `access-control-allow-origin: *` on environment APIs carries no cookie risk because authentication uses bearer headers.
- External images/media inside rendered Markdown and preview tabs load directly from their referenced host, so use only trusted hosts when confidentiality matters. Requests must never attach environment credentials or leak environment identity.
- A compromised relay signing key can mint for linked environments. Enable device approval to mitigate relay-side key exposure.
- `DEVA_DEV_AUTH_TOKEN` and dev startup URLs apply only to local development servers. Production builds ignore them.
- Local user configuration (launch args, provider env vars, binaries, custom desktop frontend builds explicitly chosen in the menu) belongs to the OS user account. Deva Code trusts it as user intent.

## GitHub Login of an Agent

A person can choose a GitHub login for a repository in Settings, Source control. The switch "GitHub login of the project" on each provider instance decides if its processes get that login in `GH_TOKEN` and `GITHUB_TOKEN`. The switch is on for Claude, Codex, Antigravity, OpenCode and Pi. It is off for DeepSeek Harness, ACP Registry agents and local ACP agents, because their models run at an outside company.

| Provider instance                                     | With a chosen login                    | Without a chosen login                 |
| ----------------------------------------------------- | -------------------------------------- | -------------------------------------- |
| Switch on                                             | `GH_TOKEN` holds the token             | The variables of the server, if any    |
| Switch off                                            | The fixed text `withheld-by-deva-code` | The fixed text `withheld-by-deva-code` |
| Switch off, with its own `GH_TOKEN` or `GITHUB_TOKEN` | The own value                          | The own value                          |

- The second row holds for each process that Deva Code starts for the instance. These are sessions, history imports, titles, probes, sign-in, installs, updates, and the terminals that an agent asks for. It also holds for `${GH_TOKEN}` and `${GITHUB_TOKEN}` in the settings of an MCP server.
- To give an instance less access than the switch does, set a token with few rights as a variable of that instance. With one own variable and the switch off, the other name holds no value.
- With the switch on, an own variable replaces only the same name of the server. The chosen login then stays out.
- If `gh` fails to read a chosen login, the process gets the last good token of that login from memory. With no such token, both variables hold the fixed text, and the thread shows a notice. In that case, the process does not fall back to the active login of the machine or to the host default.
- When a settings read fails or the GitHub settings block is invalid, the GitHub driver hands out no token from memory. For a `github.com` or `*.ghe.com` checkout, or an unreadable repository, both variables hold the fixed text and the thread shows a notice. That changes only if the last good read of the driver chose no login for any such repository.
- Before any good driver read since startup, a failed settings read or invalid GitHub block gives those checkouts the fixed text and notice. That holds even if the unreadable settings choose no login.
- A person can choose a login for any `github.com` or `*.ghe.com` repository. If one exists and the server cannot read the repository of a checkout, both variables hold the fixed text too. A folder without a repository or without such a remote keeps the variables of the server. A GitHub host that a person turned off in Settings does the same.
- A malformed settings file currently falls back to default settings with no chosen logins. The process then keeps the variables of the server with no notice. Issue #412 holds this work.
- Only a turn that reads GitHub settings updates the memory of the GitHub driver. Suppose a turn saw no chosen login, a person then saves a login in Settings, and the next driver read fails. The process then keeps the variables of the server. Issue #412 holds this work too.
- The driver recognizes `github.com-name` aliases and dotless SSH host aliases that contain `github`. Another custom SSH host alias, such as `work:owner/repo`, does not match a chosen login and keeps the variables of the server. Issue #413 holds this work.
- While a settings read fails, the server cannot read an own `GH_TOKEN`, an own `GITHUB_TOKEN`, or the switch of an instance. A checkout that gets the fixed text replaces those variables and shows the notice until settings are readable again.
- A saved token in Settings outranks a chosen login, and the server does not hand it to an agent. With a saved token, the agent keeps the variables of the server. Issue #392 holds this work.
- A change of the switch ends the running sessions of the instance.
- The managed Codex and Antigravity runtimes serve several instances. A version check of such a runtime gets no token in any case.
- An update through a package manager gets the variables of the instance, its own token included. `agy update` gets them too. The own updater of each other tool gets no token of the instance. With the switch off and an own token, both names hold no value there.
- An install of an ACP Registry package from Settings starts without both variables. An install at the start of a session gets the variables of the instance.
- This stops an accident, such as an agent that prints its environment. It does not stop an intent. An agent runs as the OS user, so it can still ask `gh`, `git`, or the key store of the system for a login.
- The rule covers the processes that Deva Code starts. A first-party agent that starts an outside tool in its own shell passes its own variables on, the token included.
- A shell that reads the profile of the user can set the real token again, for example from an `export GH_TOKEN` line. Deva Code cannot prevent that.
- Only these two names are withheld. A provider inherits each other variable of the server, such as `GH_ENTERPRISE_TOKEN` or the token of another forge. Deva Code never adds one of those itself.
- The pull request tools and the merge tools of the server use their own login, not the environment of the agent.
- A live Claude process with background work keeps the login that it started with. If a person removes or changes the chosen login, the next process follows it after that work ends.

## Live Credentials in Agent Tool Calls

The server reads each text in a Deva Code tool call of an agent before the tool runs. If a text holds a live credential, the server refuses the call. The server then sends, stores and starts nothing. The error names the kind and the field, and never the value.

| What                                                                                                                                                                  | Result                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| GitHub `ghp_`                                                                                                                                                         | Refused when the checksum fits                                |
| GitHub `gho_`, `ghu_`, `ghs_`, `ghr_` and npm                                                                                                                         | Refused when the checksum fits, or when the text looks random |
| GitHub `github_pat_`, long `ghr_` and installation tokens. Keys of Anthropic, OpenAI, OpenRouter, Groq, xAI, Hugging Face, Perplexity, Replicate, Linear and SendGrid | Refused when the exact form fits and the text looks random    |
| Slack `xoxb-` and `xoxp-` tokens, live Stripe keys, AWS key ids, an AWS secret key next to its name                                                                   | The same                                                      |
| Google keys, JSON Web Tokens, Stripe test keys                                                                                                                        | Passed. These forms are often public or expired               |
| Samples, masked values and token patterns                                                                                                                             | Passed                                                        |

- The check covers each Deva Code tool, each caller and each call to a linked machine. An outside MCP client gets the same result. The one exception is the field `value` of `request_secret`, which takes a secret on purpose.
- A message that a person types stays allowed.
- This stops an accident, not an intent. An agent that splits or encodes a value passes the check.
- The check reads the parameters of a call only. The result of a tool can hold a credential, for example the text of another thread.
- The check does not see a shell command. An agent can still put a token into the text of a `gh` command, for example for an issue or a comment.
- The check does not see a private key block. It cannot yet tell a key from other text near a key header. Issue #394 holds this work.
- The check does not see a tool of another MCP server, the output of a command, a file, or a password with no known form.
- The provider of the calling agent already has the text, and the history of the calling thread keeps the refused call. Replace a credential that an agent put into a call.

## Where Enforcement Lives

- Auth, pairing, token exchange, DPoP: [`apps/server/src/auth/http.ts`](apps/server/src/auth/http.ts), [`apps/server/src/auth/EnvironmentAuth.ts`](apps/server/src/auth/EnvironmentAuth.ts), [`apps/server/src/auth/dpop.ts`](apps/server/src/auth/dpop.ts)
- RPC scopes & UI permission gating: [`apps/server/src/auth/RpcAuthorization.ts`](apps/server/src/auth/RpcAuthorization.ts), [`packages/contracts/src/clientRpcPermissions.ts`](packages/contracts/src/clientRpcPermissions.ts)
- MCP auth and tool access: [`apps/server/src/auth/McpOAuth.ts`](apps/server/src/auth/McpOAuth.ts), [`apps/server/src/mcp/McpToolAccess.ts`](apps/server/src/mcp/McpToolAccess.ts), [`apps/server/src/mcp/threadAccess.ts`](apps/server/src/mcp/threadAccess.ts), [`apps/server/src/mcp/linkOrigin.ts`](apps/server/src/mcp/linkOrigin.ts)
- Live credentials in agent tool calls: [`apps/server/src/mcp/credentialGate.ts`](apps/server/src/mcp/credentialGate.ts), with the forms in [`packages/shared/src/credentials.ts`](packages/shared/src/credentials.ts)
- Workspace & asset access: [`apps/server/src/workspace/WorkspaceFileSystem.ts`](apps/server/src/workspace/WorkspaceFileSystem.ts), [`apps/server/src/assets/AssetAccess.ts`](apps/server/src/assets/AssetAccess.ts)
- Managed policy: [`apps/server/src/policy`](apps/server/src/policy)
- Remote links & relay connector: [`apps/server/src/cloud/CloudLink.ts`](apps/server/src/cloud/CloudLink.ts), [`infra/relay/src/environments/EnvironmentConnector.ts`](infra/relay/src/environments/EnvironmentConnector.ts)
- GitHub login of a provider instance: [`apps/server/src/provider/withheldLogin.ts`](apps/server/src/provider/withheldLogin.ts), applied where [`ProviderInstanceRegistry.ts`](apps/server/src/provider/ProviderInstanceRegistry.ts) creates a driver
- Update of the Android app from GitHub: [`GitHubClient.kt`](apps/mobile/modules/t3-app-update/android/src/main/java/expo/modules/t3appupdate/GitHubClient.kt) limits the hosts, and [`UpdateInstaller.kt`](apps/mobile/modules/t3-app-update/android/src/main/java/expo/modules/t3appupdate/UpdateInstaller.kt) checks the file before Android gets it
- Desktop preview isolation: [`apps/desktop/src/preview/WebviewPreferences.ts`](apps/desktop/src/preview/WebviewPreferences.ts)

## Verification Note

Never test PoCs against live user data (`~/.deva-code` or `~/.t3/userdata`). Run against isolated test state or unit/integration layers as described in [AGENTS.md](AGENTS.md#verifying).
