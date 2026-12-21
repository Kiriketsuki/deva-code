import { assert, describe, it } from "@effect/vitest";
import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  EnvironmentId,
  PROVIDER_TEMPLATE_SUPPRESSION_MATRIX,
  ProviderInstanceId,
  ThreadId,
  type ResolvedMcpServer,
} from "@deva/contracts";
import { acpMcpContext } from "@deva/provider-acp/server/adapter";
import * as McpProviderSession from "@deva/provider-core/server/mcpSession";
import * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import { openCode2SessionRules } from "@deva/provider-opencode/server/v2/adapter";

import { openCodePermissionRules } from "../../../../packages/provider-opencode/src/server/adapter.ts";
import { buildPiRpcLaunch } from "../../../../packages/provider-pi/src/server/mcpInjection.ts";
import * as ClaudeAdapter from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as CodexAdapter from "../orchestration-v2/Adapters/CodexAdapter.ts";

const THREAD_ID = ThreadId.make("thread-env-template-parity");
const ENV_ID = EnvironmentId.make("env-template-parity");

const RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "approval-required",
  interactionMode: "default",
  cwd: "/workspace/parity",
});

const ALLOWED_HTTP_SERVER: ResolvedMcpServer = {
  name: "linear",
  transport: {
    type: "http",
    url: "https://mcp.linear.app/mcp",
    headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
  },
};

function makeSession(
  providerInstanceId: string,
  tools: McpProviderSession.McpProviderSessionTools,
): McpProviderSession.McpProviderSessionConfig {
  return {
    environmentId: ENV_ID,
    threadId: THREAD_ID,
    providerSessionId: `mcp-session-${providerInstanceId}`,
    providerInstanceId: ProviderInstanceId.make(providerInstanceId),
    endpoint: "http://127.0.0.1:43123/mcp",
    authorizationHeader: "Bearer deva-secret",
    browserToolsAvailable: true,
    tools,
  };
}

function makeTools(
  overrides: Partial<McpProviderSession.McpProviderSessionTools> = {},
): McpProviderSession.McpProviderSessionTools {
  return {
    servers: [],
    disabledSkills: [],
    fingerprint: "fp-initial",
    ...overrides,
  };
}

function evaluateOpenCodeV1SkillAction(
  rules: ReturnType<typeof openCodePermissionRules>,
  skillName: string,
): string | undefined {
  let matched: string | undefined;
  for (const entry of rules) {
    if (
      (entry.permission === "*" || entry.permission === "skill") &&
      (entry.pattern === "*" || entry.pattern === skillName)
    ) {
      matched = entry.action;
    }
  }
  return matched;
}

function evaluateOpenCodeV2RuleEffect(
  rules: ReturnType<typeof openCode2SessionRules>,
  action: string,
  resource: string,
): string | undefined {
  const matches = (pattern: string, value: string): boolean => {
    if (pattern === "*") return true;
    if (pattern.endsWith("*")) return value.startsWith(pattern.slice(0, -1));
    return pattern === value;
  };
  let matched: string | undefined;
  for (const entry of rules) {
    if (matches(entry.action, action) && matches(entry.resource, resource)) {
      matched = entry.effect;
    }
  }
  return matched;
}

