import {
  type CentralSkillSummary,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  centralSkillSummaryToProviderSkill,
  createProviderWorkspaceSnapshotRefreshAtomFamily,
  dedupeSlashMenuItems,
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  mergeRegistryAndProviderSkills,
  providerSkillInstructions,
  isProviderWorkspaceSnapshotScanning,
  resolveProviderMentionSkillsForCwd,
  resolveProviderSkillSourceKind,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
  resolveProvidersForCwd,
} from "./providerSkills.ts";

const provider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [{ name: "global" }],
  skills: [{ name: "global", path: "/global/SKILL.md", enabled: true }],
  workspaceSnapshots: [
    {
      cwd: "/workspace/project-a",
      checkedAt: "2026-01-01T00:01:00.000Z",
      slashCommands: [{ name: "project" }],
      skills: [{ name: "project", path: "/workspace/project-a/SKILL.md", enabled: true }],
    },
  ],
} satisfies ServerProvider;

describe("providerSkillInstructions", () => {
  it.each([
    [
      "---\nname: verify\ndescription: Verification reminder\n---\nRun the relevant checks.\n",
      "Run the relevant checks.",
    ],
    ["\uFEFF---\r\nname: verify\r\n...\r\nRead the diff.\r\n", "Read the diff."],
    ["Read the diff.\n\n---\n\nRun checks.", "Read the diff.\n\n---\n\nRun checks."],
    ["---\nname: empty\n---\n", null],
  ])("inserts the instruction body from %j", (contents, expected) => {
    expect(providerSkillInstructions({ contents: contents!, truncated: false })).toBe(expected);
  });

  it("refuses missing or partial instructions", () => {
    expect(providerSkillInstructions({ contents: "partial", truncated: true })).toBeNull();
    expect(providerSkillInstructions({ contents: "", truncated: false, exists: false })).toBeNull();
  });
});

describe("getProviderSkillsForSlashMenu", () => {
  it("keeps an enabled skill when a disabled duplicate appears first", () => {
    const enabledSkill = {
      name: "babysit-pr",
      path: "/Users/matt/.agents/skills/babysit-pr/SKILL.md",
      enabled: true,
    };
    const skills = [
      {
        name: "babysit-pr",
        path: "/Users/matt/.codex/skills/babysit-pr/SKILL.md",
        enabled: false,
      },
      enabledSkill,
    ];

    expect(getProviderSkillsForSlashMenu(skills, true)).toEqual([enabledSkill]);
  });
});

describe("getProviderSlashCommandsForSlashMenu", () => {
  // Claude Code reports each user-invocable skill both as a skill and as a native command.
  const skills = [
    { name: "pstack:bro", path: "/plugins/pstack/skills/bro/SKILL.md", enabled: true },
  ];
  const slashCommands = [{ name: "pstack:bro", description: "(pstack) bro" }, { name: "compact" }];

  it("hides a skill's same-named command when skills are hidden from the slash menu", () => {
    expect(getProviderSkillsForSlashMenu(skills, false)).toEqual([]);
    expect(
      getProviderSlashCommandsForSlashMenu(
        slashCommands,
        skills,
        ProviderDriverKind.make("claudeAgent"),
        false,
      ),
    ).toEqual([{ name: "compact" }]);
  });

  it("prefers a matching native Antigravity command and keeps the skill as a fallback", () => {
    const driver = ProviderDriverKind.make("antigravity");
    const skill = { name: "review", path: "/review/SKILL.md", enabled: true };
    const command = { name: "Review" };
    const skillItem = { type: "skill", skill };
    const commandItem = { type: "provider-slash-command", command };

    expect(getProviderSlashCommandsForSlashMenu([command], [skill], driver)).toEqual([command]);
    expect(dedupeSlashMenuItems([skillItem, commandItem])).toEqual([commandItem]);
    expect(dedupeSlashMenuItems([skillItem])).toEqual([skillItem]);
    expect(getProviderSlashCommandsForSlashMenu([command], [skill], driver, false)).toEqual([]);
  });
});

