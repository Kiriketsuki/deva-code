import * as NodeOS from "node:os";
import { trimUnescapedCliArgEdges } from "@deva/contracts";
import { tokenizeCliArgs } from "@deva/shared/cliArgs";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type {
  McpProviderSessionConfig,
  McpProviderSessionTools,
} from "@deva/provider-core/server/mcpSession";
import {
  PI_T3_MCP_EXTENSION_FILENAME,
  PI_T3_MCP_EXTENSION_SOURCE,
  T3_MCP_BEARER_ENV,
  T3_MCP_URL_ENV,
  T3_PI_RUNTIME_MODE_ENV,
  T3_PI_MCP_EXTENSION_PATH_ENV,
} from "./mcpExtensionSource.ts";

const RESERVED_PI_LAUNCH_ARGUMENTS = new Set([
  "--continue",
  "-c",
  "--export",
  "--fork",
  "--help",
  "-h",
  "--list-models",
  "--mode",
  "--no-session",
  "--print",
  "-p",
  "--resume",
  "-r",
  "--session",
  "--session-id",
  "--version",
  "-v",
]);

export const PI_ARGUMENTS_WITH_VALUES = new Set([
  "--api-key",
  "--append-system-prompt",
  "--exclude-tools",
  "-xt",
  "--extension",
  "-e",
  "--model",
  "--models",
  "--name",
  "-n",
  "--prompt-template",
  "--provider",
  "--session-dir",
  "--skill",
  "--system-prompt",
  "--theme",
  "--thinking",
  "--tools",
  "-t",
  "--tui-mode",
  "--use-theme",
]);

const PI_ARGUMENTS_WITHOUT_VALUES = new Set([
  "--approve",
  "-a",
  "--no-approve",
  "-na",
  "--no-builtin-tools",
  "-nbt",
  "--no-context-files",
  "-nc",
  "--no-extensions",
  "-ne",
  "--no-mcp",
  "--no-prompt-templates",
  "-np",
  "--no-skills",
  "-ns",
  "--no-themes",
  "--no-tools",
  "-nt",
  "--offline",
  "--verbose",
]);

export type PiLaunchArgsResolution =
  | { readonly ok: true; readonly args: ReadonlyArray<string> }
  | { readonly ok: false; readonly message: string };

function reservedPiArgument(arg: string): string | undefined {
  for (const reserved of RESERVED_PI_LAUNCH_ARGUMENTS) {
    if (arg === reserved || (reserved.startsWith("--") && arg.startsWith(`${reserved}=`))) {
      return reserved;
    }
  }
  return undefined;
}

function normalizePiBuiltInEqualsArguments(args: ReadonlyArray<string>): ReadonlyArray<string> {
  return args.flatMap((arg) => {
    const equalsIndex = arg.indexOf("=");
    if (equalsIndex <= 0) return [arg];
    const option = arg.slice(0, equalsIndex);
    return PI_ARGUMENTS_WITH_VALUES.has(option) ? [option, arg.slice(equalsIndex + 1)] : [arg];
  });
}

export function resolvePiLaunchArgs(launchArgs: string): PiLaunchArgsResolution {
  // Pi treats equals-form tokens as extension flags; split only known built-ins.
  const args = normalizePiBuiltInEqualsArguments(
    tokenizeCliArgs(trimUnescapedCliArgEdges(launchArgs)),
  );
  let hasProvider = false;
  let hasModel = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    const reserved = reservedPiArgument(arg);
    if (reserved !== undefined) {
      return {
        ok: false,
        message: `Pi launch argument '${reserved}' is controlled by Deva Code and cannot be overridden.`,
      };
    }
    if (arg === "--") {
      return {
        ok: false,
        message: "Pi launch arguments cannot include positional prompts.",
      };
    }
    if (PI_ARGUMENTS_WITH_VALUES.has(arg)) {
      const value = args[index + 1];
      if (value === undefined) {
        return { ok: false, message: `Pi launch argument '${arg}' requires a value.` };
      }
      if (arg === "--provider") hasProvider = true;
      if (arg === "--model") hasModel = true;
      index += 1;
      continue;
    }
    if (PI_ARGUMENTS_WITHOUT_VALUES.has(arg) || (arg.startsWith("--") && arg.includes("="))) {
      continue;
    }
    if (arg.startsWith("--")) {
      // Arbitrary extension flags may consume one following non-flag token.
      if (
        args[index + 1] !== undefined &&
        !args[index + 1]!.startsWith("-") &&
        !args[index + 1]!.startsWith("@")
      ) {
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      return { ok: false, message: `Pi launch argument '${arg}' is not supported by Deva Code.` };
    }
    return {
      ok: false,
      message: `Pi launch arguments cannot include positional prompt '${arg}'.`,
    };
  }
  if (hasProvider && !hasModel) {
    return { ok: false, message: "Pi launch argument '--provider' requires '--model'." };
  }
  return { ok: true, args };
}

function bearerTokenFromAuthorizationHeader(header: string): string {
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : header;
}

function normalizedPiPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "");
}

