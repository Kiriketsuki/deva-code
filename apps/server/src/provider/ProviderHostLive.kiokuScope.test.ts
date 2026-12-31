// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests use temp directories and git repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@deva/contracts";
import * as ProviderHost from "@deva/provider-core/server/ProviderHost";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import * as KiokuMemoryService from "../memory/KiokuMemoryService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderHostLive from "./ProviderHostLive.ts";
import * as BotProviderHost from "../bots/BotProviderHost.ts";
import * as BotRunAuthority from "../bots/BotRunAuthority.ts";

const git = (cwd: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd, stdio: "ignore", windowsHide: true });

const makeLayer = (input: {
  readonly storeDir: string;
  readonly hostEnvironment: NodeJS.ProcessEnv;
  readonly claudeHome: string;
}) =>
  ProviderHostLive.layer.pipe(
    Layer.provide(Layer.succeed(HostProcess.Environment, input.hostEnvironment)),
    Layer.provideMerge(KiokuMemoryService.layer),
    Layer.provideMerge(
      BackgroundPolicy.layer.pipe(
        Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
      ),
    ),
    Layer.provideMerge(
      ServerSettings.layerTest({
        kiokuMemoryEnabled: true,
        kiokuRepoDir: input.storeDir,
        providerInstances: {
          [ProviderInstanceId.make("claude-aurrigo")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            config: { homePath: input.claudeHome },
          },
          [ProviderInstanceId.make("claude-personal")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            environment: [
              {
                name: "CLAUDE_CONFIG_DIR",
                value: NodePath.join(NodePath.dirname(input.claudeHome), ".claude-personal"),
                sensitive: false,
              },
            ],
          },
        },
      }),
    ),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "deva-kioku-host-scope-test-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

it.effect("R1: the host fills the account signals from the provider instance settings", () =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-host-"));
    try {
      const storeDir = NodePath.join(root, "store");
      const personalWork = NodePath.join(root, "dev", "Personal");
      const checkout = NodePath.join(personalWork, "app");
      const claudeHome = NodePath.join(root, ".claude-aurrigo");
      NodeFS.mkdirSync(NodePath.join(storeDir, "config"), { recursive: true });
      NodeFS.mkdirSync(checkout, { recursive: true });
      git(checkout, ["init", "-q", "-b", "main"]);
      git(checkout, ["remote", "add", "origin", "https://example.com/org/RepoQ.git"]);
      // Personal comes first with a path rule that covers the checkout.
      NodeFS.writeFileSync(
        NodePath.join(storeDir, "config", "accounts.json"),
        JSON.stringify({
          personal: { paths: [personalWork] },
          aurrigo: { config_dirs: [".claude-aurrigo"] },
        }),
      );

      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        for (const account of ["aurrigo", "personal"]) {
          yield* memory.upsertFact({
            type: "project",
            name: `${account} marker fact`,
            body: "b",
            account,
            repo: "RepoQ",
          });
        }
        const host = yield* ProviderHost.ProviderHost;
        const context = host.getKiokuMemoryContext;
        if (context === undefined) return expect.unreachable("the host lacks Kioku context");
        const accountOf = (text: string | undefined) =>
          ["aurrigo", "personal"].filter((account) => text?.includes(`${account} marker fact`));
        const forInstance = (instance: string | undefined, extra = {}) =>
          context({
            cwd: checkout,
            ...(instance === undefined
              ? {}
              : { providerInstanceId: ProviderInstanceId.make(instance) }),
            ...extra,
          });

        // A settings `homePath` names the account, ahead of the personal path rule.
        expect(accountOf(yield* forInstance("claude-aurrigo"))).toEqual(["aurrigo"]);
        // An instance variable beats the host variable. No rule names it, so the path rule applies.
        expect(accountOf(yield* forInstance("claude-personal"))).toEqual(["personal"]);
        // No instance, no signal: the path rule applies.
        expect(accountOf(yield* forInstance(undefined))).toEqual(["personal"]);
        // A Claude default instance inherits the host CLAUDE_CONFIG_DIR. Another driver does not.
        expect(accountOf(yield* forInstance("claudeAgent"))).toEqual(["aurrigo"]);
        expect(accountOf(yield* forInstance("codex"))).toEqual(["personal"]);
        const privateAttempt = {
          threadId: ThreadId.make("private"),
          runId: RunId.make("run"),
          attemptId: RunAttemptId.make("attempt"),
          fence: 1,
        };
        const scoped = forInstance("codex").pipe(
          Effect.provideService(BotRunAuthority.sessionAttempt, privateAttempt),
        );
        expect((yield* Effect.flip(scoped)).reason).toBe("memory_unavailable");
        const bound = Effect.provideService(BotProviderHost.current, {
          ...privateAttempt,
          host: {
            getKiokuMemoryContext: () => Effect.succeed("private index"),
            mcp: {
              tools: ["deva_bot_memory_lookup"],
              callTool: () => Effect.die("Unexpected lookup"),
            },
          },
        });
        expect(yield* scoped.pipe(bound)).toBe("private index");
        expect(
          yield* Effect.isFailure(
            forInstance("codex", { allScopes: true }).pipe(
              Effect.provideService(BotRunAuthority.sessionAttempt, privateAttempt),
              bound,
            ),
          ),
        ).toBe(true);
        expect(
          yield* Effect.isFailure(
            forInstance("codex").pipe(
              Effect.provideService(BotRunAuthority.sessionAttempt, {
                ...privateAttempt,
                fence: 2,
              }),
              bound,
            ),
          ),
        ).toBe(true);
        expect(accountOf(yield* forInstance("codex"))).toEqual(["personal"]);
        // An adapter value wins over the settings lookup.
        expect(accountOf(yield* forInstance("claude-personal", { configDir: claudeHome }))).toEqual(
          ["aurrigo"],
        );
        expect(accountOf(yield* forInstance("claude-aurrigo", { envAccount: "personal" }))).toEqual(
          ["personal"],
        );
      }).pipe(
        Effect.provide(
          makeLayer({
            storeDir,
            claudeHome,
            hostEnvironment: { CLAUDE_CONFIG_DIR: claudeHome },
          }),
        ),
      );
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);