describe("workspace provider snapshots", () => {
  it("uses the cwd snapshot after a provider session has populated it", () => {
    expect(resolveProviderSkillsForCwd(provider, "/workspace/project-a")).toEqual([
      { name: "project", path: "/workspace/project-a/SKILL.md", enabled: true },
    ]);
    expect(resolveProviderSlashCommandsForCwd(provider, "/workspace/project-a")).toEqual([
      { name: "project" },
    ]);
  });

  it("links sent messages by retained name until the folder's own scan answers", () => {
    const retained = [
      {
        instanceId: provider.instanceId,
        checkedAt: "2026-01-01T00:02:00.000Z",
        skills: [{ name: "land" }],
      },
    ];
    const perFolder = { ...provider, skills: [] } satisfies ServerProvider;

    // The name alone: another folder's file and description may not be this folder's.
    expect(resolveProviderMentionSkillsForCwd(perFolder, "/workspace/project-b", retained)).toEqual(
      [{ name: "land" }],
    );
    expect(resolveProviderSkillsForCwd(perFolder, "/workspace/project-b")).toEqual([]);
    expect(resolveProviderMentionSkillsForCwd(perFolder, "/workspace/project-a", retained)).toBe(
      provider.workspaceSnapshots[0]?.skills,
    );
    expect(resolveProviderMentionSkillsForCwd(provider, "/workspace/project-b", retained)).toBe(
      provider.skills,
    );
  });

  it("keeps the machine snapshot before this cwd has a provider snapshot", () => {
    expect(resolveProviderSkillsForCwd(provider, "/workspace/project-b")).toEqual(provider.skills);
    expect(resolveProviderSlashCommandsForCwd(provider, null)).toEqual(provider.slashCommands);
  });

  it("lists a project's own models only for that project", () => {
    const projectModel = {
      slug: "uni/medium-gpt",
      name: "Medium GPT",
      isCustom: false,
      capabilities: null,
    } satisfies ServerProvider["models"][number];
    const withProjectModels = {
      ...provider,
      workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
        ...snapshot,
        models: [projectModel],
      })),
    } satisfies ServerProvider;
    const providers = [provider, withProjectModels];

    expect(resolveProvidersForCwd(providers, "/workspace/project-a").map((p) => p.models)).toEqual([
      [],
      [projectModel],
    ]);
    expect(resolveProvidersForCwd(providers, "/workspace/project-a")[0]).toBe(provider);
    expect(resolveProvidersForCwd(providers, "/workspace/project-b")).toBe(providers);
  });
});

