import { assert, describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@deva/contracts";

import {
  T3_MCP_BEARER_ENV,
  T3_MCP_URL_ENV,
  T3_PI_RUNTIME_MODE_ENV,
  T3_PI_MCP_EXTENSION_PATH_ENV,
} from "./mcpExtensionSource.ts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as NodePath from "effect/Path";
import * as NodeFS from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  buildPiRpcLaunch,
  materializePiT3McpExtension,
  resolvePiAllowedSkillPaths,
  resolvePiLaunchArgs,
} from "./mcpInjection.ts";
import { PI_T3_MCP_EXTENSION_SOURCE } from "./mcpExtensionSource.ts";
const threadId = ThreadId.make("thread-pi-t3-mcp");

const mcpSession = {
  environmentId: EnvironmentId.make("environment-pi-t3-mcp"),
  threadId,
  providerSessionId: "mcp-session-pi",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: "Bearer secret-pi-token",
  browserToolsAvailable: true,
};

describe("pi T3 MCP injection", () => {
  it("always adds the permission bridge and configures MCP when available", () => {
    const resolvedArgs = resolvePiLaunchArgs(
      "--extension=/home/user/.pi/agent/extensions/demo.ts --session-dir=/tmp/pi-sessions --provider=anthropic --model=claude-sonnet --tools='' --name=-review --extension-flag=kept",
    );
    assert.isTrue(resolvedArgs.ok);
    if (!resolvedArgs.ok) return;
    const launch = buildPiRpcLaunch({
      launchArgs: resolvedArgs.args,
      environment: { PATH: "/usr/bin" },
      mcpSession,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      runtimeMode: "approval-required",
    });
    assert.deepEqual(launch.args, [
      "--mode",
      "rpc",
      "--extension",
      "/home/user/.pi/agent/extensions/demo.ts",
      "--session-dir",
      "/tmp/pi-sessions",
      "--provider",
      "anthropic",
      "--model",
      "claude-sonnet",
      "--tools",
      "",
      "--name",
      "-review",
      "--extension-flag=kept",
      "--extension",
      "/tmp/cache/pi-t3-mcp-extension.ts",
    ]);
    assert.notInclude(launch.args, "--no-extensions");
    assert.equal(launch.env[T3_MCP_URL_ENV], "http://127.0.0.1:43123/mcp");
    assert.equal(launch.env[T3_MCP_BEARER_ENV], "secret-pi-token");
    assert.equal(launch.env[T3_PI_RUNTIME_MODE_ENV], "approval-required");
    assert.equal(launch.env[T3_PI_MCP_EXTENSION_PATH_ENV], "/tmp/cache/pi-t3-mcp-extension.ts");

    const permissionOnly = buildPiRpcLaunch({
      launchArgs: [],
      environment: {
        [T3_MCP_URL_ENV]: "http://127.0.0.1:9999/stale",
        [T3_MCP_BEARER_ENV]: "stale-token",
        [T3_PI_MCP_EXTENSION_PATH_ENV]: "/stale/extension.ts",
      },
      mcpSession: undefined,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      runtimeMode: "auto-accept-edits",
    });
    assert.deepEqual(permissionOnly.args, [
      "--mode",
      "rpc",
      "--extension",
      "/tmp/cache/pi-t3-mcp-extension.ts",
    ]);
    assert.isUndefined(permissionOnly.env[T3_MCP_URL_ENV]);
    assert.isUndefined(permissionOnly.env[T3_MCP_BEARER_ENV]);
    assert.equal(permissionOnly.env[T3_PI_RUNTIME_MODE_ENV], "auto-accept-edits");
    assert.equal(
      permissionOnly.env[T3_PI_MCP_EXTENSION_PATH_ENV],
      "/tmp/cache/pi-t3-mcp-extension.ts",
    );
  });

  it("forces tools and user extensions off for unattended text generation", () => {
    const launch = buildPiRpcLaunch({
      launchArgs: [
        "--tools",
        "read,write",
        "--extension",
        "/home/user/.pi/agent/extensions/demo.ts",
        "--extension=./second.ts",
        "--provider",
        "anthropic",
      ],
      environment: {},
      mcpSession,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      sessionPath: "/fake/persisted.jsonl",
      ephemeral: true,
      shortLived: true,
      disableExtensions: true,
      disableTools: true,
    });
    assert.deepEqual(launch.args, [
      "--mode",
      "rpc",
      "--no-session",
      "--provider",
      "anthropic",
      "--offline",
      "--no-extensions",
      "--no-tools",
    ]);
    const alreadyOffline = buildPiRpcLaunch({
      launchArgs: ["--offline"],
      environment: {},
      mcpSession: undefined,
      extensionPath: undefined,
      ephemeral: true,
      shortLived: true,
    });
    assert.deepEqual(alreadyOffline.args, ["--mode", "rpc", "--no-session", "--offline"]);
    assert.deepInclude(resolvePiLaunchArgs("--mode text"), {
      ok: false,
      message: "Pi launch argument '--mode' is controlled by Deva Code and cannot be overridden.",
    });
    assert.deepInclude(resolvePiLaunchArgs("--session old.jsonl"), { ok: false });
    assert.deepInclude(resolvePiLaunchArgs("prompt pi immediately"), { ok: false });
    assert.deepInclude(resolvePiLaunchArgs("--plan @instructions.md"), { ok: false });
  });

  it("appends --no-mcp and --no-skills after launchArgs when template suppression is active", () => {
    const suppressed = buildPiRpcLaunch({
      launchArgs: ["--provider", "anthropic", "--model", "claude-sonnet", "--skill", "/user/extra"],
      environment: {},
      mcpSession: {
        ...mcpSession,
        tools: {
          servers: [],
          disabledSkills: [],
          suppressNativeMcps: true,
          skillPolicy: {
            mode: "allowlist",
            allowedSkills: ["test-t3-app"],
            allowedSkillTags: [],
            includeNativeSkills: false,
          },
          fingerprint: "fp-suppressed",
        },
      },
      allowedSkillPaths: ["/workspace/.agents/skills/test-t3-app/SKILL.md"],
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
    });
    assert.deepEqual(suppressed.args, [
      "--mode",
      "rpc",
      "--provider",
      "anthropic",
      "--model",
      "claude-sonnet",
      "--no-mcp",
      "--no-skills",
      "--skill",
      "/workspace/.agents/skills/test-t3-app/SKILL.md",
      "--extension",
      "/tmp/cache/pi-t3-mcp-extension.ts",
    ]);

    const defaultTemplate = buildPiRpcLaunch({
      launchArgs: ["--provider", "anthropic", "--model", "claude-sonnet"],
      environment: {},
      mcpSession: {
        ...mcpSession,
        tools: {
          servers: [],
          disabledSkills: [],
          suppressNativeMcps: false,
          skillPolicy: {
            mode: "inherit",
            allowedSkills: [],
            allowedSkillTags: [],
            includeNativeSkills: true,
          },
          fingerprint: "fp-default",
        },
      },
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
    });
    assert.notInclude(defaultTemplate.args, "--no-mcp");
    assert.notInclude(defaultTemplate.args, "--no-skills");
  });
});

