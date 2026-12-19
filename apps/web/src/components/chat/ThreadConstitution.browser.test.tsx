import "~/index.css";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  buildMainMergeGrant,
  computePromptSourceHash,
  EnvironmentId,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  GOVERNANCE_ROLE_IDS,
  IsoDateTime,
  NonNegativeInt,
  ThreadConstitutionRevisionConflictError,
  ThreadId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type GovernanceMergeApproval,
  type ThreadConstitution,
  type ThreadConstitutionError,
  type ThreadConstitutionGetInput,
  type ThreadConstitutionGetResult,
  type ThreadConstitutionUpdateInput,
  type ThreadConstitutionUpdateResult,
} from "@deva/contracts";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "@deva/client-runtime/connection";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import { layerRemoteHttpClient, type RpcSession } from "@deva/client-runtime/rpc";
import { executeAtomQuery } from "@deva/client-runtime/state/runtime";
import { createEnvironmentSessionAtoms } from "@deva/client-runtime/state/session";
import { createThreadConstitutionEnvironmentAtoms } from "@deva/client-runtime/state/thread-constitution";
import { createThreadGovernanceEnvironmentAtoms } from "@deva/client-runtime/state/thread-governance";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { GovernanceMainMergeToasts } from "./GovernanceMainMergeToasts";
import { ThreadConstitutionBadge } from "./ThreadConstitutionBadge";
import { ThreadConstitutionDrawer } from "./ThreadConstitutionDrawer";
import { ThreadRolePicker, type ThreadRoleSelection } from "./ThreadRolePicker";

const ENVIRONMENT_ID = EnvironmentId.make("env-web-constitution");
const THREAD_ID = ThreadId.make("thread-web-constitution");
const THREAD_REF = scopeThreadRef(ENVIRONMENT_ID, THREAD_ID);

const TARGET = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Web constitution test environment",
  httpBaseUrl: "https://constitution.example.test",
  wsBaseUrl: "wss://constitution.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: "https://constitution.example.test",
  socketUrl: "wss://constitution.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "bearer-token" },
  target: TARGET,
};

function makeConstitution(overrides: Partial<ThreadConstitution> = {}): ThreadConstitution {
  return {
    threadId: THREAD_ID,
    threadRole: "worker",
    stakeholders: [],
    mainMergeGrant: null,
    promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker,
    promptRevision: NonNegativeInt.make(1),
    promptSourceHash: "",
    threadDoc: "Write tests first.",
    revision: NonNegativeInt.make(1),
    updatedAt: IsoDateTime.make("2026-12-19T00:00:00.000Z"),
    ...overrides,
  };
}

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