describe("EnvironmentTemplate built-in native suppression parity", () => {
  describe("claudeAgent", () => {
    const queryPolicy = ClaudeAdapter.claudeRuntimeQueryPolicyForRuntimePolicy(RUNTIME_POLICY);

    it("enforces strictMcpConfig, ENABLE_CLAUDEAI_MCP_SERVERS=false, and settingSources=[] for minimal template", () => {
      const minimal = BUILTIN_ENVIRONMENT_TEMPLATES.minimal;
      const session = makeSession(
        "claudeAgent",
        makeTools({
          templateId: minimal.id,
          suppressNativeMcps: minimal.suppressNativeMcps,
          skillPolicy: {
            mode: minimal.mode,
            allowedSkills: minimal.skills.allowlist,
            allowedSkillTags: minimal.skills.tags,
            includeNativeSkills: minimal.skills.includeNativeSkills,
          },
          fingerprint: "fp-minimal",
        }),
      );

      const overrides = ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession: session,
        readOnlySandbox: false,
      });

      assert.equal(overrides.strictMcpConfig, true);
      assert.deepEqual(overrides.env, { ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
      assert.deepEqual(overrides.settingSources, []);

      const queryOptions = ClaudeAdapter.makeClaudeQueryOptions({
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
        },
        nativeThreadId: "claude-native-minimal",
        resume: false,
        cwd: "/workspace/parity",
        ...(overrides.mcpServers === undefined ? {} : { mcpServers: overrides.mcpServers }),
        ...(overrides.strictMcpConfig === undefined
          ? {}
          : { strictMcpConfig: overrides.strictMcpConfig }),
        ...(overrides.settingSources === undefined
          ? {}
          : { settingSources: overrides.settingSources }),
        environment: { ...overrides.env },
      });
      assert.equal(queryOptions.strictMcpConfig, true);
      assert.deepEqual(queryOptions.settingSources, []);
      assert.equal(queryOptions.env?.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
    });

    it("omits strictMcpConfig when enterprise managed-mcp.json exists while still disabling claude.ai MCPs", () => {
      const session = makeSession(
        "claudeAgent",
        makeTools({
          templateId: "minimal",
          suppressNativeMcps: true,
          fingerprint: "fp-managed",
        }),
      );

      const overrides = ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession: session,
        readOnlySandbox: false,
        managedMcpConfig: true,
      });

      assert.isUndefined(overrides.strictMcpConfig);
      assert.deepEqual(overrides.env, { ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
    });

    it("sets skillOverrides off for discovered skills outside allowlist (case-insensitive) and keeps allowlisted ones", () => {
      const browserQa = BUILTIN_ENVIRONMENT_TEMPLATES["browser-qa"];
      const session = makeSession(
        "claudeAgent",
        makeTools({
          templateId: browserQa.id,
          suppressNativeMcps: browserQa.suppressNativeMcps,
          skillPolicy: {
            mode: browserQa.mode,
            allowedSkills: browserQa.skills.allowlist,
            allowedSkillTags: browserQa.skills.tags,
            includeNativeSkills: browserQa.skills.includeNativeSkills,
          },
          disabledSkills: ["explicit-off"],
          fingerprint: "fp-browser-qa",
        }),
      );

      const overrides = ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession: session,
        readOnlySandbox: false,
        discoveredSkillNames: ["Test-T3-App", "agent-browser", "deploy-prod", "grill-me"],
      });

      assert.isUndefined(overrides.settingSources);
      assert.deepEqual(overrides.sdkSettings?.skillOverrides, {
        "explicit-off": "off",
        "deploy-prod": "off",
        "grill-me": "off",
      });
    });

    it("reopens Claude queries when template suppression or tools.fingerprint changes, and stays warm when unchanged", () => {
      const baseSession = makeSession(
        "claudeAgent",
        makeTools({ templateId: "default", suppressNativeMcps: false, fingerprint: "fp-1" }),
      );
      const baseOverrides = ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession: baseSession,
        readOnlySandbox: false,
      });
      const key1 = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
        queryPolicy,
        baseOverrides,
        undefined,
        "fp-1",
      );
      const key1Repeat = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
        queryPolicy,
        baseOverrides,
        undefined,
        "fp-1",
      );
      assert.equal(key1, key1Repeat);

      const keyEdited = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
        queryPolicy,
        baseOverrides,
        undefined,
        "fp-2",
      );
      assert.notEqual(keyEdited, key1);

      const minimalOverrides = ClaudeAdapter.claudeMcpQueryOverrides({
        mcpSession: makeSession(
          "claudeAgent",
          makeTools({
            templateId: "minimal",
            suppressNativeMcps: true,
            skillPolicy: {
              mode: "allowlist",
              allowedSkills: [],
              allowedSkillTags: [],
              includeNativeSkills: false,
            },
            fingerprint: "fp-1",
          }),
        ),
        readOnlySandbox: false,
      });
      const keyMinimal = ClaudeAdapter.claudeEffectiveQueryPolicyKey(
        queryPolicy,
        minimalOverrides,
        undefined,
        "fp-1",
      );
      assert.notEqual(keyMinimal, key1);
    });
  });

  describe("codex", () => {
    const configMcpServers = CodexAdapter.codexMcpServerNames({
      mcp_servers: {
        figma: { url: "https://mcp.figma.com" },
        github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
        linear: { command: "npx", args: ["-y", "native-linear"] },
      },
    });

    it("disables all non-allowed native config/read MCP servers and non-allowlisted skills", () => {
      const session = makeSession(
        "codex",
        makeTools({
          templateId: "browser-qa",
          servers: [ALLOWED_HTTP_SERVER],
          suppressNativeMcps: true,
          skillPolicy: {
            mode: "allowlist",
            allowedSkills: ["test-t3-app", "agent-browser"],
            allowedSkillTags: ["qa"],
            includeNativeSkills: false,
          },
          disabledSkills: ["manual-off"],
          fingerprint: "fp-codex-qa",
        }),
      );

      const params = CodexAdapter.codexThreadRuntimeParams({
        threadId: THREAD_ID,
        mcpSession: session,
        mcpServerNames: configMcpServers,
        discoveredSkillNames: ["Test-T3-App", "agent-browser", "deploy-prod", "grill-me"],
        asyncCompaction: "default",
      });

      // Native MCP servers absent from tools.servers are disabled; tools.servers & deva-code stay active.
      assert.equal(params.config["mcp_servers.figma.enabled"], false);
      assert.equal(params.config["mcp_servers.github.enabled"], false);
      assert.isUndefined(params.config["mcp_servers.linear.enabled"]);
      assert.isDefined(params.config["mcp_servers.linear"]);
      assert.isDefined(params.config["mcp_servers.deva-code"]);
      assert.isDefined(params.config["mcp_servers.deva-code-direct"]);
      // Suppressed stdio native servers do not get env overrides.
      assert.isUndefined(params.config["mcp_servers.github.env.DEVA_THREAD_ID"]);

      assert.deepEqual(params.config.skills, {
        config: [
          { name: "manual-off", enabled: false },
          { name: "deploy-prod", enabled: false },
          { name: "grill-me", enabled: false },
        ],
      });
    });

    it("leaves native MCP servers and skills enabled for the default template", () => {
      const session = makeSession(
        "codex",
        makeTools({
          templateId: "default",
          suppressNativeMcps: false,
          skillPolicy: {
            mode: "inherit",
            allowedSkills: [],
            allowedSkillTags: [],
            includeNativeSkills: true,
          },
          fingerprint: "fp-codex-default",
        }),
      );

      const params = CodexAdapter.codexThreadRuntimeParams({
        threadId: THREAD_ID,
        mcpSession: session,
        mcpServerNames: configMcpServers,
        discoveredSkillNames: ["deploy-prod", "grill-me"],
        asyncCompaction: "default",
      });

      assert.isUndefined(params.config["mcp_servers.figma.enabled"]);
      assert.isUndefined(params.config["mcp_servers.github.enabled"]);
      assert.isUndefined(params.config.skills);
    });
  });

  describe("pi", () => {
    it("appends --no-mcp and --no-skills after user launchArgs while preserving Deva's MCP extension", () => {
      const session = makeSession(
        "pi",
        makeTools({
          templateId: "browser-qa",
          suppressNativeMcps: true,
          skillPolicy: {
            mode: "allowlist",
            allowedSkills: ["test-t3-app"],
            allowedSkillTags: [],
            includeNativeSkills: false,
          },
          fingerprint: "fp-pi-qa",
        }),
      );

      const launch = buildPiRpcLaunch({
        launchArgs: ["--provider", "anthropic", "--model", "claude-sonnet", "--skill", "/user/bad"],
        environment: { PATH: "/usr/bin" },
        mcpSession: session,
        tools: session.tools,
        allowedSkillPaths: ["/workspace/.agents/skills/test-t3-app/SKILL.md"],
        extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
        runtimeMode: "approval-required",
      });

      const modelIdx = launch.args.indexOf("claude-sonnet");
      const noMcpIdx = launch.args.indexOf("--no-mcp");
      const noSkillsIdx = launch.args.indexOf("--no-skills");
      const allowedSkillIdx = launch.args.indexOf("--skill");
      const extIdx = launch.args.indexOf("--extension");

      assert.isAbove(noMcpIdx, modelIdx);
      assert.isAbove(noSkillsIdx, modelIdx);
      assert.isAbove(allowedSkillIdx, noSkillsIdx);
      assert.equal(
        launch.args[allowedSkillIdx + 1],
        "/workspace/.agents/skills/test-t3-app/SKILL.md",
      );
      assert.notInclude(launch.args, "/user/bad");
      assert.isAbove(extIdx, -1);
      assert.equal(launch.args[extIdx + 1], "/tmp/cache/pi-t3-mcp-extension.ts");
    });

    it("omits --no-mcp and --no-skills for the default template", () => {
      const session = makeSession(
        "pi",
        makeTools({
          templateId: "default",
          suppressNativeMcps: false,
          skillPolicy: {
            mode: "inherit",
            allowedSkills: [],
            allowedSkillTags: [],
            includeNativeSkills: true,
          },
          fingerprint: "fp-pi-default",
        }),
      );

      const launch = buildPiRpcLaunch({
        launchArgs: ["--provider", "anthropic", "--model", "claude-sonnet"],
        environment: {},
        mcpSession: session,
        tools: session.tools,
        extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      });

      assert.notInclude(launch.args, "--no-mcp");
      assert.notInclude(launch.args, "--no-skills");
    });
  });

  describe("opencode (v1 & v2)", () => {
    it("v1 emits wildcard skill deny before explicit allowlist and explicit disabledSkills overrides", () => {
      const rules = openCodePermissionRules(RUNTIME_POLICY, ["agent-browser"], {
        mode: "allowlist",
        allowedSkills: ["test-t3-app", "agent-browser"],
        allowedSkillTags: [],
        includeNativeSkills: false,
      });

      const wildcardIdx = rules.findIndex(
        (entry) => entry.permission === "skill" && entry.pattern === "*" && entry.action === "deny",
      );
      const allowIdx = rules.findIndex(
        (entry) =>
          entry.permission === "skill" &&
          entry.pattern === "test-t3-app" &&
          entry.action === "allow",
      );
      const explicitDenyIdx = rules.findIndex(
        (entry) =>
          entry.permission === "skill" &&
          entry.pattern === "agent-browser" &&
          entry.action === "deny",
      );

      assert.isAbove(wildcardIdx, -1);
      assert.isAbove(allowIdx, wildcardIdx);
      assert.isAbove(explicitDenyIdx, allowIdx);

      assert.equal(evaluateOpenCodeV1SkillAction(rules, "test-t3-app"), "allow");
      assert.equal(evaluateOpenCodeV1SkillAction(rules, "agent-browser"), "deny");
      assert.equal(evaluateOpenCodeV1SkillAction(rules, "unlisted-native-skill"), "deny");
    });

    it("v2 emits wildcard skill deny + explicit allows and denies suppressed native MCPs while keeping deva-code and session servers allowed", () => {
      const rules = openCode2SessionRules(
        { runtimeMode: "full-access", interactionMode: "default" },
        [],
        [],
        "deva-code-0123456789abcdef",
        {
          mcpServers: ["t3u-a1b2c3d4-linear"],
          staleMcpServers: [],
          suppressedNativeMcpServers: ["figma", "github", "t3u-a1b2c3d4-linear"],
          disabledSkills: ["agent-browser"],
          skillPolicy: {
            mode: "allowlist",
            allowedSkills: ["test-t3-app", "agent-browser"],
            allowedSkillTags: [],
            includeNativeSkills: false,
          },
        },
      );

      // Skill ordering: * deny -> allowlist allow -> disabledSkills deny
      assert.equal(evaluateOpenCodeV2RuleEffect(rules, "skill", "test-t3-app"), "allow");
      assert.equal(evaluateOpenCodeV2RuleEffect(rules, "skill", "agent-browser"), "deny");
      assert.equal(evaluateOpenCodeV2RuleEffect(rules, "skill", "random-native-skill"), "deny");

      // MCP rules: native servers denied, session's own deva-code + tools.servers allowed
      assert.equal(evaluateOpenCodeV2RuleEffect(rules, "figma_get_file", "*"), "deny");
      assert.equal(evaluateOpenCodeV2RuleEffect(rules, "github_list_prs", "*"), "deny");
      assert.equal(
        evaluateOpenCodeV2RuleEffect(rules, "deva-code-0123456789abcdef_send_to_user", "*"),
        "allow",
      );
      assert.equal(
        evaluateOpenCodeV2RuleEffect(rules, "t3u-a1b2c3d4-linear_list_issues", "*"),
        "allow",
      );
    });
  });

  describe("ACP providers", () => {
    it.each(["antigravity", "acpRegistry", "deepseekHarness"])(
      "%s preserves t3-tool-exposure and injects only deva-code + template-filtered tools.servers",
      (driver) => {
        const session = makeSession(
          driver,
          makeTools({
            templateId: "minimal",
            servers: [ALLOWED_HTTP_SERVER],
            suppressNativeMcps: true,
            fingerprint: "fp-acp-minimal",
          }),
        );

        const proxyContext = acpMcpContext(
          session,
          { command: "node", entrypoint: undefined },
          true,
          "proxy",
          undefined,
        );
        const devaHttp = proxyContext.httpServers.find((server) => server.name === "deva-code");
        assert.isDefined(devaHttp);
        assert.deepEqual(
          proxyContext.httpServers.map((server) => server.name),
          ["deva-code", "linear"],
        );
        if (devaHttp !== undefined && "headers" in devaHttp) {
          assert.deepInclude(devaHttp.headers, {
            name: McpProviderSession.MCP_TOOL_EXPOSURE_HEADER,
            value: "deferred-proxy",
          });
        }

        const deferredContext = acpMcpContext(
          session,
          { command: "node", entrypoint: undefined },
          true,
          true,
          undefined,
        );
        const deferredHttp = deferredContext.httpServers.find(
          (server) => server.name === "deva-code",
        );
        assert.isDefined(deferredHttp);
        if (deferredHttp !== undefined && "headers" in deferredHttp) {
          assert.deepInclude(deferredHttp.headers, {
            name: McpProviderSession.MCP_TOOL_EXPOSURE_HEADER,
            value: "deferred",
          });
        }
      },
    );

    it("PROVIDER_TEMPLATE_SUPPRESSION_MATRIX covers all kept providers with accurate enforcement tiers", () => {
      const drivers = Object.keys(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX).toSorted();
      assert.deepEqual(drivers, [
        "acpRegistry",
        "antigravity",
        "claudeAgent",
        "codex",
        "deepseekHarness",
        "opencode",
        "pi",
      ]);

      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.claudeAgent.nativeMcps, "enforced");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.claudeAgent.nativeSkills, "enforced");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.codex.nativeMcps, "enforced");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.codex.nativeSkills, "enforced");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.deepseekHarness.nativeMcps, "advisory");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.deepseekHarness.nativeSkills, "advisory");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.pi.nativeMcps, "enforced");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.pi.nativeSkills, "enforced");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.opencode.nativeMcps, "partial");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.opencode.nativeSkills, "enforced");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.antigravity.nativeMcps, "advisory");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.antigravity.nativeSkills, "advisory");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.acpRegistry.nativeMcps, "advisory");
      assert.equal(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX.acpRegistry.nativeSkills, "advisory");
    });
  });
});