function hasExplicitExtension(args: ReadonlyArray<string>, extensionPath: string): boolean {
  const wanted = normalizedPiPath(extensionPath);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg !== "--extension" && arg !== "-e") continue;
    const configured = args[index + 1];
    if (configured !== undefined && normalizedPiPath(configured) === wanted) return true;
    index += 1;
  }
  return false;
}

function withoutExplicitExtensions(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--extension" || arg === "-e") {
      index += 1;
      continue;
    }
    if (arg.startsWith("--extension=") || arg.startsWith("-e=")) continue;
    filtered.push(arg);
  }
  return filtered;
}

function withoutToolSelectionArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--tools" || arg === "-t" || arg === "--exclude-tools" || arg === "-xt") {
      index += 1;
      continue;
    }
    if (
      arg === "--no-tools" ||
      arg === "-nt" ||
      arg === "--no-builtin-tools" ||
      arg === "-nbt" ||
      arg.startsWith("--tools=") ||
      arg.startsWith("-t=") ||
      arg.startsWith("--exclude-tools=") ||
      arg.startsWith("-xt=")
    ) {
      continue;
    }
    filtered.push(arg);
  }
  return filtered;
}

function withoutSkillArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--skill") {
      index += 1;
      continue;
    }
    if (arg === "--no-skills" || arg === "-ns" || arg.startsWith("--skill=")) {
      continue;
    }
    filtered.push(arg);
  }
  return filtered;
}

function withoutNoMcpArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  return args.filter((arg) => arg !== "--no-mcp");
}

function piT3McpExtensionDestPath(cacheDir: string): string {
  return `${cacheDir.replace(/\\/g, "/")}/${PI_T3_MCP_EXTENSION_FILENAME}`;
}

export const materializePiT3McpExtension = Effect.fn("materializePiT3McpExtension")(function* (
  cacheDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(cacheDir, { recursive: true });
  const dest = piT3McpExtensionDestPath(cacheDir);
  const existing = yield* fs.readFileString(dest).pipe(Effect.orElseSucceed(() => ""));
  if (existing !== PI_T3_MCP_EXTENSION_SOURCE) {
    // Concurrent pi launches read this file: stage it in a per-call directory
    // and rename so readers and other writers never see a partial file.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const stagingDir = yield* fs.makeTempDirectoryScoped({ directory: cacheDir });
        const staging = `${stagingDir.replace(/\\/g, "/")}/${PI_T3_MCP_EXTENSION_FILENAME}`;
        yield* fs.writeFileString(staging, PI_T3_MCP_EXTENSION_SOURCE);
        yield* fs.rename(staging, dest).pipe(Effect.retry({ times: 3 }));
      }),
    );
  }
  return dest;
});

function extractExplicitSkillArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const paths: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--skill") {
      const next = args[index + 1];
      if (next !== undefined) {
        paths.push(next);
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("--skill=")) {
      const value = arg.slice("--skill=".length);
      if (value.length > 0) paths.push(value);
    }
  }
  return paths;
}

/**
 * Resolves allowlisted skill names to on-disk paths so Pi launches with `--no-skills --skill <path>`.
 * Scans explicit `--skill` args, project roots, and user roots when native skill suppression is active.
 */
export const resolvePiAllowedSkillPaths = Effect.fn("pi.resolveAllowedSkillPaths")(
  function* (input: {
    readonly cwd: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly launchArgs: ReadonlyArray<string>;
    readonly tools: McpProviderSessionTools | undefined;
  }) {
    const tools = input.tools;
    if (tools?.skillPolicy?.mode !== "allowlist" || tools.skillPolicy.includeNativeSkills) {
      return [] as ReadonlyArray<string>;
    }
    const disabled = new Set(tools.disabledSkills.map((name) => name.toLowerCase()));
    const wanted = new Set(
      tools.skillPolicy.allowedSkills
        .map((name) => name.trim().toLowerCase())
        .filter((name) => name.length > 0 && !disabled.has(name)),
    );
    if (wanted.size === 0) return [] as ReadonlyArray<string>;

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const matched = new Map<string, string>();

    for (const rawSkillPath of extractExplicitSkillArgs(input.launchArgs)) {
      const resolved = path.resolve(input.cwd, rawSkillPath);
      const base = path.basename(resolved);
      const key = (
        base.toLowerCase() === "skill.md"
          ? path.basename(path.dirname(resolved))
          : base.replace(/\.md$/i, "")
      ).toLowerCase();
      if (!wanted.has(key) || matched.has(key)) continue;
      const exists = yield* fs.exists(resolved).pipe(Effect.orElseSucceed(() => false));
      if (exists) matched.set(key, resolved);
    }

    const home = input.environment.HOME ?? input.environment.USERPROFILE ?? NodeOS.homedir();
    const agentDir = input.environment.PI_CODING_AGENT_DIR;
    const candidateRoots = [
      path.join(input.cwd, ".pi", "skills"),
      path.join(input.cwd, ".agents", "skills"),
      path.join(input.cwd, ".claude", "skills"),
      ...(agentDir ? [path.join(agentDir, "skills")] : []),
      path.join(home, ".pi", "agent", "skills"),
      path.join(home, ".agents", "skills"),
      path.join(home, ".claude", "skills"),
    ];

    for (const root of candidateRoots) {
      if (matched.size >= wanted.size) break;
      const entries = yield* fs
        .readDirectory(root)
        .pipe(Effect.orElseSucceed(() => [] as string[]));
      for (const entry of entries) {
        const stem = entry.replace(/\.md$/i, "").toLowerCase();
        if (!wanted.has(stem) || matched.has(stem)) continue;
        const fullPath = path.join(root, entry);
        if (entry.toLowerCase().endsWith(".md")) {
          matched.set(stem, fullPath);
          continue;
        }
        const skillFile = path.join(fullPath, "SKILL.md");
        const hasSkillFile = yield* fs.exists(skillFile).pipe(Effect.orElseSucceed(() => false));
        if (hasSkillFile) {
          matched.set(stem, skillFile);
        }
      }
    }

    return [...matched.values()].sort();
  },
);