async function createConstitutionHarness(options: {
  readonly canEdit?: boolean;
  readonly initial?: ThreadConstitution | null;
  readonly onGet?: (
    input: ThreadConstitutionGetInput,
  ) => Effect.Effect<ThreadConstitutionGetResult, ThreadConstitutionError>;
  readonly onUpdate?: (
    input: ThreadConstitutionUpdateInput,
  ) => Effect.Effect<ThreadConstitutionUpdateResult, ThreadConstitutionError>;
  readonly onSyncDefault?: (input: unknown) => Effect.Effect<ThreadConstitutionUpdateResult>;
  readonly governance?: Readonly<Record<string, (input: never) => Effect.Effect<unknown>>>;
}) {
  const scopes: ReadonlyArray<AuthEnvironmentScope> =
    options.canEdit === false
      ? [AuthOrchestrationReadScope]
      : [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthSettingsWriteScope];

  const rpcSession = {
    closed: Effect.never,
    client: {
      [WS_METHODS.threadConstitutionGet]: (input: ThreadConstitutionGetInput) =>
        options.onGet?.(input) ??
        Effect.succeed({ constitution: makeConstitution() } satisfies ThreadConstitutionGetResult),
      [WS_METHODS.threadConstitutionUpdate]: (input: ThreadConstitutionUpdateInput) =>
        options.onUpdate?.(input) ??
        Effect.succeed({
          constitution: makeConstitution({
            threadRole: input.threadRole ?? "worker",
            threadDoc: input.threadDoc ?? "",
            revision: NonNegativeInt.make((input.expectedRevision ?? 0) + 1),
          }),
        } satisfies ThreadConstitutionUpdateResult),
      [WS_METHODS.threadConstitutionSyncDefault]: (input: unknown) =>
        options.onSyncDefault?.(input) ?? Effect.succeed({ constitution: makeConstitution() }),
      [WS_METHODS.governanceBranchProtectionCheck]: () =>
        Effect.succeed({ protected: true, issues: [] }),
      [WS_METHODS.governanceApprovalsList]: () => Effect.succeed({ approvals: [] }),
      ...options.governance,
    },
  } as unknown as RpcSession;

  const envRegistryLayer = Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make<SupervisorConnectionState>({
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          network: "online",
          phase: "connected",
          attempt: 1,
          generation: 1,
        }),
        session: yield* SubscriptionRef.make(Option.some(rpcSession)),
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

      const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
        _environmentId,
        effect,
      ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
        _environmentId,
        stream,
      ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      return EnvironmentRegistry.EnvironmentRegistry.of({
        run,
        followStream,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    }),
  );

  const runtime = Atom.runtime(
    Layer.mergeAll(
      envRegistryLayer,
      layerRemoteHttpClient(async () => Response.json(makeSessionState(scopes))),
    ),
  );
  const registry = AtomRegistry.make();
  const sessionAtom = createEnvironmentSessionAtoms(runtime).sessionStateAtom(ENVIRONMENT_ID);
  const unmountSession = registry.mount(sessionAtom);
  const sessionResult = await executeAtomQuery(registry, sessionAtom);
  expect(sessionResult._tag).toBe("Success");

  const constitutionEnvironment = createThreadConstitutionEnvironmentAtoms(runtime);
  if (options.initial !== undefined && options.initial !== null) {
    registry.set(constitutionEnvironment.cachedAtom(THREAD_REF), options.initial);
  }

  return {
    registry,
    constitutionEnvironment,
    governanceEnvironment: createThreadGovernanceEnvironmentAtoms(runtime),
    [Symbol.dispose]: () => {
      unmountSession();
      registry.dispose();
    },
  };
}

const RELEASE_ORCH = {
  id: "release-orch",
  name: "Release Orch",
  baseRole: "orch" as const,
  deny: ["merge" as const],
  prompt: "",
};

function StatefulRolePicker({
  onPick,
}: {
  readonly onPick: (selection: ThreadRoleSelection) => void;
}) {
  const [selection, setSelection] = useState<ThreadRoleSelection>({ threadRole: "none" });
  return (
    <ThreadRolePicker
      value={selection.threadRole}
      customRoleId={selection.customRoleId}
      customRoles={[RELEASE_ORCH]}
      onChange={(next) => {
        setSelection(next);
        onPick(next);
      }}
    />
  );
}

function renderDrawer(
  env: Awaited<ReturnType<typeof createConstitutionHarness>>,
  roleSettings?: Parameters<typeof ThreadConstitutionDrawer>[0]["roleSettings"],
) {
  return render(
    <RegistryContext.Provider value={env.registry}>
      <ToastProvider timeout={0}>
        <ThreadConstitutionDrawer
          open
          onOpenChange={() => {}}
          environmentId={ENVIRONMENT_ID}
          threadId={THREAD_ID}
          constitutionEnvironment={env.constitutionEnvironment}
          governanceEnvironment={env.governanceEnvironment}
          roleSettings={roleSettings ?? {}}
        />
      </ToastProvider>
    </RegistryContext.Provider>,
  );
}

