import "~/index.css";

import {
  buildMainMergeGrant,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  IsoDateTime,
  NonNegativeInt,
  resolveMainMergeGrant,
  ThreadId,
  type GovernanceRoleId,
  type RoleDefinition,
  type ThreadConstitution,
} from "@deva/contracts";
import type { OwnerMergeRuleThreadCandidate } from "@deva/client-runtime/state/merge-rules";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { EnvironmentPresentation } from "../../state/environments";
import { threadGovernanceEnvironment } from "../../state/threadGovernance";
import { GovernanceSettings, KillSwitchControl, OwnerMergeRulesList } from "./GovernanceSettings";
import { resolveScopedSettingsTargets, selectScopedSettingsEnvironments } from "./scopedSettings";
import { resolveSettingsScope, type SettingsScopeSearch } from "./settingsScope";
import { SettingsScopeContext } from "./SettingsScopeContext";
import { CustomRolesEditor, RolePromptsEditor } from "./ThreadRolesSettings";

const FORBIDDEN_MERGE_WORDS =
  /\b(?:governance|governed|policy|policies|grant|grants|granted|kill switch)\b/i;

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const EMPTY_CONSTITUTION_ATOM = Atom.make<ThreadConstitution | null>(null);
const STUB_CONSTITUTION_ENV = {
  cachedAtom: () => EMPTY_CONSTITUTION_ATOM,
};

function makeOwnerCandidate(
  overrides: Partial<Omit<OwnerMergeRuleThreadCandidate, "id">> & {
    readonly id: string;
    readonly title: string;
  },
): OwnerMergeRuleThreadCandidate {
  return {
    environmentId: ENV_LOCAL,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    constitutionSummary: {
      threadRole: "owner",
      revision: 1,
      promptRevision: 1,
      hasThreadDoc: false,
    },
    ...overrides,
    id: ThreadId.make(overrides.id),
  };
}

type PromptPatch = Partial<Record<GovernanceRoleId, string>>;

/** Applies each patch the way the server does: the prompt record merges. */
function PromptsHarness(props: { readonly onPatch: (patch: PromptPatch) => void }) {
  const [overrides, setOverrides] = useState<PromptPatch>(
    DEFAULT_SERVER_SETTINGS.threadRoleDefaultPrompts,
  );
  return (
    <RolePromptsEditor
      overrides={overrides}
      scopeKey="env"
      onChange={(patch) => {
        props.onPatch(patch);
        setOverrides({ ...overrides, ...patch });
      }}
    />
  );
}

function CustomRolesHarness(props: {
  readonly onRoles: (roles: ReadonlyArray<RoleDefinition>) => void;
}) {
  const [roles, setRoles] = useState<ReadonlyArray<RoleDefinition>>([]);
  return (
    <CustomRolesEditor
      roles={roles}
      onChange={(next) => {
        props.onRoles(next);
        setRoles(next);
      }}
    />
  );
}

/** The settings stream confirms the switch after the RPC, so the saved value follows it. */
function KillSwitchHarness(props: { readonly onSetPaused: (paused: boolean) => void }) {
  const [savedPaused, setSavedPaused] = useState(false);
  return (
    <KillSwitchControl
      savedPaused={savedPaused}
      canSet
      onSetPaused={async (paused) => {
        props.onSetPaused(paused);
        setSavedPaused(paused);
        return true;
      }}
    />
  );
}

function makeScopeEnvironment(input: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly phase: "offline" | "connecting" | "connected";
}): EnvironmentPresentation {
  return {
    environmentId: input.environmentId,
    label: input.label,
    displayUrl: null,
    relayManaged: false,
    pinned: false,
    refusedRouteIds: [],
    entry: {} as EnvironmentPresentation["entry"],
    connection: { phase: input.phase, error: null, traceId: null },
    serverConfig:
      input.phase === "connected"
        ? ({
            settings: DEFAULT_SERVER_SETTINGS,
            environment: { databaseMigration: 175, platform: { machine: "server" } },
          } as EnvironmentPresentation["serverConfig"])
        : null,
  };
}