describe("materializePiT3McpExtension", () => {
  // A pi launch concurrent with the materialize reads the extension file from
  // disk; a truncate-then-write exposes an empty or partial file mid-write and
  // the launch loads a broken extension.
  it.live("never exposes a torn extension file to a concurrent reader", () =>
    Effect.gen(function* () {
      const fs = yield* NodeFS.FileSystem;
      const path = yield* NodePath.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-atomic-" });
      const anomalies: Array<string> = [];
      const stopAfter = 120;
      const writer = yield* Effect.forkChild(
        Effect.gen(function* () {
          for (let index = 0; index < stopAfter; index += 1) {
            yield* fs
              .remove(path.join(directory, "pi-t3-mcp-extension.ts"), { force: true })
              .pipe(Effect.ignore);
            yield* Effect.all(
              [materializePiT3McpExtension(directory), materializePiT3McpExtension(directory)],
              { concurrency: "unbounded" },
            );
          }
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      );
      const reader = yield* Effect.forkChild(
        Effect.forever(
          Effect.gen(function* () {
            const text = yield* fs
              .readFileString(path.join(directory, "pi-t3-mcp-extension.ts"))
              .pipe(Effect.option);
            if (Option.isNone(text)) return; // Missing between writes: legitimate.
            // A read that SUCCEEDS must return the full extension: an empty or
            // partial read means the writer truncated the file mid-write.
            if (text.value.length === 0) {
              anomalies.push("empty: truncated mid-write");
            } else if (text.value.length !== PI_T3_MCP_EXTENSION_SOURCE.length) {
              anomalies.push(
                `partial: ${text.value.length} of ${PI_T3_MCP_EXTENSION_SOURCE.length} chars`,
              );
            }
          }),
        ),
      );
      yield* Fiber.join(writer);
      yield* Fiber.interrupt(reader);
      expect(anomalies).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("resolvePiAllowedSkillPaths", () => {
  it.effect(
    "resolves allowlisted skill directories and files on disk while excluding disabled or unlisted skills",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* NodeFS.FileSystem;
          const path = yield* NodePath.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-skills-" });
          const cwd = path.join(root, "workspace");
          const home = path.join(root, "home");

          const projectSkill = path.join(cwd, ".agents", "skills", "test-t3-app", "SKILL.md");
          const userSkill = path.join(home, ".pi", "agent", "skills", "agent-browser.md");
          const disabledSkill = path.join(cwd, ".pi", "skills", "disabled-one", "SKILL.md");
          const unlistedSkill = path.join(home, ".pi", "agent", "skills", "unlisted", "SKILL.md");

          for (const file of [projectSkill, userSkill, disabledSkill, unlistedSkill]) {
            yield* fs.makeDirectory(path.dirname(file), { recursive: true });
            yield* fs.writeFileString(file, "# skill\n");
          }

          const resolved = yield* resolvePiAllowedSkillPaths({
            cwd,
            environment: { HOME: home },
            launchArgs: [],
            tools: {
              servers: [],
              disabledSkills: ["disabled-one"],
              skillPolicy: {
                mode: "allowlist",
                allowedSkills: ["test-t3-app", "agent-browser", "disabled-one"],
                allowedSkillTags: [],
                includeNativeSkills: false,
              },
              fingerprint: "fp-pi-skills",
            },
          });

          expect(resolved).toEqual([projectSkill, userSkill].sort());

          const launch = buildPiRpcLaunch({
            launchArgs: [],
            environment: { HOME: home },
            mcpSession,
            tools: {
              servers: [],
              disabledSkills: ["disabled-one"],
              suppressNativeMcps: true,
              skillPolicy: {
                mode: "allowlist",
                allowedSkills: ["test-t3-app", "agent-browser", "disabled-one"],
                allowedSkillTags: [],
                includeNativeSkills: false,
              },
              fingerprint: "fp-pi-skills",
            },
            allowedSkillPaths: resolved,
            extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
          });
          expect(launch.args).toContain("--no-mcp");
          expect(launch.args).toContain("--no-skills");
          expect(launch.args).toContain(projectSkill);
          expect(launch.args).toContain(userSkill);
          expect(launch.args).not.toContain(disabledSkill);
          expect(launch.args).not.toContain(unlistedSkill);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