describe("Thread constitution UI", () => {
  it("lists the 5 governance roles plus custom roles and emits the selection", async () => {
    const onPick = vi.fn();
    await using screen = await render(<StatefulRolePicker onPick={onPick} />);

    const trigger = screen.getByRole("combobox", { name: "Thread role" });
    await trigger.click();

    const options = page.getByRole("option");
    await expect.poll(() => options.elements().length).toBe(GOVERNANCE_ROLE_IDS.length + 1);

    await page.getByRole("option", { name: /Reviewer/ }).click();
    expect(onPick).toHaveBeenLastCalledWith({ threadRole: "reviewer" });
    await expect.element(trigger).toHaveTextContent("Reviewer (Review:)");

    await trigger.click();
    await page.getByRole("option", { name: /Release Orch/ }).click();
    expect(onPick).toHaveBeenLastCalledWith({ threadRole: "orch", customRoleId: "release-orch" });
    await expect.element(trigger).toHaveTextContent("Release Orch (Orch:)");
  });

  it("shows active role and THREAD.md indicator on ThreadConstitutionBadge", async () => {
    const onClick = vi.fn();
    await using screen = await render(<ThreadConstitutionBadge summary={null} onClick={onClick} />);

    const emptyTrigger = screen.getByRole("button", { name: "Thread constitution" });
    await expect.element(emptyTrigger).toHaveTextContent("Constitution");
    expect(screen.container.querySelector("[data-constitution-doc-indicator]")).toBeNull();
    await emptyTrigger.click();
    expect(onClick).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <ThreadConstitutionBadge
        summary={{
          threadRole: "worker",
          customRoleName: "Security Auditor",
          revision: NonNegativeInt.make(3),
          promptRevision: NonNegativeInt.make(1),
          hasThreadDoc: true,
        }}
        onClick={onClick}
      />,
    );

    const activeTrigger = screen.getByRole("button", {
      name: "Thread constitution: Security Auditor",
    });
    await expect.element(activeTrigger).toHaveTextContent("Security Auditor");
    expect(screen.container.querySelector("[data-constitution-doc-indicator]")).not.toBeNull();

    // A cached summary names only the custom role id. The badge resolves the name from settings.
    await screen.rerender(
      <ThreadConstitutionBadge
        summary={{
          threadRole: "orch",
          customRoleId: "release-orch",
          revision: NonNegativeInt.make(4),
          promptRevision: NonNegativeInt.make(1),
          hasThreadDoc: false,
        }}
        customRoles={[RELEASE_ORCH]}
        onClick={onClick}
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Thread constitution: Release Orch" }))
      .toBeVisible();
  });

  it("edits THREAD.md live, toggles preview, saves with expectedRevision, and updates revision", async () => {
    const updates: Array<ThreadConstitutionUpdateInput> = [];
    using env = await createConstitutionHarness({
      canEdit: true,
      onGet: () => Effect.succeed({ constitution: makeConstitution() }),
      onUpdate: (input) =>
        Effect.sync(() => {
          updates.push(input);
          return {
            constitution: makeConstitution({
              threadRole: input.threadRole ?? "worker",
              threadDoc: input.threadDoc ?? "",
              revision: NonNegativeInt.make(2),
              updatedAt: IsoDateTime.make("2026-12-19T00:05:00.000Z"),
            }),
          };
        }),
    });

    await using _screen = await renderDrawer(env);

    await expect.element(page.getByText("rev 1")).toBeVisible();
    await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();

    const editor = page.getByRole("textbox", { name: "THREAD.md directives" });
    await expect.element(editor).toHaveValue("Write tests first.");

    await editor.fill("## Directives\n\nKeep diffs minimal.");
    await expect.element(page.getByText("Unsaved changes")).toBeVisible();

    // Preview mode renders the edited Markdown.
    await page.getByRole("button", { name: "Preview" }).click();
    await expect.element(page.getByRole("heading", { name: "Directives" })).toBeVisible();
    await expect.element(page.getByText("Keep diffs minimal.")).toBeVisible();
    await page.getByRole("button", { name: "Edit" }).click();

    await page.getByRole("button", { name: "Save" }).click();

    await expect.element(page.getByText("rev 2")).toBeVisible();
    await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
    // Only the changed field goes to the server.
    expect(updates).toEqual([
      {
        threadId: THREAD_ID,
        threadDoc: "## Directives\n\nKeep diffs minimal.",
        expectedRevision: 1,
      },
    ]);
  });

  it("shows soft-limit and hard-truncation byte-budget warnings live", async () => {
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({ threadRole: "none", promptSnapshot: "", threadDoc: "" }),
    });

    await using _screen = await renderDrawer(env);

    const editor = page.getByRole("textbox", { name: "THREAD.md directives" });
    await editor.fill("a".repeat(3_400));
    await expect.element(page.getByText("Approaching single-section size target")).toBeVisible();

    await editor.fill("b".repeat(16_500));
    await expect.element(page.getByText("Constitution exceeds hard limit")).toBeVisible();
    await expect
      .element(page.getByText(/The locked authority header is never truncated/))
      .toBeVisible();
  });

  it("handles ThreadConstitutionRevisionConflictError with Reload latest", async () => {
    const serverLatest = makeConstitution({
      threadRole: "reviewer",
      threadDoc: "Updated by MCP agent.",
      revision: NonNegativeInt.make(4),
      updatedAt: IsoDateTime.make("2026-12-19T00:10:00.000Z"),
    });
    let getCalls = 0;

    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({ revision: NonNegativeInt.make(1) }),
      onGet: () =>
        Effect.sync(() => {
          getCalls += 1;
          return { constitution: serverLatest };
        }),
      onUpdate: () =>
        Effect.fail(
          new ThreadConstitutionRevisionConflictError({
            threadId: THREAD_ID,
            expectedRevision: NonNegativeInt.make(1),
            actualRevision: NonNegativeInt.make(4),
          }),
        ),
    });

    await using _screen = await renderDrawer(env);

    const editor = page.getByRole("textbox", { name: "THREAD.md directives" });
    await editor.fill("Stale local edit");
    await page.getByRole("button", { name: "Save" }).click();

    await expect.element(page.getByText("Revision conflict")).toBeVisible();
    await page.getByRole("button", { name: "Reload latest" }).click();

    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expect.element(editor).toHaveValue("Updated by MCP agent.");
    await expect.element(page.getByText("Revision conflict")).not.toBeInTheDocument();
    expect(getCalls).toBe(1);
  });

  it("gates editing cleanly when update permissionAtom is false", async () => {
    using env = await createConstitutionHarness({
      canEdit: false,
      initial: makeConstitution({ threadRole: "reviewer", threadDoc: "Read-only directives." }),
    });

    await using _screen = await renderDrawer(env);

    await expect.element(page.getByText("Read-only access")).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "THREAD.md directives" }))
      .toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Revert" })).toBeDisabled();
  });

  it("shows the stored prompt snapshot on an unchanged role and the default prompt after a role switch", async () => {
    const updates: Array<ThreadConstitutionUpdateInput> = [];
    const storedPrompt = "Stored worker prompt snapshot for benchmarking.";
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({
        threadRole: "worker",
        promptSnapshot: storedPrompt,
        threadDoc: "Benchmark everything.",
        revision: NonNegativeInt.make(2),
      }),
      onUpdate: (input) =>
        Effect.sync(() => {
          updates.push(input);
          const threadRole = input.threadRole ?? "none";
          return {
            constitution: makeConstitution({
              threadRole,
              promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS[threadRole],
              threadDoc: input.threadDoc ?? "",
              revision: NonNegativeInt.make((input.expectedRevision ?? 0) + 1),
              updatedAt: IsoDateTime.make("2026-12-19T00:15:00.000Z"),
            }),
          };
        }),
    });

    await using _screen = await renderDrawer(env);

    // The unchanged role shows its stored snapshot, not the current default.
    await expect
      .element(page.getByRole("textbox", { name: "Role prompt snapshot" }))
      .toHaveValue(storedPrompt);

    // A role switch previews the new role's default prompt and drops the old snapshot.
    const rolePicker = page.getByRole("combobox", { name: "Thread role" });
    await rolePicker.click();
    await page.getByRole("option", { name: /Reviewer/ }).click();

    await expect
      .element(page.getByRole("textbox", { name: "Role prompt snapshot" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText(GOVERNANCE_ROLE_DEFAULT_PROMPTS.reviewer)).toBeVisible();
    await page.getByRole("button", { name: "Save" }).click();
    await expect.element(page.getByText("rev 3")).toBeVisible();

    // A role change never sends the old snapshot, so the server takes the new default.
    expect(updates[0]).toEqual({
      threadId: THREAD_ID,
      threadRole: "reviewer",
      customRoleId: null,
      expectedRevision: 2,
    });

    await rolePicker.click();
    await page.getByRole("option", { name: /None/ }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect.element(page.getByText("rev 4")).toBeVisible();

    expect(updates[1]).toEqual({
      threadId: THREAD_ID,
      threadRole: "none",
      customRoleId: null,
      expectedRevision: 3,
    });
  });
  it("shows the locked authority section with deny badges from a custom role", async () => {
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({
        threadRole: "orch",
        customRoleId: "release-orch",
        promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.orch,
      }),
    });
    await using _screen = await renderDrawer(env, { threadCustomRoles: [RELEASE_ORCH] });

    const header = page.getByText(/## Effective Authority \(enforced\)/);
    await expect.element(header).toBeVisible();
    await expect
      .poll(() => document.querySelector("[data-constitution-authority-header]")?.textContent)
      .toContain("- Custom role: Release Orch (extends Orch)");
    await expect.element(page.getByText("Enforced, read-only")).toBeVisible();
    await expect.element(page.getByText("Merge denied by custom role")).toBeVisible();
    await expect.element(page.getByText("Write allowed")).toBeVisible();
    // No stakeholder Owner: the Orch fails closed and reports.
    await expect.element(page.getByText(/The strictest stakeholder Owner wins/)).toBeVisible();
  });

  it("flags a changed default and syncs it after a diff preview", async () => {
    const oldPrompt = "Old worker prompt.";
    const syncCalls: Array<unknown> = [];
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({
        promptSnapshot: oldPrompt,
        promptSourceHash: computePromptSourceHash(oldPrompt),
        revision: NonNegativeInt.make(3),
      }),
      onSyncDefault: (input) =>
        Effect.sync(() => {
          syncCalls.push(input);
          const shipped = GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker;
          return {
            constitution: makeConstitution({
              promptSnapshot: shipped,
              promptSourceHash: computePromptSourceHash(shipped),
              promptRevision: NonNegativeInt.make(2),
              revision: NonNegativeInt.make(4),
              updatedAt: IsoDateTime.make("2026-12-19T00:20:00.000Z"),
            }),
          };
        }),
    });
    await using _screen = await renderDrawer(env);

    await expect.element(page.getByText("Default changed")).toBeVisible();
    await page.getByRole("button", { name: "Sync from default" }).click();

    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByText(`- ${oldPrompt}`)).toBeVisible();
    await expect
      .element(dialog.getByText(`+ ${GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker}`))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Sync", exact: true }).click();

    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expect.element(page.getByText("Default changed")).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("textbox", { name: "Role prompt snapshot" }))
      .toHaveValue(GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker);
    expect(syncCalls).toEqual([{ threadId: THREAD_ID, expectedRevision: 3 }]);
  });

  it("runs the Owner main merge panel: protection warning, preset, approval, integration merge", async () => {
    const updates: Array<ThreadConstitutionUpdateInput> = [];
    const calls: Array<string> = [];
    const approval: GovernanceMergeApproval = {
      id: "approval-1",
      threadId: ThreadId.make("thread-orch"),
      prUrl: "https://github.com/acme/web/pull/42",
      headSha: "0123456789abcdef",
      baseRef: "feature/26-integration",
      cappingOwnerThreadIds: [THREAD_ID],
      ownerDecisions: {},
      status: "pending",
      decidedByActor: null,
      decisionNote: null,
      createdAt: IsoDateTime.make("2026-12-19T00:00:00.000Z"),
      decidedAt: null,
    };
    const owner = makeConstitution({
      threadRole: "owner",
      promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
      revision: NonNegativeInt.make(5),
    });
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: owner,
      onGet: () => Effect.sync(() => (calls.push("get"), { constitution: owner })),
      onUpdate: (input) =>
        Effect.sync(() => {
          updates.push(input);
          return {
            constitution: {
              ...owner,
              mainMergeGrant: buildMainMergeGrant(input.mainMergeGrant?.preset ?? "human_only", {
                updatedAt: "2026-12-19T00:30:00.000Z",
                updatedBy: "user",
              }),
              revision: NonNegativeInt.make(6),
              updatedAt: IsoDateTime.make("2026-12-19T00:30:00.000Z"),
            },
          };
        }),
      governance: {
        [WS_METHODS.governanceBranchProtectionCheck]: () =>
          Effect.succeed({
            protected: false,
            issues: ["Branch main has no GitHub branch protection."],
          }),
        [WS_METHODS.governanceApprovalsList]: () => Effect.succeed({ approvals: [approval] }),
        [WS_METHODS.governanceApprovalsDecide]: () =>
          Effect.sync(() => {
            calls.push("decide");
            return { approval: { ...approval, status: "approved" } };
          }),
        [WS_METHODS.governanceMergeExecute]: () =>
          Effect.sync(() => {
            calls.push("execute");
            return { merged: true, mergeCommitSha: "fedcba" };
          }),
        [WS_METHODS.governanceMergeRevert]: (input: never) =>
          Effect.sync(() => {
            calls.push(`revert:${(input as { threadId: string }).threadId}`);
            return { revertPrUrl: "https://github.com/acme/web/pull/43" };
          }),
      },
    });
    await using _screen = await renderDrawer(env);

    const panel = page.getByRole("region", { name: "Main merge" });
    await expect.element(panel.getByText("main has no GitHub branch protection")).toBeVisible();
    await expect
      .element(panel.getByText(/do not prove the business logic/))
      .not.toBeInTheDocument();

    await panel.getByRole("button", { name: "Standard" }).click();
    await expect.element(panel.getByText(/do not prove the business logic/)).toBeVisible();
    await expect.element(panel.getByText(/At most 400 changed lines and 3/)).toBeVisible();
    expect(updates).toEqual([
      { threadId: THREAD_ID, mainMergeGrant: { preset: "standard" }, expectedRevision: 5 },
    ]);

    await panel.getByRole("button", { name: "Approve" }).click();
    await panel.getByRole("button", { name: "Merge", exact: true }).click();
    const notifications = page.getByRole("region", { name: "Notifications" });
    // An approval merges into an integration branch, so the toast names it and offers no Revert.
    await expect
      .element(notifications.getByText("Merged into feature/26-integration"))
      .toBeVisible();
    await expect
      .element(notifications.getByRole("button", { name: "Revert", exact: true }))
      .not.toBeInTheDocument();
    expect(calls).toEqual(["decide", "execute"]);
  });

  it("announces a live main merge with a one-click Revert and skips integration merges", async () => {
    const calls: Array<string> = [];
    const merged = (baseBranchClass: "main" | "integration", prNumber: number) => ({
      type: "governance.merge.executed" as const,
      occurredAt: IsoDateTime.make("2026-12-19T01:00:00.000Z"),
      actor: "thread-owner",
      threadId: ThreadId.make("thread-owner"),
      prUrl: `https://github.com/acme/web/pull/${prNumber}`,
      headSha: "0123456789abcdef",
      reasons: [],
      baseBranchClass,
      mergeCommitSha: "fedcba",
    });
    using env = await createConstitutionHarness({
      onGet: (input) =>
        Effect.sync(() => {
          calls.push(`get:${input.threadId}`);
          return { constitution: makeConstitution() };
        }),
      governance: {
        [WS_METHODS.governanceEventsSubscribe]: (() =>
          Stream.make(merged("integration", 41), merged("main", 42))) as never,
        [WS_METHODS.governanceMergeRevert]: (input: never) =>
          Effect.sync(() => {
            const { threadId, prUrl } = input as { threadId: string; prUrl: string };
            calls.push(`revert:${threadId}:${prUrl}`);
            return { revertPrUrl: "https://github.com/acme/web/pull/43" };
          }),
      },
    });
    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ToastProvider timeout={0}>
          <GovernanceMainMergeToasts
            environmentId={ENVIRONMENT_ID}
            governanceEnvironment={env.governanceEnvironment}
            constitutionEnvironment={env.constitutionEnvironment}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    const notifications = page.getByRole("region", { name: "Notifications" });
    await expect.element(notifications.getByText("Merged into the default branch")).toBeVisible();
    await expect
      .element(notifications.getByText("https://github.com/acme/web/pull/41"))
      .not.toBeInTheDocument();
    await notifications.getByRole("button", { name: "Revert", exact: true }).click();
    await expect.element(notifications.getByText("Merge reverted")).toBeVisible();
    // The revert resets the Owner grant, so the client reloads that constitution.
    await expect
      .poll(() => calls)
      .toEqual(["revert:thread-owner:https://github.com/acme/web/pull/42", "get:thread-owner"]);
  });
});
