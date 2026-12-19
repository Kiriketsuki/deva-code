import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type CentralSkillSummary, ProjectId, ThreadId } from "@deva/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { DirectoryWatchBackend } from "../watchDirectoryReplacements.ts";
import * as SkillFilter from "./SkillFilter.ts";
import * as SkillsRegistryService from "./SkillsRegistryService.ts";

interface FakeWatcher {
  readonly directory: string;
  readonly listener: (event: string, filename: string | null) => void;
  closed: boolean;
}

const makeFakeWatchBackend = () => {
  const watchers: FakeWatcher[] = [];
  const backend = {
    watch: (directory: string, listener: (event: string, filename: string | null) => void) => {
      const entry: FakeWatcher = { directory, listener, closed: false };
      watchers.push(entry);
      return {
        on: () => undefined,
        close: () => {
          entry.closed = true;
        },
      };
    },
    statIdentity: () => "1:1:1",
    realPath: (entry: string) => Effect.succeed(entry),
  };
  const emit = (directory: string, event = "change", filename: string | null = "SKILL.md") => {
    const normalized = directory.toLowerCase();
    for (const watcher of watchers) {
      if (!watcher.closed && watcher.directory.toLowerCase() === normalized) {
        watcher.listener(event, filename);
      }
    }
  };
  return { backend, emit, watchers };
};

const writeSkill = Effect.fnUntraced(function* (
  root: string,
  dirName: string,
  content: string,
  companions: Readonly<Record<string, string>> = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const skillDir = path.join(root, dirName);
  yield* fs.makeDirectory(skillDir, { recursive: true });
  yield* fs.writeFileString(path.join(skillDir, "SKILL.md"), content);
  for (const [relPath, fileContent] of Object.entries(companions)) {
    const full = path.join(skillDir, ...relPath.split("/"));
    yield* fs.makeDirectory(path.dirname(full), { recursive: true });
    yield* fs.writeFileString(full, fileContent);
  }
  return skillDir;
});

const makeTestLayer = (options: {
  readonly baseDir: string;
  readonly cwd: string;
  readonly watchBackend?: ReturnType<typeof makeFakeWatchBackend>;
  readonly sessionFilter?: SkillFilter.SkillFilter;
  readonly settingsOverrides?: Parameters<typeof ServerSettings.layerTest>[0];
}) => {
  const baseDeps = Layer.mergeAll(
    ServerConfig.layerTest(options.cwd, options.baseDir),
    ServerSettings.layerTest(options.settingsOverrides),
    options.sessionFilter === undefined
      ? SkillFilter.layerAllowAll
      : Layer.succeed(
          SkillFilter.SkillSessionFilter,
          SkillFilter.SkillSessionFilter.of({
            resolveFilter: () => Effect.succeed(options.sessionFilter),
          }),
        ),
    options.watchBackend === undefined
      ? Layer.empty
      : Layer.succeed(DirectoryWatchBackend, options.watchBackend.backend),
  ).pipe(Layer.provideMerge(NodeServices.layer));
  return (
    options.watchBackend === undefined
      ? SkillsRegistryService.layer
      : SkillsRegistryService.layerWithOptions({ disableNativeFsWatch: true })
  ).pipe(Layer.provideMerge(baseDeps));
};

