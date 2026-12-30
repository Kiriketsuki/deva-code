import "~/index.css";

import {
  AuthSettingsWriteScope,
  buildMainMergeGrant,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  resolveMainMergeGrant,
  ThreadId,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type ServerSettings,
  type ServerSettingsPatch,
  type ThreadConstitution,
} from "@deva/contracts";
import type { OwnerMergeRuleThreadCandidate } from "@deva/client-runtime/state/merge-rules";
import { applyServerSettingsPatch } from "@deva/shared/serverSettings";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { threadGovernanceEnvironment } from "../../state/threadGovernance";
import { GovernanceSettings, KillSwitchControl, OwnerMergeRulesList } from "./GovernanceSettings";
import {
  pendingScopedWritesAtom,
  resolveScopedSettingsTargets,
  selectScopedSettingsEnvironments,
} from "./scopedSettings";
import { resolveSettingsScope, type SettingsScopeSearch } from "./settingsScope";
import { SettingsScopeContext } from "./SettingsScopeContext";

function makeSessionState(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes,
  };
}

function makeRegistryWithSessions(
  sessions: ReadonlyArray<readonly [EnvironmentId, ReadonlyArray<AuthEnvironmentScope>]>,
) {
  const atoms = sessions.map(
    ([environmentId, scopes]) =>
      [
        environmentSession.sessionStateAtom(environmentId),
        AsyncResult.success(makeSessionState(scopes)),
      ] as const,
  );
  const registry = AtomRegistry.make({
    initialValues: atoms.map(([atom, value]) =>
      Atom.initialValue(atom, value, { skipInitialRun: true }),
    ),
  });
  const unmounts = atoms.map(([atom]) => registry.mount(atom));
  const sessionAtoms = new Set<unknown>(atoms.map(([atom]) => atom));
  const originalGet = appAtomRegistry.get.bind(appAtomRegistry);
  const getSpy = vi
    .spyOn(appAtomRegistry, "get")
    .mockImplementation(((atom: Atom.Atom<unknown>) =>
      sessionAtoms.has(atom)
        ? registry.get(atom)
        : originalGet(atom)) as typeof appAtomRegistry.get);
  return {
    registry,
    dispose() {
      getSpy[Symbol.dispose]();
      for (const unmount of unmounts) unmount();
      appAtomRegistry.set(pendingScopedWritesAtom, []);
      registry.dispose();
    },
  };
}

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
  readonly settings?: Partial<ServerSettings> | undefined;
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
            settings: { ...DEFAULT_SERVER_SETTINGS, ...input.settings },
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