export function buildPiRpcLaunch(input: {
  readonly launchArgs: ReadonlyArray<string>;
  readonly environment: NodeJS.ProcessEnv;
  readonly mcpSession: McpProviderSessionConfig | undefined;
  readonly tools?: McpProviderSessionTools | undefined;
  readonly allowedSkillPaths?: ReadonlyArray<string> | undefined;
  readonly extensionPath: string | undefined;
  readonly sessionPath?: string | undefined;
  readonly ephemeral?: boolean;
  // T3 stops these processes as soon as they answer. They run --offline because Pi's startup
  // catalog refresh renews expired OAuth tokens, and a stop mid-request loses the rotated one.
  readonly shortLived?: boolean;
  readonly disableExtensions?: boolean;
  readonly disableTools?: boolean;
  readonly runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
}): {
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
} {
  const hasT3Extension = input.disableExtensions !== true && input.extensionPath !== undefined;
  const hasT3Mcp = hasT3Extension && input.mcpSession !== undefined;
  const tools = input.tools ?? input.mcpSession?.tools;
  const suppressNativeMcps = tools?.suppressNativeMcps === true;
  const suppressNativeSkills =
    tools?.skillPolicy?.mode === "allowlist" && !tools.skillPolicy.includeNativeSkills;
  const extensionSafeArgs =
    input.disableExtensions === true
      ? withoutExplicitExtensions(input.launchArgs)
      : input.launchArgs;
  const toolSafeArgs =
    input.disableTools === true ? withoutToolSelectionArgs(extensionSafeArgs) : extensionSafeArgs;
  const skillSafeArgs = suppressNativeSkills ? withoutSkillArgs(toolSafeArgs) : toolSafeArgs;
  const launchArgs = suppressNativeMcps ? withoutNoMcpArgs(skillSafeArgs) : skillSafeArgs;
  const args = [
    "--mode",
    "rpc",
    ...(input.ephemeral === true
      ? ["--no-session"]
      : input.sessionPath !== undefined
        ? ["--session", input.sessionPath]
        : []),
    ...launchArgs,
    ...(input.shortLived === true && !launchArgs.includes("--offline") ? ["--offline"] : []),
    // Restrictions must follow launch args so user flags cannot re-enable suppressed tools, MCPs, or skills.
    ...(input.disableExtensions === true ? ["--no-extensions"] : []),
    ...(input.disableTools === true ? ["--no-tools"] : []),
    ...(suppressNativeMcps ? ["--no-mcp"] : []),
    ...(suppressNativeSkills
      ? [
          "--no-skills",
          ...(input.allowedSkillPaths ?? []).flatMap((skillPath) => ["--skill", skillPath]),
        ]
      : []),
  ];
  if (
    hasT3Extension &&
    input.extensionPath !== undefined &&
    !hasExplicitExtension(args, input.extensionPath)
  ) {
    args.push("--extension", input.extensionPath);
  }
  const environment = { ...input.environment };
  // MCP credentials belong to this T3 session; discard inherited server/parent credentials.
  delete environment[T3_MCP_URL_ENV];
  delete environment[T3_MCP_BEARER_ENV];
  delete environment[T3_PI_MCP_EXTENSION_PATH_ENV];

  return {
    args,
    env: {
      ...environment,
      ...(hasT3Extension && input.extensionPath !== undefined
        ? { [T3_PI_MCP_EXTENSION_PATH_ENV]: input.extensionPath }
        : {}),
      ...(hasT3Extension && input.runtimeMode !== undefined
        ? {
            [T3_PI_RUNTIME_MODE_ENV]:
              input.runtimeMode === "auto" ? "approval-required" : input.runtimeMode,
          }
        : {}),
      ...(hasT3Mcp && input.mcpSession !== undefined
        ? {
            [T3_MCP_URL_ENV]: input.mcpSession.endpoint,
            [T3_MCP_BEARER_ENV]: bearerTokenFromAuthorizationHeader(
              input.mcpSession.authorizationHeader,
            ),
          }
        : {}),
    },
  };
}