it.effect(
  "applies project > central > native precedence with shadowedSources and frontmatter parsing",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "deva-skills-precedence-" });
      const baseDir = path.join(temp, "home");
      const extraRoot = path.join(temp, "extra-skills");
      const projectCwd = path.join(temp, "repo");
      const builtInRoot = path.join(baseDir, "skills");

      yield* writeSkill(
        builtInRoot,
        "alpha",
        [
          "---",
          "name: Alpha",
          "description: Built-in alpha: colon scalar",
          "tags: [core, docs]",
          "triggers: alpha-run",
          "version: 1.2.0",
          "user-invocable: true",
          "disable-model-invocation: false",
          "---",
          "# Alpha Built-in",
        ].join("\n"),
        { "references/guide.md": "hello reference" },
      );
      yield* writeSkill(
        extraRoot,
        "alpha",
        "---\nname: Alpha\ndescription: Extra central alpha\n---\n# Alpha Extra",
      );
      yield* writeSkill(
        extraRoot,
        "beta",
        "---\nname: Beta\ndescription: Extra central beta\n---\n# Beta Extra",
      );
      yield* writeSkill(
        path.join(projectCwd, ".agents", "skills"),
        "alpha",
        "---\nname: alpha\ndescription: Project alpha wins\n---\n# Alpha Project",
      );

      const nativeSkills: ReadonlyArray<CentralSkillSummary> = [
        {
          id: "alpha",
          name: "ALPHA",
          description: "Native alpha",
          tags: [],
          triggers: [],
          source: "native",
          skillPath: path.join(temp, "native", "alpha", "SKILL.md"),
          companionFiles: [],
          shadowedSources: [],
          settingsEnabled: true,
          enabled: true,
          providers: [],
        },
        {
          id: "gamma",
          name: "Gamma",
          description: "Native only",
          tags: ["native"],
          triggers: [],
          source: "native",
          skillPath: path.join(temp, "native", "gamma", "SKILL.md"),
          companionFiles: [],
          shadowedSources: [],
          settingsEnabled: true,
          enabled: true,
          providers: [],
        },
      ];

      const layer = makeTestLayer({
        baseDir,
        cwd: projectCwd,
        settingsOverrides: {
          centralSkillRoots: [{ path: extraRoot, enabled: true, label: "Extra" }],
        },
      });

      const result = yield* Effect.gen(function* () {
        const registry = yield* SkillsRegistryService.SkillsRegistryService;
        return yield* registry.listCatalog({
          cwd: projectCwd,
          projectId: ProjectId.make("proj-1"),
          nativeSkills,
        });
      }).pipe(Effect.provide(layer));

      expect(result.skills.map((skill) => skill.name.toLowerCase())).toEqual([
        "alpha",
        "beta",
        "gamma",
      ]);

      const alpha = result.skills.find((skill) => skill.name.toLowerCase() === "alpha")!;
      expect(alpha.source).toBe("project");
      expect(alpha.description).toBe("Project alpha wins");
      expect(alpha.shadowedSources).toContain("central");
      expect(alpha.shadowedSources).toContain("native");

      // Check built-in central frontmatter parsing when project cwd is omitted.
      const centralOnly = yield* Effect.gen(function* () {
        const registry = yield* SkillsRegistryService.SkillsRegistryService;
        return yield* registry.listCatalog();
      }).pipe(Effect.provide(layer));

      const centralAlpha = centralOnly.skills.find((skill) => skill.id === "alpha")!;
      expect(centralAlpha.source).toBe("central");
      expect(centralAlpha.description).toBe("Built-in alpha: colon scalar");
      expect(centralAlpha.tags).toEqual(["core", "docs"]);
      expect(centralAlpha.triggers).toEqual(["alpha-run"]);
      expect(centralAlpha.version).toBe("1.2.0");
      expect(centralAlpha.userInvocable).toBe(true);
      expect(centralAlpha.userInvocationOnly).toBe(false);
      expect(centralAlpha.companionFiles).toEqual(["references/guide.md"]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "rejects traversal paths, absolute paths, Windows drives, UNC paths, and escaping symlinks",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "deva-skills-traversal-" });
      const skillDir = yield* writeSkill(
        path.join(temp, "home", "skills"),
        "safe",
        "---\nname: safe\n---\n# Safe",
        { "references/guide.md": "ok" },
      );
      const outsideSecret = path.join(temp, "secret.txt");
      yield* fs.writeFileString(outsideSecret, "top-secret");
      const escapingLink = path.join(skillDir, "references", "escape.txt");
      yield* fs.symlink(outsideSecret, escapingLink);

      const rejectedPaths = [
        "",
        "../secret.txt",
        "references/../../secret.txt",
        "/etc/passwd",
        "C:\\Windows\\win.ini",
        "c:/Windows/win.ini",
        "\\\\server\\share\\file",
        "references/a\0b.txt",
        "references/guide.md/",
        "references/escape.txt",
      ];

      for (const candidate of rejectedPaths) {
        const exit = yield* SkillsRegistryService.resolveConfinedSkillFile({
          skillRootDir: skillDir,
          relativePath: candidate,
          skillId: "safe",
        }).pipe(Effect.exit);
        expect(Exit.isFailure(exit), `expected rejection for '${candidate}'`).toBe(true);
        if (Exit.isFailure(exit)) {
          const failure = Cause.findError(exit.cause);
          expect(failure._tag).toBe("Success");
          if (failure._tag === "Success") {
            expect(failure.success.code).toBe("path_traversal");
          }
        }
      }

      const ok = yield* SkillsRegistryService.resolveConfinedSkillFile({
        skillRootDir: skillDir,
        relativePath: "references/guide.md",
        skillId: "safe",
      });
      expect(ok.normalizedRelativePath).toBe("references/guide.md");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("includes localRootPath for same-host reads and redacts it for remote reads", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const temp = yield* fs.makeTempDirectoryScoped({ prefix: "deva-skills-remote-" });
    const baseDir = path.join(temp, "home");
    const skillDir = yield* writeSkill(
      path.join(baseDir, "skills"),
      "local-check",
      "---\nname: local-check\n---\n# Local Check",
      { "scripts/run.sh": "echo hi" },
    );
    const layer = makeTestLayer({ baseDir, cwd: temp });

    const [localRead, remoteRead, remoteFile] = yield* Effect.gen(function* () {
      const registry = yield* SkillsRegistryService.SkillsRegistryService;
      return yield* Effect.all([
        registry.readSkill({ id: "local-check", isRemoteSession: false }),
        registry.readSkill({ id: "local-check", isRemoteSession: true }),
        registry.readCompanionFile({
          id: "local-check",
          relativePath: "scripts/run.sh",
          isRemoteSession: true,
        }),
      ]);
    }).pipe(Effect.provide(layer));

    expect(localRead.localRootPath).toBe(yield* fs.realPath(skillDir));
    expect(localRead.companionFilesReadOnly).toBe(false);
    expect("localRootPath" in remoteRead).toBe(false);
    expect(remoteRead.companionFilesReadOnly).toBe(true);
    expect("localRootPath" in remoteFile).toBe(false);
    expect(remoteFile.companionFilesReadOnly).toBe(true);
    expect(remoteFile.content).toBe("echo hi");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "enforces SkillSessionFilter allowlist, denylist, and predicate across list, search, and read",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "deva-skills-filter-" });
      const baseDir = path.join(temp, "home");
      const builtIn = path.join(baseDir, "skills");
      yield* writeSkill(builtIn, "allowed", "---\nname: allowed\ntags: [public]\n---\n# Allowed", {
        "note.txt": "visible",
      });
      yield* writeSkill(builtIn, "denied", "---\nname: denied\ntags: [secret]\n---\n# Denied", {
        "note.txt": "hidden",
      });
      yield* writeSkill(builtIn, "other", "---\nname: other\ntags: [public]\n---\n# Other");

      const layer = makeTestLayer({
        baseDir,
        cwd: temp,
        sessionFilter: {
          allow: ["allowed", "denied"],
          deny: ["DENIED"],
          predicate: (skill) => skill.tags.includes("public"),
        },
      });

      const outcome = yield* Effect.gen(function* () {
        const registry = yield* SkillsRegistryService.SkillsRegistryService;
        const list = yield* registry.listCatalog();
        const search = yield* registry.searchSkills({ query: "denied" });
        const readDenied = yield* registry
          .readSkill({ id: "denied", isRemoteSession: false })
          .pipe(Effect.exit);
        const readFileDenied = yield* registry
          .readCompanionFile({ id: "denied", relativePath: "note.txt", isRemoteSession: false })
          .pipe(Effect.exit);
        return { list, search, readDenied, readFileDenied };
      }).pipe(Effect.provide(layer));

      expect(outcome.list.skills.map((skill) => skill.id)).toEqual(["allowed"]);
      expect(outcome.search).toEqual([]);
      expect(Exit.isFailure(outcome.readDenied)).toBe(true);
      expect(Exit.isFailure(outcome.readFileDenied)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("debounces watch events with TestClock and deduplicates identical content hashes", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const temp = yield* fs.makeTempDirectoryScoped({ prefix: "deva-skills-watch-" });
    const baseDir = path.join(temp, "home");
    const builtIn = path.join(baseDir, "skills");
    const skillDir = yield* writeSkill(builtIn, "live", "---\nname: live\n---\n# v1");
    const watchBackend = makeFakeWatchBackend();
    const layer = makeTestLayer({ baseDir, cwd: temp, watchBackend });

    yield* Effect.gen(function* () {
      const registry = yield* SkillsRegistryService.SkillsRegistryService;
      const events = yield* Queue.unbounded<SkillsRegistryService.SkillsCatalogChange>();
      const consumer = yield* registry.changes.pipe(
        Stream.runForEach((change) => Queue.offer(events, change)),
        Effect.forkScoped,
      );

      // Identical bytes trigger zero change events after debounce.
      yield* fs.writeFileString(path.join(skillDir, "SKILL.md"), "---\nname: live\n---\n# v1");
      watchBackend.emit(builtIn);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("150 millis");
      expect(yield* Queue.size(events)).toBe(0);

      // Rapid edits debounce into one change event when bytes change.
      yield* fs.writeFileString(path.join(skillDir, "SKILL.md"), "---\nname: live\n---\n# v2");
      watchBackend.emit(builtIn);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("100 millis");
      expect(yield* Queue.size(events)).toBe(0);

      yield* fs.writeFileString(path.join(skillDir, "SKILL.md"), "---\nname: live\n---\n# v3");
      watchBackend.emit(builtIn);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("100 millis");
      expect(yield* Queue.size(events)).toBe(0);

      yield* TestClock.adjust("150 millis");
      const change = yield* Queue.take(events);
      expect(change.previousCatalogHash).toBeDefined();
      expect(change.catalogHash).not.toBe(change.previousCatalogHash);
      expect(yield* Queue.size(events)).toBe(0);

      const read = yield* registry.readSkill({ id: "live", isRemoteSession: false });
      expect(read.content).toContain("# v3");
      yield* Fiber.interrupt(consumer);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("blocks symlinked SKILL.md and symlinked skill subdirectories during scanRoot", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const temp = yield* fs.makeTempDirectoryScoped({ prefix: "deva-skills-symlink-scan-" });
    const baseDir = path.join(temp, "home");
    const projectDir = path.join(temp, "project");
    const projectSkillsDir = path.join(projectDir, ".agents", "skills");
    const outsideDir = path.join(temp, "outside-skill");
    const outsideSkillFile = path.join(temp, "outside.md");
    yield* fs.makeDirectory(projectSkillsDir, { recursive: true });
    yield* fs.makeDirectory(outsideDir, { recursive: true });
    yield* fs.writeFileString(
      outsideSkillFile,
      "---\nname: leaked-file\ndescription: outside secret\n---\n# Secret",
    );
    yield* fs.writeFileString(
      path.join(outsideDir, "SKILL.md"),
      "---\nname: leaked-dir\ndescription: outside dir secret\n---\n# Dir Secret",
    );

    // 1. Symlinked SKILL.md inside a skill folder pointing outside.
    const symlinkFileSkillDir = path.join(projectSkillsDir, "symlink-file");
    yield* fs.makeDirectory(symlinkFileSkillDir, { recursive: true });
    yield* fs.symlink(outsideSkillFile, path.join(symlinkFileSkillDir, "SKILL.md"));

    // 2. Symlinked skill directory escaping project .agents/skills root.
    yield* fs.symlink(outsideDir, path.join(projectSkillsDir, "symlink-dir"));

    // 3. Normal legitimate skill in the same root.
    yield* writeSkill(projectSkillsDir, "legit", "---\nname: legit\n---\n# Legit");

    const layer = makeTestLayer({ baseDir, cwd: temp });
    const catalog = yield* Effect.gen(function* () {
      const registry = yield* SkillsRegistryService.SkillsRegistryService;
      return yield* registry.listCatalog({ cwd: projectDir });
    }).pipe(Effect.provide(layer));

    expect(catalog.skills.map((skill) => skill.id)).toEqual(["legit"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "normalizes configured root paths on updateRoots and filters disabled skills before search limit",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "deva-skills-roots-norm-" });
      const baseDir = path.join(temp, "home");
      const customRoot = path.join(temp, "custom-skills");
      yield* writeSkill(
        customRoot,
        "aaa-disabled",
        "---\nname: aaa-disabled\ntags: [ops]\n---\n# A",
      );
      yield* writeSkill(customRoot, "bbb-enabled", "---\nname: bbb-enabled\ntags: [ops]\n---\n# B");

      const layer = makeTestLayer({
        baseDir,
        cwd: temp,
        settingsOverrides: { disabledSkills: ["aaa-disabled"] },
      });

      const outcome = yield* Effect.gen(function* () {
        const registry = yield* SkillsRegistryService.SkillsRegistryService;
        const settingsService = yield* ServerSettings.ServerSettingsService;
        // Trailing separator and duplicate entry should normalize and deduplicate.
        const updated = yield* registry.updateRoots([
          { path: `${customRoot}${path.sep}`, enabled: true, label: "Team" },
          { path: customRoot, enabled: true, label: "Duplicate" },
        ]);
        const savedSettings = yield* settingsService.getSettings;
        const searchEnabled = yield* registry.searchSkills({
          query: "ops",
          limit: 1,
          includeDisabled: false,
        });
        return { updated, savedSettings, searchEnabled };
      }).pipe(Effect.provide(layer));

      const resolvedCustom = path.resolve(customRoot);
      expect(outcome.savedSettings.centralSkillRoots).toEqual([
        { path: resolvedCustom, enabled: true, label: "Team" },
      ]);
      expect(outcome.updated.roots.some((root) => root.path === resolvedCustom)).toBe(true);
      expect(outcome.searchEnabled.map((skill) => skill.id)).toEqual(["bbb-enabled"]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "supports human-verified JIT skill unlocks (turn vs thread scope), explicit prompt extraction, and blocks agent self-unlocks",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "deva-skills-jit-unlock-" });
      const baseDir = path.join(temp, "home");
      const builtIn = path.join(baseDir, "skills");
      yield* writeSkill(builtIn, "in-template", "---\nname: in-template\n---\n# In Template");
      yield* writeSkill(builtIn, "deploy-prod", "---\nname: deploy-prod\n---\n# Deploy Prod", {
        "references/checklist.md": "Check canary first",
      });
      yield* writeSkill(builtIn, "audit-sec", "---\nname: audit-sec\n---\n# Audit Sec");

      const threadId = ThreadId.make("thread-jit-1");
      const layer = makeTestLayer({
        baseDir,
        cwd: temp,
        sessionFilter: { allow: ["in-template"] },
      });

      yield* Effect.gen(function* () {
        const registry = yield* SkillsRegistryService.SkillsRegistryService;
        const filterContext = { threadId, isRemoteSession: false };

        // Before unlock: composer discovery marks filtered skills with templateLocked: true,
        // while default agent listing and reads block them.
        const composerList = yield* registry.listCatalog({
          filterContext,
          includeTemplateLocked: true,
        });
        expect(
          composerList.skills.find((s) => s.id === "in-template")?.templateLocked,
        ).toBeUndefined();
        expect(composerList.skills.find((s) => s.id === "deploy-prod")?.templateLocked).toBe(true);

        const blockedRead = yield* registry
          .readSkill({ id: "deploy-prod", isRemoteSession: false, filterContext })
          .pipe(Effect.exit);
        expect(Exit.isFailure(blockedRead)).toBe(true);

        // Human WS inspection / `:` trigger can read a template-locked skill with includeTemplateLocked: true.
        const humanInspectRead = yield* registry.readSkill({
          id: "deploy-prod",
          isRemoteSession: true,
          filterContext,
          includeTemplateLocked: true,
        });
        expect(humanInspectRead.content).toContain("# Deploy Prod");
        expect(humanInspectRead.skill.templateLocked).toBe(true);

        // Empty targets fail closed with unauthorized_unlock on both grant and resolve helpers.
        const emptyTargetGrant = yield* registry
          .grantJitSkillUnlock({
            target: {},
            skillNames: ["deploy-prod"],
            scope: "turn",
            provenance: "human",
          })
          .pipe(Effect.exit);
        expect(Exit.isFailure(emptyTargetGrant)).toBe(true);
        const emptyTargetResolve = yield* SkillsRegistryService.resolveExplicitHumanSkillUnlocks(
          "No skills mentioned here",
          registry,
          { target: { sessionId: "   " }, provenance: "human" },
        ).pipe(Effect.exit);
        expect(Exit.isFailure(emptyTargetResolve)).toBe(true);
        if (Exit.isFailure(emptyTargetResolve)) {
          const failure = Cause.findError(emptyTargetResolve.cause);
          expect(failure._tag).toBe("Success");
          if (failure._tag === "Success" && failure.success._tag === "SkillsRegistryError") {
            expect(failure.success.code).toBe("unauthorized_unlock");
          }
        }

        // Agent or system provenance cannot self-unlock.
        const agentGrantExit = yield* registry
          .grantJitSkillUnlock({
            target: { threadId },
            skillNames: ["deploy-prod"],
            scope: "turn",
            provenance: "agent",
          })
          .pipe(Effect.exit);
        expect(Exit.isFailure(agentGrantExit)).toBe(true);
        if (Exit.isFailure(agentGrantExit)) {
          const failure = Cause.findError(agentGrantExit.cause);
          expect(failure._tag).toBe("Success");
          if (failure._tag === "Success") {
            expect(failure.success.code).toBe("unauthorized_unlock");
          }
        }

        const agentResolveExit = yield* SkillsRegistryService.resolveExplicitHumanSkillUnlocks(
          "Please run $deploy-prod now",
          registry,
          { target: { threadId }, provenance: "agent" },
        ).pipe(Effect.exit);
        expect(Exit.isFailure(agentResolveExit)).toBe(true);

        const stillBlocked = yield* registry
          .readSkill({ id: "deploy-prod", isRemoteSession: false, filterContext })
          .pipe(Effect.exit);
        expect(Exit.isFailure(stillBlocked)).toBe(true);

        // Human explicit $skill mention unlocks turn-scoped skill and returns SKILL.md immediately.
        const turnUnlock = yield* SkillsRegistryService.resolveExplicitHumanSkillUnlocks(
          "Please run $deploy-prod now",
          registry,
          { target: { threadId }, provenance: "human", scope: "turn" },
        );
        expect(turnUnlock.unlockedNames).toContain("deploy-prod");
        expect(turnUnlock.documents.map((doc) => doc.skill.id)).toEqual(["deploy-prod"]);
        expect(turnUnlock.documents[0]?.content).toContain("# Deploy Prod");

        // Human explicit /skill:<name> mention with thread scope persists across turns.
        const threadUnlock = yield* SkillsRegistryService.resolveExplicitHumanSkillUnlocks(
          "Run /skill:audit-sec on this PR",
          registry,
          { target: { threadId }, provenance: "human", scope: "thread" },
        );
        expect(threadUnlock.unlockedNames).toContain("audit-sec");
        expect(threadUnlock.documents[0]?.content).toContain("# Audit Sec");

        // Both are now readable and no longer templateLocked.
        const unlockedComposerList = yield* registry.listCatalog({
          filterContext,
          includeTemplateLocked: true,
        });
        expect(
          unlockedComposerList.skills.find((s) => s.id === "deploy-prod")?.templateLocked,
        ).toBeUndefined();
        const unlockedFile = yield* registry.readCompanionFile({
          id: "deploy-prod",
          relativePath: "references/checklist.md",
          isRemoteSession: false,
          filterContext,
        });
        expect(unlockedFile.content).toBe("Check canary first");

        // Clearing turn unlocks expires deploy-prod ("turn") while keeping audit-sec ("thread").
        yield* registry.clearTurnJitSkillUnlocks({ threadId });

        const expiredTurnRead = yield* registry
          .readSkill({ id: "deploy-prod", isRemoteSession: false, filterContext })
          .pipe(Effect.exit);
        expect(Exit.isFailure(expiredTurnRead)).toBe(true);

        const persistedThreadRead = yield* registry.readSkill({
          id: "audit-sec",
          isRemoteSession: false,
          filterContext,
        });
        expect(persistedThreadRead.content).toContain("# Audit Sec");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
);