function makeSettingsScopeValue(
  environments: ReadonlyArray<EnvironmentPresentation>,
  search: SettingsScopeSearch,
) {
  const scope = resolveSettingsScope(search, [], environments);
  const selected = selectScopedSettingsEnvironments(scope, environments, ENV_LOCAL);
  const targets = resolveScopedSettingsTargets(scope, selected.connectedEnvironments);
  const target =
    targets.find((candidate) => candidate.environmentId === selected.environment?.environmentId) ??
    targets[0] ??
    null;
  return {
    scope,
    groups: [],
    search,
    ...selected,
    targets,
    target,
    singleEnvironment: false,
    deviceOnly: false,
    selectScope: () => {},
  };
}

describe("Settings roles and governance", () => {
  it("edits a built-in role prompt, shows its diff, and resets it to the shipped default", async () => {
    const onPatch = vi.fn<(patch: PromptPatch) => void>();
    await using _screen = await render(<PromptsHarness onPatch={onPatch} />);

    for (const role of ["None", "Owner", "Orch", "Worker", "Reviewer"]) {
      await expect
        .element(page.getByRole("textbox", { name: `${role} default prompt` }))
        .toBeVisible();
    }
    const owner = page.getByRole("textbox", { name: "Owner default prompt" });
    await expect.element(owner).toHaveValue(GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner);
    await expect
      .element(page.getByRole("button", { name: "Reset Owner prompt to default" }))
      .toBeDisabled();

    await owner.fill("Own the product.");
    await userEvent.tab();
    expect(onPatch).toHaveBeenLastCalledWith({ owner: "Own the product." });

    const ownerRow = page
      .getByRole("textbox", { name: "Owner default prompt" })
      .element()
      .closest("[data-role-prompt]") as HTMLElement;
    await expect.element(page.elementLocator(ownerRow).getByText("Edited")).toBeVisible();
    await page
      .elementLocator(ownerRow)
      .getByRole("button", { name: "Diff vs shipped default" })
      .click();
    await expect
      .element(
        page.elementLocator(ownerRow).getByText(`- ${GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner}`),
      )
      .toBeVisible();
    await expect
      .element(page.elementLocator(ownerRow).getByText("+ Own the product."))
      .toBeVisible();

    await page.getByRole("button", { name: "Reset Owner prompt to default" }).click();
    expect(onPatch).toHaveBeenLastCalledWith({ owner: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner });
    await expect
      .element(page.getByRole("textbox", { name: "Owner default prompt" }))
      .toHaveValue(GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner);
  });

  it("creates a custom role whose deny toggles only narrow its base authority", async () => {
    const onRoles = vi.fn<(roles: ReadonlyArray<RoleDefinition>) => void>();
    await using _screen = await render(<CustomRolesHarness onRoles={onRoles} />);

    await page.getByRole("textbox", { name: "New custom role name" }).fill("Release Orch");
    await page.getByRole("combobox", { name: "Base role" }).click();
    await page.getByRole("option", { name: "Orch" }).click();
    await page.getByRole("button", { name: "Add custom role" }).click();

    expect(onRoles).toHaveBeenLastCalledWith([
      { id: "release-orch", name: "Release Orch", baseRole: "orch", deny: [], prompt: "" },
    ]);
    await expect
      .element(page.getByText("Inherited: Write allowed, merge allowed, spawn allowed."))
      .toBeVisible();

    await page.getByRole("switch", { name: "Deny merge" }).click();
    expect(onRoles.mock.lastCall?.[0].at(0)?.deny).toEqual(["merge"]);
    await expect
      .element(page.getByText("Effective: Write allowed, merge denied, spawn allowed."))
      .toBeVisible();
    // The inherited line stays read-only: a deny never changes what the base role allows.
    await expect
      .element(page.getByText("Inherited: Write allowed, merge allowed, spawn allowed."))
      .toBeVisible();

    await page.getByRole("button", { name: "Delete Release Orch" }).click();
    expect(onRoles).toHaveBeenLastCalledWith([]);
  });

  it("pauses and resumes main merges and disables the button without permission", async () => {
    const onSetPaused = vi.fn<(paused: boolean) => void>();
    await using screen = await render(<KillSwitchHarness onSetPaused={onSetPaused} />);

    await expect.element(page.getByText("Active", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Pause main merges" }).click();
    await expect.element(page.getByText("Paused", { exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toMatch(FORBIDDEN_MERGE_WORDS);
    await page.getByRole("button", { name: "Resume main merges" }).click();
    await expect.element(page.getByText("Active", { exact: true })).toBeVisible();
    expect(onSetPaused.mock.calls).toEqual([[true], [false]]);

    const blockedSetPaused = vi.fn<(paused: boolean) => Promise<boolean>>(async () => true);
    await screen.rerender(
      <KillSwitchControl savedPaused={false} canSet={false} onSetPaused={blockedSetPaused} />,
    );
    await expect.element(page.getByRole("button", { name: "Pause main merges" })).toBeDisabled();
    expect(blockedSetPaused).not.toHaveBeenCalled();
  });

  it("lists active then settled Owners for one machine, opens their Constitution, and avoids retired merge words", async () => {
    const registry = AtomRegistry.make();
    const opened: Array<ThreadId> = [];
    const threads: ReadonlyArray<OwnerMergeRuleThreadCandidate> = [
      makeOwnerCandidate({
        id: "owner-settled",
        title: "Owner: Billing",
        settledOverride: "settled",
        constitutionSummary: {
          threadRole: "owner",
          revision: 1,
          promptRevision: 1,
          hasThreadDoc: false,
          mainMergePreset: "autonomous",
        },
      }),
      makeOwnerCandidate({
        id: "owner-shop",
        title: "Owner: Shop",
        constitutionSummary: {
          threadRole: "owner",
          revision: 1,
          promptRevision: 1,
          hasThreadDoc: false,
          mainMergePreset: "standard",
        },
      }),
      makeOwnerCandidate({ id: "owner-docs", title: "Owner: Docs" }),
      makeOwnerCandidate({
        id: "owner-archived",
        title: "Owner: Archived",
        archivedAt: "2026-12-20T00:00:00.000Z",
      }),
      makeOwnerCandidate({
        id: "owner-remote",
        title: "Owner: Remote",
        environmentId: ENV_REMOTE,
      }),
    ];

    try {
      await using screen = await render(
        <RegistryContext.Provider value={registry}>
          <OwnerMergeRulesList
            environmentId={ENV_LOCAL}
            threads={threads}
            machinePaused={false}
            serverPresetSupport="supported"
            customRoles={[]}
            constitutionEnvironment={STUB_CONSTITUTION_ENV}
            onOpenOwner={(threadId) => opened.push(threadId)}
          />
        </RegistryContext.Provider>,
      );

      const buttons = [...screen.container.querySelectorAll<HTMLButtonElement>("button")];
      expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
        "Owner: Docs. Human only. You approve each merge into main. Default.",
        "Owner: Shop. Standard. At most 400 changed lines and 3 automatic merges a day. CI, coverage, and independent review must pass. Set in: this thread.",
        "Owner: Billing. Settled. Autonomous. Merges into main without asking you, when its saved requirements pass. Set in: this thread.",
      ]);
      expect(screen.container.textContent).not.toContain("Owner: Archived");
      expect(screen.container.textContent).not.toContain("Owner: Remote");
      expect(screen.container.textContent).not.toMatch(FORBIDDEN_MERGE_WORDS);

      await page.elementLocator(buttons[1]!).click();
      expect(opened).toEqual([ThreadId.make("owner-shop")]);
    } finally {
      registry.dispose();
    }
  });

  it("ignores a stale cached constitution when the summary revision is higher and uses a newer cache", async () => {
    const registry = AtomRegistry.make();
    const stamp = { updatedAt: "2026-12-24T00:00:00.000Z", updatedBy: "user" };
    const staleAtom = Atom.make<ThreadConstitution | null>({
      threadId: ThreadId.make("owner-stale"),
      threadRole: "owner",
      stakeholders: [],
      mainMergeGrant: buildMainMergeGrant("human_only", stamp),
      promptSnapshot: "",
      promptRevision: NonNegativeInt.make(1),
      promptSourceHash: "",
      threadDoc: "",
      revision: NonNegativeInt.make(1),
      updatedAt: IsoDateTime.make(stamp.updatedAt),
    });
    const freshAtom = Atom.make<ThreadConstitution | null>({
      threadId: ThreadId.make("owner-fresh"),
      threadRole: "owner",
      stakeholders: [],
      mainMergeGrant: resolveMainMergeGrant(
        { preset: "autonomous", requireChecksPassing: false },
        stamp,
      ),
      promptSnapshot: "",
      promptRevision: NonNegativeInt.make(1),
      promptSourceHash: "",
      threadDoc: "",
      revision: NonNegativeInt.make(4),
      updatedAt: IsoDateTime.make(stamp.updatedAt),
    });
    const constitutionEnvironment = {
      cachedAtom: (ref: { readonly threadId: ThreadId }) =>
        ref.threadId === ThreadId.make("owner-stale")
          ? staleAtom
          : ref.threadId === ThreadId.make("owner-fresh")
            ? freshAtom
            : EMPTY_CONSTITUTION_ATOM,
    };

    try {
      await using screen = await render(
        <RegistryContext.Provider value={registry}>
          <OwnerMergeRulesList
            environmentId={ENV_LOCAL}
            threads={[
              makeOwnerCandidate({
                id: "owner-stale",
                title: "Owner: Stale Cache",
                constitutionSummary: {
                  threadRole: "owner",
                  revision: NonNegativeInt.make(3),
                  promptRevision: NonNegativeInt.make(1),
                  hasThreadDoc: false,
                  mainMergePreset: "standard",
                },
              }),
              makeOwnerCandidate({
                id: "owner-fresh",
                title: "Owner: Fresh Cache",
                constitutionSummary: {
                  threadRole: "owner",
                  revision: NonNegativeInt.make(2),
                  promptRevision: NonNegativeInt.make(1),
                  hasThreadDoc: false,
                  mainMergePreset: "standard",
                },
              }),
            ]}
            machinePaused={false}
            serverPresetSupport="supported"
            customRoles={[]}
            constitutionEnvironment={constitutionEnvironment}
            onOpenOwner={() => {}}
          />
        </RegistryContext.Provider>,
      );

      const buttons = [...screen.container.querySelectorAll<HTMLButtonElement>("button")];
      expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
        "Owner: Fresh Cache. Autonomous (custom). Merges into main without asking you, with custom requirements: CI checks off. Set in: this thread.",
        "Owner: Stale Cache. Standard. At most 400 changed lines and 3 automatic merges a day. CI, coverage, and independent review must pass. Set in: this thread.",
      ]);
    } finally {
      registry.dispose();
    }
  });

  it("shows Paused, empty, loading, older-server, and custom-role states without false rules", async () => {
    const registry = AtomRegistry.make();
    const shop = makeOwnerCandidate({
      id: "owner-shop",
      title: "Owner: Shop",
      constitutionSummary: {
        threadRole: "owner",
        revision: 1,
        promptRevision: 1,
        hasThreadDoc: false,
        mainMergePreset: "standard",
      },
    });
    const settledBilling = makeOwnerCandidate({
      id: "owner-billing",
      title: "Owner: Billing",
      settledOverride: "settled",
      constitutionSummary: {
        threadRole: "owner",
        revision: 1,
        promptRevision: 1,
        hasThreadDoc: false,
        mainMergePreset: "strict",
      },
    });
    const deniedOwner = makeOwnerCandidate({
      id: "owner-safe",
      title: "Owner: Safe",
      constitutionSummary: {
        threadRole: "owner",
        customRoleId: "safe-owner",
        revision: 1,
        promptRevision: 1,
        hasThreadDoc: false,
        mainMergePreset: "autonomous",
      },
    });

    try {
      await using screen = await render(
        <RegistryContext.Provider value={registry}>
          <OwnerMergeRulesList
            environmentId={ENV_LOCAL}
            threads={[shop, settledBilling]}
            machinePaused
            serverPresetSupport="supported"
            customRoles={[]}
            constitutionEnvironment={STUB_CONSTITUTION_ENV}
            onOpenOwner={() => {}}
          />
        </RegistryContext.Provider>,
      );

      await expect.element(screen.getByText("Paused", { exact: true }).first()).toBeVisible();
      await expect
        .element(screen.getByText("Main merges are paused on this machine. Saved rule: Standard."))
        .toBeVisible();
      await expect
        .element(screen.getByText("Main merges are paused on this machine. Saved rule: Strict."))
        .toBeVisible();
      await expect.element(screen.getByText("Settled", { exact: true })).toBeVisible();
      await expect.element(screen.getByText("Paused on this machine")).not.toBeInTheDocument();

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <OwnerMergeRulesList
            environmentId={ENV_LOCAL}
            threads={[]}
            loading
            machinePaused={false}
            serverPresetSupport="supported"
            customRoles={[]}
            constitutionEnvironment={STUB_CONSTITUTION_ENV}
            onOpenOwner={() => {}}
          />
        </RegistryContext.Provider>,
      );
      await expect.element(screen.getByText("Loading Owners…")).toBeVisible();

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <OwnerMergeRulesList
            environmentId={ENV_LOCAL}
            threads={[]}
            machinePaused={false}
            serverPresetSupport="supported"
            customRoles={[]}
            constitutionEnvironment={STUB_CONSTITUTION_ENV}
            onOpenOwner={() => {}}
          />
        </RegistryContext.Provider>,
      );
      await expect.element(screen.getByText("No Owner threads on this machine.")).toBeVisible();

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <OwnerMergeRulesList
            environmentId={ENV_LOCAL}
            threads={[makeOwnerCandidate({ id: "owner-legacy", title: "Owner: Legacy" })]}
            machinePaused={false}
            serverPresetSupport="unsupported"
            customRoles={[]}
            constitutionEnvironment={STUB_CONSTITUTION_ENV}
            onOpenOwner={() => {}}
          />
        </RegistryContext.Provider>,
      );
      await expect.element(screen.getByText("Rule not reported")).toBeVisible();
      await expect.element(screen.getByText("Older server")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Human only");

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <OwnerMergeRulesList
            environmentId={ENV_LOCAL}
            threads={[deniedOwner]}
            machinePaused={false}
            serverPresetSupport="supported"
            customRoles={null}
            constitutionEnvironment={STUB_CONSTITUTION_ENV}
            onOpenOwner={() => {}}
          />
        </RegistryContext.Provider>,
      );
      // Unloaded custom roles must not falsely claim a missing custom role.
      await expect.element(screen.getByText("Autonomous")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Blocked by role");

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <OwnerMergeRulesList
            environmentId={ENV_LOCAL}
            threads={[deniedOwner]}
            machinePaused={false}
            serverPresetSupport="supported"
            customRoles={[
              {
                id: "safe-owner",
                name: "Safe Owner",
                baseRole: "owner",
                deny: ["merge"],
                prompt: "",
              },
            ]}
            constitutionEnvironment={STUB_CONSTITUTION_ENV}
            onOpenOwner={() => {}}
          />
        </RegistryContext.Provider>,
      );
      await expect.element(screen.getByText("Blocked by role")).toBeVisible();
      await expect.element(screen.getByText("Set in: custom role")).toBeVisible();
      expect(screen.container.textContent).not.toMatch(FORBIDDEN_MERGE_WORDS);
    } finally {
      registry.dispose();
    }
  });

  it("renders GovernanceSettings offline, loading, and two-machine read-only states", async () => {
    const registry = AtomRegistry.make();
    const readOnlyGovernanceEnv = {
      ...threadGovernanceEnvironment,
      setKillSwitch: {
        ...threadGovernanceEnvironment.setKillSwitch,
        permissionAtom: () => Atom.make(false),
      },
    };
    const offlineEnv = makeScopeEnvironment({
      environmentId: ENV_REMOTE,
      label: "Work Mini",
      phase: "offline",
    });
    const connectingEnv = makeScopeEnvironment({
      environmentId: ENV_REMOTE,
      label: "Work Mini",
      phase: "connecting",
    });
    const localConnected = makeScopeEnvironment({
      environmentId: ENV_LOCAL,
      label: "Local",
      phase: "connected",
    });
    const remoteConnected = makeScopeEnvironment({
      environmentId: ENV_REMOTE,
      label: "Remote",
      phase: "connected",
    });

    try {
      await using screen = await render(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext
            value={makeSettingsScopeValue([offlineEnv], { machine: ENV_REMOTE })}
          >
            <GovernanceSettings governanceEnvironment={readOnlyGovernanceEnv} />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );

      await expect
        .element(screen.getByText("Work Mini is offline. Reconnect to view or change Merge rules."))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Pause main merges" }))
        .not.toBeInTheDocument();

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext
            value={makeSettingsScopeValue([connectingEnv], { machine: ENV_REMOTE })}
          >
            <GovernanceSettings governanceEnvironment={readOnlyGovernanceEnv} />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );
      await expect.element(screen.getByText("Loading Merge rules for Work Mini…")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Work Mini is offline");
      expect(screen.container.textContent).not.toContain("Active");

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext
            value={makeSettingsScopeValue([localConnected, remoteConnected], {
              machine: ENV_REMOTE,
            })}
          >
            <GovernanceSettings governanceEnvironment={readOnlyGovernanceEnv} />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );
      await expect
        .element(
          screen.getByText(
            "While paused, Deva Code on Remote merges nothing into the default branch or a protected branch. This includes merges that you approve. Merges on GitHub still work. Each Owner keeps its saved rule.",
          ),
        )
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Pause main merges" }))
        .toBeDisabled();
      await expect.element(screen.getByText("Loading Owners…")).toBeVisible();
      expect(screen.container.textContent).not.toContain("on Local");
      expect(screen.container.textContent).not.toMatch(FORBIDDEN_MERGE_WORDS);
    } finally {
      registry.dispose();
    }
  });

  it("scopes pending pause state to the paused machine when GovernanceSettings switches machines", async () => {
    const registry = AtomRegistry.make();
    const pauseCalls: Array<{ readonly environmentId: EnvironmentId; readonly paused: boolean }> =
      [];
    const writableGovernanceEnv = {
      ...threadGovernanceEnvironment,
      setKillSwitch: {
        ...threadGovernanceEnvironment.setKillSwitch,
        permissionAtom: () => Atom.make(true),
        run: (
          _registry: AtomRegistry.AtomRegistry,
          input: {
            readonly environmentId: EnvironmentId;
            readonly input: { readonly paused: boolean };
          },
        ) => {
          pauseCalls.push({ environmentId: input.environmentId, paused: input.input.paused });
          return Effect.succeed({
            paused: input.input.paused,
            updatedAt: IsoDateTime.make("2026-12-24T00:00:00.000Z"),
          });
        },
      },
    };
    const localConnected = makeScopeEnvironment({
      environmentId: ENV_LOCAL,
      label: "Local",
      phase: "connected",
    });
    const remoteConnected = makeScopeEnvironment({
      environmentId: ENV_REMOTE,
      label: "Remote",
      phase: "connected",
    });

    try {
      await using screen = await render(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext
            value={makeSettingsScopeValue([localConnected, remoteConnected], {
              machine: ENV_LOCAL,
            })}
          >
            <GovernanceSettings governanceEnvironment={writableGovernanceEnv} />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );

      await userEvent.click(screen.getByRole("button", { name: "Pause main merges" }));
      expect(pauseCalls).toEqual([{ environmentId: ENV_LOCAL, paused: true }]);
      await expect.element(screen.getByText("Paused")).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Resume main merges" }))
        .toBeVisible();

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext
            value={makeSettingsScopeValue([localConnected, remoteConnected], {
              machine: ENV_REMOTE,
            })}
          >
            <GovernanceSettings governanceEnvironment={writableGovernanceEnv} />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );
      await expect.element(screen.getByText("Active")).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Pause main merges" })).toBeVisible();

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext
            value={makeSettingsScopeValue([localConnected, remoteConnected], {
              machine: ENV_LOCAL,
            })}
          >
            <GovernanceSettings governanceEnvironment={writableGovernanceEnv} />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );
      await expect.element(screen.getByText("Paused")).toBeVisible();
    } finally {
      registry.dispose();
    }
  });
});