describe("Settings merge rules", () => {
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

  it("changes Local merge guard on only the named machine when All environments is selected with two writable machines", async () => {
    const { registry, dispose } = makeRegistryWithSessions([
      [ENV_LOCAL, [AuthSettingsWriteScope]],
      [ENV_REMOTE, [AuthSettingsWriteScope]],
    ]);
    const settingsByEnv = new Map<EnvironmentId, ServerSettings>([
      [ENV_LOCAL, { ...DEFAULT_SERVER_SETTINGS, governanceLocalShellGuardEnabled: true }],
      [ENV_REMOTE, { ...DEFAULT_SERVER_SETTINGS, governanceLocalShellGuardEnabled: true }],
    ]);
    const writeCalls: Array<{
      readonly environmentId: EnvironmentId;
      readonly patch: ServerSettingsPatch;
    }> = [];
    using _updateSpy = vi
      .spyOn(serverEnvironment.updateSettings, "run")
      .mockImplementation((_registry, request) => {
        writeCalls.push({ environmentId: request.environmentId, patch: request.input.patch });
        const current = settingsByEnv.get(request.environmentId) ?? DEFAULT_SERVER_SETTINGS;
        const next = applyServerSettingsPatch(current, request.input.patch);
        settingsByEnv.set(request.environmentId, next);
        return Effect.succeed(next);
      });

    const buildEnvs = () => [
      makeScopeEnvironment({
        environmentId: ENV_LOCAL,
        label: "Office",
        phase: "connected",
        settings: settingsByEnv.get(ENV_LOCAL),
      }),
      makeScopeEnvironment({
        environmentId: ENV_REMOTE,
        label: "Remote",
        phase: "connected",
        settings: settingsByEnv.get(ENV_REMOTE),
      }),
    ];

    try {
      await using screen = await render(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext value={makeSettingsScopeValue(buildEnvs(), {})}>
            <GovernanceSettings />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );

      await expect.element(screen.getByText("Changes here apply to Office only.")).toBeVisible();
      const guardSwitch = screen.getByRole("switch", { name: "Local merge guard" });
      await expect.element(guardSwitch).toBeChecked();
      await userEvent.click(guardSwitch);

      await expect
        .poll(() => writeCalls)
        .toEqual([
          {
            environmentId: ENV_LOCAL,
            patch: { governanceLocalShellGuardEnabled: false },
          },
        ]);
      expect(settingsByEnv.get(ENV_LOCAL)?.governanceLocalShellGuardEnabled).toBe(false);
      expect(settingsByEnv.get(ENV_REMOTE)?.governanceLocalShellGuardEnabled).toBe(true);

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext value={makeSettingsScopeValue(buildEnvs(), {})}>
            <GovernanceSettings />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );
      await expect.element(guardSwitch).not.toBeChecked();
      expect(screen.container.textContent).not.toContain("Mixed across selected environments");

      await screen.rerender(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext
            value={makeSettingsScopeValue(buildEnvs(), { machine: ENV_REMOTE })}
          >
            <GovernanceSettings />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );
      await expect.element(guardSwitch).toBeChecked();
    } finally {
      dispose();
    }
  });

  it("keeps Local merge guard writable for the named machine when another machine in All environments is read-only", async () => {
    const { registry, dispose } = makeRegistryWithSessions([
      [ENV_LOCAL, [AuthSettingsWriteScope]],
      [ENV_REMOTE, []],
    ]);
    const settingsByEnv = new Map<EnvironmentId, ServerSettings>([
      [ENV_LOCAL, { ...DEFAULT_SERVER_SETTINGS, governanceLocalShellGuardEnabled: false }],
      [ENV_REMOTE, { ...DEFAULT_SERVER_SETTINGS, governanceLocalShellGuardEnabled: true }],
    ]);
    const writeCalls: Array<{
      readonly environmentId: EnvironmentId;
      readonly patch: ServerSettingsPatch;
    }> = [];
    using _updateSpy = vi
      .spyOn(serverEnvironment.updateSettings, "run")
      .mockImplementation((_registry, request) => {
        writeCalls.push({ environmentId: request.environmentId, patch: request.input.patch });
        const current = settingsByEnv.get(request.environmentId) ?? DEFAULT_SERVER_SETTINGS;
        const next = applyServerSettingsPatch(current, request.input.patch);
        settingsByEnv.set(request.environmentId, next);
        return Effect.succeed(next);
      });

    const envs = [
      makeScopeEnvironment({
        environmentId: ENV_LOCAL,
        label: "Office",
        phase: "connected",
        settings: settingsByEnv.get(ENV_LOCAL),
      }),
      makeScopeEnvironment({
        environmentId: ENV_REMOTE,
        label: "Remote",
        phase: "connected",
        settings: settingsByEnv.get(ENV_REMOTE),
      }),
    ];

    try {
      await using screen = await render(
        <RegistryContext.Provider value={registry}>
          <SettingsScopeContext value={makeSettingsScopeValue(envs, {})}>
            <GovernanceSettings />
          </SettingsScopeContext>
        </RegistryContext.Provider>,
      );

      const guardSwitch = screen.getByRole("switch", { name: "Local merge guard" });
      await expect.element(guardSwitch).not.toBeChecked();
      await userEvent.click(guardSwitch);

      await expect
        .poll(() => writeCalls)
        .toEqual([
          {
            environmentId: ENV_LOCAL,
            patch: { governanceLocalShellGuardEnabled: true },
          },
        ]);
      expect(settingsByEnv.get(ENV_LOCAL)?.governanceLocalShellGuardEnabled).toBe(true);
      expect(settingsByEnv.get(ENV_REMOTE)?.governanceLocalShellGuardEnabled).toBe(true);
    } finally {
      dispose();
    }
  });
});