describe("provider workspace snapshot refresh atom", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const cwd = "/workspace/project-a";
  const environmentId = EnvironmentId.make("env");
  const withSnapshot = (
    checkedAt: string,
    slashCommandsPending?: boolean,
    fallbackCwd?: string,
  ): ReadonlyArray<ServerProvider> => [
    {
      ...provider,
      workspaceSnapshots: [
        {
          ...provider.workspaceSnapshots[0]!,
          ...(fallbackCwd === undefined ? {} : { fallbackCwd }),
          checkedAt,
          ...(slashCommandsPending ? { slashCommandsPending } : {}),
        },
      ],
    },
  ];
  const noSnapshot: ReadonlyArray<ServerProvider> = [{ ...provider, workspaceSnapshots: [] }];

  type Response = () =>
    | ReadonlyArray<ServerProvider>
    | null
    | Promise<ReadonlyArray<ServerProvider> | null>;

  function setup(
    initialProviders: ReadonlyArray<ServerProvider>,
    initialResponses?: Response[],
    // The client drops a reply whose provider changed while it was in flight.
    options?: { readonly droppedReplies?: number },
  ) {
    let droppedReplies = options?.droppedReplies ?? 0;
    const providersAtom = Atom.make<ReadonlyArray<ServerProvider> | null>(initialProviders);
    const responses: Response[] = [...(initialResponses ?? [])];
    const run = vi.fn(() =>
      Effect.promise(async () => (responses.shift() ?? (() => null))()).pipe(
        Effect.flatMap((providers) => {
          if (providers === null) return Effect.fail("offline");
          if (droppedReplies > 0) droppedReplies -= 1;
          else registry.set(providersAtom, providers);
          return Effect.succeed({ providers });
        }),
      ),
    );
    const family = createProviderWorkspaceSnapshotRefreshAtomFamily({
      providers: () => providersAtom,
      refreshProviders: { label: "refresh", run },
    });
    const registry = AtomRegistry.make();
    const atom = family({ environmentId, instanceId: provider.instanceId, cwd });
    const unmount = registry.mount(atom);
    return { registry, atom, family, providersAtom, responses, run, unmount };
  }

  it("scans a missing snapshot once and skips a repeat inside the TTL", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:00.000Z") });
    const { registry, atom, family, responses, run, unmount } = setup(noSnapshot);
    // A second composer on the same target shares the scan.
    registry.mount(family({ environmentId, instanceId: provider.instanceId, cwd }))();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(expect.anything(), {
      environmentId,
      input: { instanceId: provider.instanceId, cwd },
    });
    responses.push(() => withSnapshot("2026-01-01T00:00:00.000Z"));
    await vi.advanceTimersByTimeAsync(0);
    registry.refresh(atom);
    expect(run).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("does not rescan a current snapshot, and rescans once it ages past the TTL", () => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T00:01:00.000Z") });
    const { registry, atom, run, unmount } = setup(withSnapshot("2026-01-01T00:00:00.000Z"));
    expect(run).not.toHaveBeenCalled();
    vi.setSystemTime(Date.parse("2026-01-01T00:05:00.000Z"));
    registry.refresh(atom);
    expect(run).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("asks again for a fallback snapshot on a later check, inside the TTL", async () => {
    const start = "2026-01-01T00:00:00.000Z";
    vi.useFakeTimers({ now: Date.parse(start) });
    const fallback = withSnapshot(start, false, "/workspace");
    const { registry, atom, run, unmount } = setup(fallback, [
      () => fallback,
      () => withSnapshot("2026-01-01T00:00:10.000Z"),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    registry.refresh(atom);
    expect(run).toHaveBeenCalledTimes(1);

    // Time alone asks nothing: only a check does.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    registry.refresh(atom);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);

    // The folder's own snapshot is held for the TTL again.
    await vi.advanceTimersByTimeAsync(10_000);
    registry.refresh(atom);
    expect(run).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("cools down a failed scan, then retries on its own while the scan stays pending", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:00.000Z") });
    const { registry, atom, run, unmount } = setup(withSnapshot("2026-01-01T00:00:00.000Z", true));
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    registry.refresh(atom);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    unmount();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops retrying after three failed scans until the TTL lapses", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:00.000Z") });
    const { registry, atom, run, unmount } = setup(withSnapshot("2026-01-01T00:00:00.000Z", true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(3);
    registry.refresh(atom);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    vi.setSystemTime(Date.parse("2026-01-01T00:10:00.000Z"));
    registry.refresh(atom);
    expect(run).toHaveBeenCalledTimes(4);
    unmount();
  });

  it("reports skills loading while a missing snapshot is scanned, until it arrives", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:00.000Z") });
    const scanned = withSnapshot("2026-01-01T00:00:00.000Z");
    const { registry, atom, providersAtom, unmount } = setup(noSnapshot, [() => scanned]);
    expect(isProviderWorkspaceSnapshotScanning(registry.get(atom))).toBe(true);
    registry.set(providersAtom, scanned);
    await vi.advanceTimersByTimeAsync(0);
    expect(isProviderWorkspaceSnapshotScanning(registry.get(atom))).toBe(false);
    unmount();
  });
});

describe("mergeRegistryAndProviderSkills and resolveProviderSkillSourceKind", () => {
  function summary(
    overrides: Partial<CentralSkillSummary> &
      Pick<CentralSkillSummary, "id" | "name" | "source" | "skillPath">,
  ): CentralSkillSummary {
    return {
      tags: [],
      triggers: [],
      companionFiles: [],
      shadowedSources: [],
      settingsEnabled: true,
      enabled: true,
      providers: [],
      ...overrides,
    };
  }

  it("maps central summaries and resolves central, project, and native source kinds", () => {
    const central = centralSkillSummaryToProviderSkill(
      summary({
        id: "central:deploy",
        name: "deploy",
        description: "  Deploy helper  ",
        source: "central",
        skillPath: "/home/dev/.deva-code/skills/deploy/SKILL.md",
        userInvocable: true,
        userInvocationOnly: true,
      }),
    );
    expect(central).toEqual({
      name: "deploy",
      description: "Deploy helper",
      path: "/home/dev/.deva-code/skills/deploy/SKILL.md",
      scope: "central",
      source: "central",
      enabled: true,
      userInvocable: true,
      userInvocationOnly: true,
    });
    expect(resolveProviderSkillSourceKind(central)).toBe("central");
    expect(
      resolveProviderSkillSourceKind({
        path: "/repo/.agents/skills/review/SKILL.md",
        source: "project",
      }),
    ).toBe("project");
    expect(
      resolveProviderSkillSourceKind({
        path: "/Users/dev/.codex/plugins/demo/SKILL.md",
        source: "native",
      }),
    ).toBe("app");
    expect(
      resolveProviderSkillSourceKind({
        path: "/Users/dev/.codex/skills/custom/SKILL.md",
        scope: "personal",
        source: "native",
      }),
    ).toBe("personal");
  });

  it("merges with strict project > central > native precedence and zero duplicates", () => {
    const registrySkills = [
      summary({
        id: "central:deploy",
        name: "Deploy",
        description: "Central deploy",
        source: "central",
        skillPath: "/central/deploy/SKILL.md",
      }),
      summary({
        id: "project:deploy",
        name: "deploy",
        description: "Project deploy",
        source: "project",
        skillPath: "/repo/.agents/skills/deploy/SKILL.md",
      }),
      summary({
        id: "central:disabled-override",
        name: "Lint",
        source: "central",
        skillPath: "/central/lint/SKILL.md",
        enabled: false,
      }),
      summary({
        id: "central:notes",
        name: "notes",
        source: "central",
        skillPath: "/central/notes/SKILL.md",
      }),
    ];
    const providerSkills = [
      {
        name: "DEPLOY",
        description: "Native deploy",
        path: "/native/deploy/SKILL.md",
        enabled: true,
      },
      {
        name: "lint",
        description: "Native lint",
        path: "/native/lint/SKILL.md",
        enabled: true,
      },
      {
        name: "native-only",
        description: "Native helper",
        path: "/native/only/SKILL.md",
        enabled: true,
      },
    ];

    const merged = mergeRegistryAndProviderSkills(registrySkills, providerSkills);
    expect(merged.map((skill) => skill.name.toLowerCase())).toEqual([
      "deploy",
      "lint",
      "notes",
      "native-only",
    ]);
    expect(merged[0]).toMatchObject({
      description: "Project deploy",
      source: "project",
      enabled: true,
    });
    expect(merged[1]).toMatchObject({
      source: "central",
      enabled: false,
    });
    expect(merged[2]).toMatchObject({
      source: "central",
      enabled: true,
    });
    expect(merged[3]).toMatchObject({
      name: "native-only",
      source: "native",
      enabled: true,
    });
  });

  it("excludes foreign native registry entries, preserves native metadata, and propagates disabled native status", () => {
    const registrySkills = [
      summary({
        id: "foreign-claude-skill",
        name: "foreign-claude-skill",
        description: "Only exists in Claude",
        source: "native",
        skillPath: "/claude/skills/foreign/SKILL.md",
      }),
      summary({
        id: "local-native",
        name: "local-native",
        description: "Stripped registry copy",
        source: "native",
        skillPath: "/codex/skills/local-native/SKILL.md",
        enabled: true,
      }),
      summary({
        id: "muted-native",
        name: "MUTED-NATIVE",
        source: "native",
        skillPath: "/codex/skills/muted-native/SKILL.md",
        enabled: false,
      }),
    ];
    const providerSkills = [
      {
        name: "local-native",
        displayName: "Local Native Display",
        shortDescription: "Short native summary",
        description: "Full native description",
        path: "/codex/skills/local-native/SKILL.md",
        scope: "personal",
        enabled: true,
      },
      {
        name: "muted-native",
        description: "Disabled via settings",
        path: "/codex/skills/muted-native/SKILL.md",
        scope: "personal",
        enabled: true,
      },
    ];

    const merged = mergeRegistryAndProviderSkills(registrySkills, providerSkills);
    expect(merged.map((skill) => skill.name)).toEqual(["local-native", "muted-native"]);
    expect(merged[0]).toMatchObject({
      name: "local-native",
      displayName: "Local Native Display",
      shortDescription: "Short native summary",
      scope: "personal",
      source: "native",
      enabled: true,
    });
    expect(merged[1]).toMatchObject({
      name: "muted-native",
      source: "native",
      enabled: false,
    });
  });

  it("preserves templateLocked on central/project skills for Unlock on send composer badges", () => {
    const merged = mergeRegistryAndProviderSkills(
      [
        summary({
          id: "deploy-prod",
          name: "deploy-prod",
          source: "central",
          skillPath: "/central/deploy-prod/SKILL.md",
          templateLocked: true,
        }),
        summary({
          id: "active-skill",
          name: "active-skill",
          source: "project",
          skillPath: "/repo/.agents/skills/active-skill/SKILL.md",
        }),
      ],
      [],
    );
    expect(merged.find((skill) => skill.name === "deploy-prod")?.templateLocked).toBe(true);
    expect(merged.find((skill) => skill.name === "active-skill")?.templateLocked).toBeUndefined();
  });
});
