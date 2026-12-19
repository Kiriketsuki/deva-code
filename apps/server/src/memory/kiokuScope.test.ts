// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests use temp directories and git repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Effect from "effect/Effect";

import { kiokuEnvAccount, resolveKiokuAccount, resolveKiokuRepo } from "./kiokuScope.ts";

const git = (cwd: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Kioku Test",
      GIT_AUTHOR_EMAIL: "kioku-test@example.com",
      GIT_COMMITTER_NAME: "Kioku Test",
      GIT_COMMITTER_EMAIL: "kioku-test@example.com",
    },
    windowsHide: true,
  });

const makeCheckout = (dir: string, origin?: string) => {
  NodeFS.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  if (origin !== undefined) git(dir, ["remote", "add", "origin", origin]);
  return dir;
};

const writeRules = (storeDir: string, rules: unknown) => {
  NodeFS.mkdirSync(NodePath.join(storeDir, "config"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(storeDir, "config", "accounts.json"), JSON.stringify(rules));
};

function setHostEnv(values: Record<string, string>): Record<string, string | undefined> {
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  return before;
}

function restoreHostEnv(before: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** Sets variables for one run, so a test proves the resolver ignores the host environment. */
const withHostEnv = <A, E, R>(values: Record<string, string>, effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => setHostEnv(values)),
    () => effect,
    (before) => Effect.sync(() => restoreHostEnv(before)),
  );

it.effect("R1: an env account or a config directory beats a personal path rule", () =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-r1-"));
    try {
      const store = NodePath.join(root, "store");
      const personalWork = NodePath.join(root, "dev", "Personal");
      const checkout = makeCheckout(NodePath.join(personalWork, "app"));
      const aurrigoDir = NodePath.join(root, ".claude-aurrigo");
      // Personal comes first with a path rule that covers the checkout, so a wrong order fails.
      writeRules(store, {
        personal: { paths: [personalWork] },
        aurrigo: { config_dirs: [".claude-aurrigo"] },
      });
      const resolve = (signals: Parameters<typeof resolveKiokuAccount>[1]) =>
        resolveKiokuAccount(store, { cwd: checkout, ...signals });

      expect(yield* resolve({ envAccount: "aurrigo" })).toBe("aurrigo");
      expect(yield* resolve({ configDir: aurrigoDir })).toBe("aurrigo");
      expect(yield* resolve({ configDir: NodePath.join(aurrigoDir, "nested") })).toBe("aurrigo");
      expect(yield* resolve({ account: "Aurrigo", envAccount: "personal" })).toBe("aurrigo");
      // Control: with no session signal, the path rule applies.
      expect(yield* resolve({})).toBe("personal");
      // A config directory that no rule names falls through to the path rule.
      expect(yield* resolve({ configDir: NodePath.join(root, ".claude-other") })).toBe("personal");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("R1: a rule matches a config directory by full path and by `~` prefix", () =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-r1-dirs-"));
    try {
      const store = NodePath.join(root, "store");
      const home = NodePath.join(root, "home");
      NodeFS.mkdirSync(home);
      writeRules(store, {
        aurrigo: { config_dirs: ["~/.claude-work"] },
        personal: { config_dirs: [NodePath.join(root, "elsewhere", "cfg-home")] },
      });
      const resolve = (configDir: string) =>
        resolveKiokuAccount(store, { configDir }).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
      expect(yield* resolve(NodePath.join(home, ".claude-work"))).toBe("aurrigo");
      expect(yield* resolve("~/.claude-work")).toBe("aurrigo");
      expect(yield* resolve(NodePath.join(root, "elsewhere", "cfg-home"))).toBe("personal");
      expect(yield* resolve(NodePath.join(root, "elsewhere", "other"))).toBeNull();
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("R1: a linked worktree matches the path rule of its main checkout", () =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-r1-wt-"));
    try {
      const store = NodePath.join(root, "store");
      const work = NodePath.join(root, "work");
      const main = makeCheckout(NodePath.join(work, "main"));
      git(main, ["commit", "-q", "--allow-empty", "-m", "init"]);
      const linked = NodePath.join(root, "outside", "linked");
      git(main, ["worktree", "add", "-q", linked, "-b", "side"]);
      writeRules(store, { aurrigo: { paths: [work] } });
      expect(yield* resolveKiokuAccount(store, { cwd: linked })).toBe("aurrigo");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("R1: no match, no rules or no signal gives null, never `personal`", () =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-r1-null-"));
    try {
      const checkout = makeCheckout(NodePath.join(root, "work", "app"));
      const noRules = NodePath.join(root, "no-rules");
      expect(yield* resolveKiokuAccount(noRules, { cwd: checkout })).toBeNull();
      expect(yield* resolveKiokuAccount(noRules, { envAccount: "aurrigo" })).toBe("aurrigo");

      const store = NodePath.join(root, "store");
      writeRules(store, { aurrigo: { paths: [NodePath.join(root, "elsewhere")] } });
      expect(yield* resolveKiokuAccount(store, { cwd: checkout })).toBeNull();
      expect(yield* resolveKiokuAccount(store, { cwd: null })).toBeNull();
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("R1: the resolver ignores the host environment", () =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-r1-env-"));
    try {
      const store = NodePath.join(root, "store");
      const checkout = makeCheckout(NodePath.join(root, "personal", "app"));
      writeRules(store, {
        personal: { paths: [NodePath.join(root, "personal")] },
        aurrigo: { config_dirs: [".claude-aurrigo"] },
      });
      const account = yield* withHostEnv(
        {
          KIOKU_ACCOUNT: "aurrigo",
          SIM_ACCOUNT: "aurrigo",
          CLAUDE_CONFIG_DIR: NodePath.join(root, ".claude-aurrigo"),
        },
        resolveKiokuAccount(store, { cwd: checkout }),
      );
      expect(account).toBe("personal");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it("R1: KIOKU_ACCOUNT wins over SIM_ACCOUNT even when it is invalid", () => {
  expect(kiokuEnvAccount({ KIOKU_ACCOUNT: "aurrigo", SIM_ACCOUNT: "personal" })).toBe("aurrigo");
  expect(kiokuEnvAccount({ SIM_ACCOUNT: "personal" })).toBe("personal");
  expect(kiokuEnvAccount({ KIOKU_ACCOUNT: "Bad Name", SIM_ACCOUNT: "aurrigo" })).toBe("Bad Name");
  expect(kiokuEnvAccount({ KIOKU_ACCOUNT: "  ", SIM_ACCOUNT: "aurrigo" })).toBe("aurrigo");
  expect(kiokuEnvAccount({})).toBeNull();
});

it.effect("R1: an invalid env account falls through to the rules", () =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-r1-bad-"));
    try {
      const store = NodePath.join(root, "store");
      writeRules(store, { aurrigo: { config_dirs: [".claude-aurrigo"] } });
      const account = yield* resolveKiokuAccount(store, {
        envAccount: "Bad Name",
        configDir: NodePath.join(root, ".claude-aurrigo"),
      });
      expect(account).toBe("aurrigo");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("N2: a checkout at the home directory is global even with an origin", () =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-n2-"));
    try {
      const home = makeCheckout(
        NodePath.join(root, "home"),
        "https://example.com/org/dotfiles.git",
      );
      const project = makeCheckout(
        NodePath.join(home, "dev", "project"),
        "https://example.com/org/Project.git",
      );
      const plain = NodePath.join(root, "plain");
      NodeFS.mkdirSync(plain);
      const repoOf = (cwd: string) =>
        resolveKiokuRepo(cwd).pipe(Effect.provideService(HostProcess.HomeDirectory, home));

      expect(yield* repoOf(home)).toBe("*");
      expect(yield* repoOf(NodePath.join(home, "dev"))).toBe("*");
      expect(yield* repoOf(project)).toBe("Project");
      expect(yield* repoOf(plain)).toBe("*");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);
