import "~/index.css";

import type { HierarchyBroadcastPreviewInput, HierarchyBroadcastSendInput } from "@deva/contracts";
import { HierarchyPolicyEditor, InheritedPolicyBanner } from "../HierarchyPolicyEditor";
import { HierarchyBroadcastDialog } from "../HierarchyBroadcastDialog";
import { hierarchyEnvironment } from "../../state/hierarchy";

import {
  HierarchyRequestError,
  HierarchyPolicyRevisionConflict,
  type HierarchyPolicySetInput,
  BUILTIN_ENVIRONMENT_TEMPLATES,
  buildMainMergeGrant,
  computePromptSourceHash,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  IsoDateTime,
  NonNegativeInt,
  ThreadConstitutionOperationError,
  ThreadConstitutionRevisionConflictError,
  ThreadId,
  WS_METHODS,
  type GovernanceMergeApproval,
  type ServerConfig,
  type ThreadConstitution,
  type ThreadConstitutionUpdateInput,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import {
  createConstitutionHarness,
  ENVIRONMENT_ID,
  THREAD_ID,
  makeConstitution,
} from "./threadConstitution.test-support";
import { setMergeGuardClockForTesting } from "@deva/client-runtime/state/merge-approval-card";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import { StrictMode, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { scopeThreadRef } from "@deva/client-runtime/environment";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import {
  createPendingThreadConstitutionOpen,
  pendingThreadConstitutionOpenAtom,
} from "../../state/threadConstitution";
import {
  coordinatorQueuesEnvironment,
  coordinatorQueuesGlobal,
  CoordinatorQueuesRuntimeContext,
  type CoordinatorQueuesRuntimeValue,
} from "../../state/coordinatorQueues";
import { usePendingThreadConstitutionOpen } from "./usePendingThreadConstitutionOpen";

import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { GovernancePendingMergeCard } from "./GovernancePendingMergeCard";
import { GovernanceMainMergeToasts } from "./GovernanceMainMergeToasts";
import { ThreadConstitutionBadge } from "./ThreadConstitutionBadge";
import { TestConstitutionDrawer as ThreadConstitutionDrawer } from "./threadConstitution.test-drawer";

const CONNECTED_SINCE_ATOM = Atom.make<number | null>(0);
const CONNECTED_QUEUES = {
  environment: coordinatorQueuesEnvironment,
  global: { ...coordinatorQueuesGlobal, connectedSinceAtom: () => CONNECTED_SINCE_ATOM },
} as unknown as CoordinatorQueuesRuntimeValue;

const RELEASE_ORCH = {
  id: "release-orch",
  name: "Release Orch",
  baseRole: "orch" as const,
  deny: ["merge" as const],
  prompt: "",
};

/** A role choice applies at once. It asks first when somebody edited the Role prompt. */
async function pickRole(name: RegExp, answer?: "Use the new prompt" | "Keep the edited text") {
  await page.getByRole("button", { name: "Change the role", exact: true }).click();
  await page.getByRole("menuitemradio", { name }).click();
  if (answer) await page.getByRole("button", { name: answer, exact: true }).click();
}

const roleSection = () => page.elementLocator(requireElement("[data-constitution-role]"));

function drawerElement(
  env: Awaited<ReturnType<typeof createConstitutionHarness>>,
  roleSettings?: Parameters<typeof ThreadConstitutionDrawer>[0]["roleSettings"],
  shellRevision?: number,
  threadId = THREAD_ID,
  visibility: Pick<Parameters<typeof ThreadConstitutionDrawer>[0], "open" | "onOpenChange"> = {
    open: true,
    onOpenChange: () => {},
  },
) {
  return (
    <RegistryContext.Provider value={env.registry}>
      <ToastProvider timeout={0}>
        <ThreadConstitutionDrawer
          {...visibility}
          environmentId={ENVIRONMENT_ID}
          threadId={threadId}
          shellRevision={shellRevision}
          constitutionEnvironment={env.constitutionEnvironment}
          governanceEnvironment={env.governanceEnvironment}
          roleSettings={roleSettings ?? {}}
        />
      </ToastProvider>
    </RegistryContext.Provider>
  );
}

function renderDrawer(
  env: Awaited<ReturnType<typeof createConstitutionHarness>>,
  roleSettings?: Parameters<typeof ThreadConstitutionDrawer>[0]["roleSettings"],
) {
  return render(drawerElement(env, roleSettings));
}

function ClosableDrawer({
  env,
}: {
  readonly env: Awaited<ReturnType<typeof createConstitutionHarness>>;
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open drawer
      </button>
      {drawerElement(env, undefined, undefined, THREAD_ID, { open, onOpenChange: setOpen })}
    </>
  );
}

async function closeAndReopenDrawer() {
  const drawer = page.getByRole("dialog", { name: "Constitution", exact: true });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(drawer).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Open drawer" }).click();
  await expect.element(drawer).toBeVisible();
}

async function narrowViewport() {
  const original = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  return { [Symbol.asyncDispose]: () => page.viewport(original.width, original.height) };
}

function requireElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Missing element: ${selector}`);
  return element;
}

function hasHorizontalOverflow(element: HTMLElement) {
  return element.scrollWidth > element.clientWidth;
}

const REQUEST_URL_PREFIX =
  "https://github.com/acme-platform-engineering/constitution-drawer-regression-fixtures/pull/";

function makePendingApproval(id: string, prUrl: string): GovernanceMergeApproval {
  return {
    id,
    threadId: ThreadId.make("thread-orch"),
    prUrl,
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
}

function createOwnerWithRequests(
  approvals: ReadonlyArray<GovernanceMergeApproval>,
  decisions: Array<unknown>,
) {
  return createConstitutionHarness({
    canEdit: true,
    initial: makeConstitution({
      threadRole: "owner",
      promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
    }),
    governance: {
      [WS_METHODS.governanceApprovalsList]: () => Effect.succeed({ approvals }),
      [WS_METHODS.governanceApprovalsDecide]: (input: never) =>
        Effect.sync(() => {
          decisions.push(input);
          const decided = approvals.find(
            (approval) => approval.id === (input as { approvalId: string }).approvalId,
          );
          return { approval: { ...decided!, status: "approved" as const } };
        }),
    },
  });
}

/**
 * Joins the queue of the pending command of the first thread. The result settles after the drawer
 * handled the reply of that command.
 */
function runBehind(
  { registry, constitutionEnvironment }: Awaited<ReturnType<typeof createConstitutionHarness>>,
  command: "get" | "update" | "syncDefault",
) {
  const target = { environmentId: ENVIRONMENT_ID, input: { threadId: THREAD_ID } };
  const quiet = { reportFailure: false };
  if (command === "get") {
    return runAtomCommand(registry, constitutionEnvironment.get, target, quiet);
  }
  return command === "update"
    ? runAtomCommand(registry, constitutionEnvironment.update, target, quiet)
    : runAtomCommand(registry, constitutionEnvironment.syncDefault, target, quiet);
}

/**
 * A click scrolls a target that is still clipped. In a section that is still opening, that scroll
 * shrinks on each frame, so the button can leave the pointer between press and release.
 */
async function openMergeRequests() {
  const trigger = page.getByRole("button", { name: "Merge requests", exact: true });
  await trigger.click();
  await expect.element(trigger).toSatisfy(() => {
    const section = requireElement('[data-pending-approvals] [data-slot="collapsible-panel"]');
    return section.clientHeight === section.scrollHeight;
  });
}

describe("Thread constitution UI", () => {
  it("keeps a cleared policy revision and preserves edits until a conflict is reloaded", async () => {
    const target = { kind: "thread" as const, threadId: THREAD_ID };
    let revision = 4;
    const revisions: number[] = [];
    using env = await createConstitutionHarness({
      governance: {
        [WS_METHODS.hierarchyPolicyRead]: () => Effect.succeed({ policy: null, revision }),
        [WS_METHODS.hierarchyPolicySet]: (input: HierarchyPolicySetInput) => {
          revisions.push(input.expectedRevision);
          return Effect.fail(
            new HierarchyPolicyRevisionConflict({
              target,
              expectedRevision: input.expectedRevision,
              message: "Changed",
            }),
          );
        },
      },
    });
    await using screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <HierarchyPolicyEditor
          environment={env.hierarchyEnvironment}
          environmentId={ENVIRONMENT_ID}
          target={target}
        />
      </RegistryContext.Provider>,
    );
    await expect
      .element(screen.getByRole("heading", { name: "Child instructions", exact: true }))
      .toBeVisible();
    const editor = screen.getByRole("textbox", { name: "Child instructions for this thread" });
    const save = screen.getByRole("button", { name: "Save child instructions" });
    await expect
      .element(screen.getByRole("button", { name: "Clear child instructions" }))
      .toBeDisabled();
    await editor.fill("é".repeat(301));
    await expect.element(save).toBeDisabled();
    await expect
      .element(screen.getByText("Shorten the child instructions to 600 bytes or fewer."))
      .toBeVisible();
    await editor.fill("Check tests");
    revision = 5;
    await save.click();
    await expect
      .element(screen.getByText(/These child instructions changed elsewhere/))
      .toBeVisible();
    await expect.element(editor).toHaveValue("Check tests");
    await screen.getByRole("button", { name: "Reload child instructions" }).click();
    await expect.element(editor).toHaveValue("");
    await editor.fill("Second draft");
    await save.click();
    await expect.poll(() => revisions).toEqual([4, 5]);
  });
  it("names group and thread child instructions apart and attributes inherited sources", async () => {
    const group = { kind: "group" as const, groupId: "group-ops" };
    const cleared: unknown[] = [];
    using env = await createConstitutionHarness({
      governance: {
        [WS_METHODS.hierarchyPolicyRead]: () =>
          Effect.succeed({
            policy: {
              target: group,
              text: "Run the release checklist",
              revision: 3,
              updatedBy: "owner",
              updatedAt: "2026-12-22T00:00:00.000Z",
            },
            revision: 3,
          }),
        [WS_METHODS.hierarchyPolicyClear]: (input: never) => {
          cleared.push(input);
          return Effect.succeed(true);
        },
        [WS_METHODS.hierarchyPolicyInherited]: () =>
          Effect.succeed({
            threadId: THREAD_ID,
            entries: [
              { source: group, sourceTitle: "Ops", text: "Ship small", revision: 3 },
              {
                source: { kind: "thread", threadId: "thread-lead" },
                sourceTitle: "Lead",
                text: "Ask before merging",
                revision: 1,
              },
            ],
            truncated: true,
            digest: "digest",
          }),
      },
    });
    using _inherited = vi
      .spyOn(hierarchyEnvironment, "inherited")
      .mockImplementation(env.hierarchyEnvironment.inherited);
    await using screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <InheritedPolicyBanner environmentId={ENVIRONMENT_ID} threadId={THREAD_ID} />
        <HierarchyPolicyEditor
          environment={env.hierarchyEnvironment}
          environmentId={ENVIRONMENT_ID}
          target={group}
        />
      </RegistryContext.Provider>,
    );
    await expect
      .element(screen.getByRole("heading", { name: "Inherited instructions" }))
      .toBeVisible();
    await expect.element(screen.getByText("Group · Ops")).toBeVisible();
    await expect.element(screen.getByText("Parent · Lead")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "This list shows only the inherited instructions that fit in the size limit.",
        ),
      )
      .toBeVisible();
    const editor = screen.getByRole("textbox", { name: "Child instructions for this group" });
    await expect.element(editor).toHaveValue("Run the release checklist");
    await expect
      .element(screen.getByRole("textbox", { name: "Child instructions for this thread" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Save child instructions" }))
      .toBeDisabled();
    await screen.getByRole("button", { name: "Clear child instructions" }).click();
    await expect.poll(() => cleared).toEqual([{ target: group, expectedRevision: 3 }]);
  });

  it("keeps a child draft and inherited retry available while the Constitution loads", async () => {
    const load = Promise.withResolvers<void>();
    using env = await createConstitutionHarness({
      onGet: () =>
        Effect.promise(async () => {
          await load.promise;
          return { constitution: makeConstitution() };
        }),
      governance: {
        [WS_METHODS.hierarchyPolicyRead]: () => Effect.succeed({ policy: null, revision: 0 }),
        [WS_METHODS.hierarchyPolicyInherited]: () =>
          Effect.fail(new HierarchyRequestError({ message: "Disconnected" })),
      },
    });
    using _inherited = vi
      .spyOn(hierarchyEnvironment, "inherited")
      .mockImplementation(env.hierarchyEnvironment.inherited);
    using _read = vi
      .spyOn(hierarchyEnvironment, "read")
      .mockImplementation(env.hierarchyEnvironment.read);
    using _permission = vi
      .spyOn(hierarchyEnvironment.set, "permissionAtom")
      .mockImplementation(env.hierarchyEnvironment.set.permissionAtom);
    await using _screen = await renderDrawer(env);

    await expect.element(page.getByText("Loading Constitution…")).toBeVisible();
    const retry = page.getByRole("button", { name: /Could not load inherited instructions/ });
    await expect.element(retry).toBeVisible();
    const child = page.getByRole("textbox", { name: "Child instructions for this thread" });
    await expect.element(child).toBeEnabled();
    await child.fill("Check the release notes.");
    load.resolve();
    await expect
      .element(page.getByRole("textbox", { name: "Instructions (THREAD.md)" }))
      .toHaveValue("Write tests first.");
    await expect.element(child).toHaveValue("Check the release notes.");
    await expect.element(retry).toBeVisible();
  });

  it("sends only after the updated preview and retries the same frozen broadcast", async () => {
    const sent: HierarchyBroadcastSendInput[] = [];
    const close = vi.fn();
    using env = await createConstitutionHarness({
      governance: {
        [WS_METHODS.hierarchyBroadcastPreview]: (input: HierarchyBroadcastPreviewInput) =>
          Effect.succeed({
            recipients:
              input.scope === "direct_children"
                ? []
                : [{ threadId: "leaf", title: "Leaf", status: "active" }],
            skipped: [{ threadId: "idle", title: "Other", reason: "idle" }],
            recipientCount: input.scope === "direct_children" ? 0 : 1,
            skippedTotal: 401,
            skippedCounts: { idle: 401 },
          }),
        [WS_METHODS.hierarchyBroadcastSend]: (input: HierarchyBroadcastSendInput) => {
          sent.push(input);
          return sent.length === 1
            ? Effect.fail(new HierarchyRequestError({ message: "Disconnected" }))
            : Effect.succeed({
                broadcastId: input.broadcastId,
                replayed: true,
                skippedTotal: 1,
                skippedCounts: { idle: 1 },
                counts: { steered: 1, queued: 0, started: 0, skipped: 1, failed: 0 },
                outcomes: [],
              });
        },
      },
    });
    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ToastProvider timeout={0}>
          <HierarchyBroadcastDialog
            environment={env.hierarchyEnvironment}
            environmentId={ENVIRONMENT_ID}
            root={{ kind: "thread", threadId: THREAD_ID }}
            broadcastId="retry-id"
            title="Parent"
            close={close}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );
    await expect.element(page.getByText("Idle", { exact: true })).toBeVisible();
    const send = page.getByRole("button", { name: "Send", exact: true });
    const message = page.getByRole("textbox", { name: "Message" });
    await message.fill("Proceed");
    await expect.element(send).toBeDisabled();
    await page.getByText("All descendants").click();
    await expect.element(page.getByText("Leaf")).toBeVisible();
    await expect.element(page.getByText(/401 skipped/)).toBeVisible();
    await send.click();
    await expect.element(message).toBeDisabled();
    await page.getByRole("button", { name: "Retry" }).click();
    await expect.poll(() => close.mock.calls.length).toBe(1);
    expect(sent[0]).toMatchObject({
      broadcastId: "retry-id",
      scope: "all_descendants",
      text: "Proceed",
    });
    expect(sent[1]).toEqual(sent[0]);
  });

  it("shows active role and THREAD.md indicator on ThreadConstitutionBadge", async () => {
    const onClick = vi.fn();
    const badgeRole = (name: string, isSet = true) => ({
      name,
      isSet,
      matches: true,
      template: BUILTIN_ENVIRONMENT_TEMPLATES.default,
    });
    await using screen = await render(
      <ThreadConstitutionBadge
        summary={null}
        role={badgeRole("Default", false)}
        onClick={onClick}
      />,
    );

    const emptyTrigger = screen.getByRole("button", { name: "Constitution", exact: true });
    await expect.element(emptyTrigger.getByText("Constitution", { exact: true })).toBeVisible();
    expect(screen.container.querySelector("[data-constitution-doc-indicator]")).toBeNull();
    await emptyTrigger.click();
    expect(onClick).toHaveBeenCalledTimes(1);

    // A document without a role keeps the page name on the pill.
    await screen.rerender(
      <ThreadConstitutionBadge
        summary={{
          threadRole: "none",
          revision: NonNegativeInt.make(2),
          promptRevision: NonNegativeInt.make(0),
          hasThreadDoc: true,
        }}
        role={badgeRole("Default", false)}
        onClick={onClick}
      />,
    );

    const docTrigger = screen.getByRole("button", { name: "Constitution", exact: true });
    await expect.element(docTrigger.getByText("Constitution", { exact: true })).toBeVisible();
    await expect
      .element(docTrigger.getByText("THREAD.md", { exact: true }))
      .not.toBeInTheDocument();
    expect(screen.container.querySelector("[data-constitution-doc-indicator]")).not.toBeNull();

    await screen.rerender(
      <ThreadConstitutionBadge
        summary={{
          threadRole: "worker",
          customRoleName: "Security Auditor",
          revision: NonNegativeInt.make(3),
          promptRevision: NonNegativeInt.make(1),
          hasThreadDoc: true,
        }}
        role={badgeRole("Security Auditor")}
        onClick={onClick}
      />,
    );

    const activeTrigger = screen.getByRole("button", {
      name: "Constitution, Security Auditor",
      exact: true,
    });
    // The page name stays on the pill. The role shows beside it as context.
    await expect.element(activeTrigger.getByText("Constitution", { exact: true })).toBeVisible();
    await expect
      .element(activeTrigger.getByText("Security Auditor", { exact: true }))
      .toBeVisible();
    expect(screen.container.querySelector("[data-constitution-doc-indicator]")).not.toBeNull();
    await activeTrigger.click();
    expect(onClick).toHaveBeenCalledTimes(2);

    await screen.rerender(
      <ThreadConstitutionBadge
        summary={{
          threadRole: "orch",
          customRoleId: "release-orch",
          revision: NonNegativeInt.make(4),
          promptRevision: NonNegativeInt.make(1),
          hasThreadDoc: false,
        }}
        role={badgeRole("Release Orch")}
        onClick={onClick}
      />,
    );
    const customTrigger = screen.getByRole("button", {
      name: "Constitution, Release Orch",
      exact: true,
    });
    await expect.element(customTrigger).toBeVisible();
    await expect.element(customTrigger.getByText("Constitution", { exact: true })).toBeVisible();
    await expect.element(customTrigger.getByText("Release Orch", { exact: true })).toBeVisible();
  });

  it("edits THREAD.md and decision authority, toggles preview, saves with expectedRevision, and updates revision", async () => {
    const updates: Array<ThreadConstitutionUpdateInput> = [];
    using env = await createConstitutionHarness({
      canEdit: true,
      onGet: () => Effect.succeed({ constitution: makeConstitution() }),
      onUpdate: (input) =>
        Effect.sync(() => {
          updates.push(input);
          return {
            constitution: makeConstitution({
              standingAuthority: input.standingAuthority ?? "ask-first",
              threadRole: input.threadRole ?? "worker",
              threadDoc: input.threadDoc ?? "",
              revision: NonNegativeInt.make(2),
              updatedAt: IsoDateTime.make("2026-12-19T00:05:00.000Z"),
            }),
          };
        }),
    });

    await using _screen = await renderDrawer(env);

    await expect
      .element(page.getByRole("dialog", { name: "Constitution", exact: true }))
      .toBeVisible();
    await expect.element(page.getByText("rev 1")).toBeVisible();
    await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();

    const editor = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
    await expect.element(editor).toHaveValue("Write tests first.");

    const decision = page.getByRole("group", { name: "Decision authority" });
    await expect
      .element(decision.getByRole("button", { name: "Decide within limits" }))
      .toBeVisible();
    await decision.getByRole("button", { name: "Act on routine and log" }).click();
    await expect.element(page.getByText("Unsaved changes")).toBeVisible();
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
    await expect
      .element(page.getByText("Handle routine work and record each choice."))
      .toBeVisible();
    expect(updates).toEqual([
      {
        threadId: THREAD_ID,
        standingAuthority: "act-and-log",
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

    const editor = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
    await expect
      .element(editor)
      .toHaveAttribute(
        "placeholder",
        "Write Markdown instructions, constraints, or conventions for this thread…",
      );
    await page.getByRole("button", { name: "Preview" }).click();
    await expect.element(page.getByText("No Instructions (THREAD.md) yet.")).toBeVisible();
    await page.getByRole("button", { name: "Edit" }).click();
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

    const editor = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
    await editor.fill("Stale local edit");
    await page.getByRole("button", { name: "Save" }).click();

    await expect.element(page.getByText("Revision conflict")).toBeVisible();
    await page.getByRole("button", { name: "Reload latest" }).click();

    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expect.element(page.getByText("Revision conflict")).not.toBeInTheDocument();
    expect(getCalls).toBe(1);
    await expect.element(editor).toHaveValue("Stale local edit");
    const newRevisionShown = page.getByText("Another change came first", { exact: true });
    await expect.element(newRevisionShown).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Reload latest" }))
      .not.toBeInTheDocument();

    await page.getByRole("button", { name: "Revert", exact: true }).click();
    await expect.element(editor).toHaveValue("Updated by MCP agent.");
    await expect.element(newRevisionShown).not.toBeInTheDocument();
  });

  it("gates editing cleanly when update permissionAtom is false", async () => {
    using env = await createConstitutionHarness({
      canEdit: false,
      initial: makeConstitution({ threadRole: "reviewer", threadDoc: "Read-only directives." }),
    });

    await using _screen = await renderDrawer(env);

    await expect.element(page.getByText("Read-only access")).toBeVisible();
    await expect
      .element(
        page.getByText(
          "You do not have permission to edit this thread's role or Instructions (THREAD.md).",
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Instructions (THREAD.md)" }))
      .toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Decide within limits" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Revert" })).toBeDisabled();
  });

  it("is read-only on a helper thread, which the server never lets a person change", async () => {
    using env = await createConstitutionHarness({
      initial: makeConstitution({ threadRole: "answerer", tunesThreadId: ThreadId.make("target") }),
      shell: {
        id: THREAD_ID,
        environmentId: ENVIRONMENT_ID,
        constitutionSummary: { revision: 1, tunesThreadId: ThreadId.make("target") },
      } as unknown as EnvironmentThreadShell,
    });
    await using _screen = await renderDrawer(env);
    await expect
      .element(page.getByText(/^This thread helps with the Constitution of another thread/))
      .toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Instructions (THREAD.md)" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Change the role" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("shows the stored prompt snapshot on an unchanged role and the default prompt at once after a role switch", async () => {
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

    // The thread's copy of the role prompt starts behind a disclosure.
    await expect
      .element(page.getByRole("textbox", { name: "Role prompt", exact: true }))
      .not.toBeInTheDocument();
    const promptToggle = page.getByRole("button", { name: "Role prompt", exact: true });
    await expect.element(promptToggle).toHaveAttribute("aria-expanded", "false");
    await promptToggle.click();
    // The unchanged role shows its stored snapshot, not the current default.
    const promptEditor = page.getByRole("textbox", { name: "Role prompt", exact: true });
    await expect.element(promptEditor).toHaveValue(storedPrompt);
    // An edit survives closing and opening the disclosure.
    await promptEditor.fill("Edited role copy.");
    await promptToggle.click();
    await expect.element(promptEditor).not.toBeInTheDocument();
    await expect.element(page.getByText("Unsaved changes")).toBeVisible();
    await promptToggle.click();
    await expect.element(promptEditor).toHaveValue("Edited role copy.");
    await promptEditor.fill(storedPrompt);
    await expect.element(page.getByText("Role prompt", { exact: true })).toBeVisible();
    await promptToggle.click();

    // The stored prompt differs from the default, so the switch asks. It needs no Save.
    await pickRole(/^Review/, "Use the new prompt");
    await expect.element(page.getByText("rev 3")).toBeVisible();
    await expect.element(roleSection().getByText("Review", { exact: true })).toBeVisible();
    await promptToggle.click();
    await expect.element(promptEditor).toHaveValue(GOVERNANCE_ROLE_DEFAULT_PROMPTS.reviewer);

    // A role change never sends the old snapshot, so the server takes the new default.
    expect(updates[0]).toEqual({
      threadId: THREAD_ID,
      threadRole: "reviewer",
      customRoleId: null,
      expectedRevision: 2,
    });

    await pickRole(/^Minimal/);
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
    await expect.element(header).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Effective permissions", exact: true }).click();
    await expect.element(header).toBeVisible();
    await expect
      .poll(() => document.querySelector("[data-constitution-authority-header]")?.textContent)
      .toContain("- Custom role: Release Orch (extends Orch)");
    const permissions = page.getByRole("region", { name: "Effective permissions" });
    await expect.element(permissions).toBeVisible();
    expect(permissions.element().textContent).toMatch(/^Effective permissions/);
    await expect.element(page.getByText("Enforced, read-only")).toBeVisible();
    await expect.element(page.getByText("Merge denied by custom role")).toBeVisible();
    await expect.element(page.getByText("Write allowed by role")).toBeVisible();
    // No Stakeholder Owner: the Orch fails closed.
    await expect
      .element(page.getByText(/The strictest setting applies. The Orch must ask an Owner/))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "No Stakeholder Owner. The Orch cannot merge directly into an integration branch.",
        ),
      )
      .toBeVisible();
    await expect.element(page.getByText("Integration merges: Ask an Owner")).toBeVisible();

    await page.getByRole("button", { name: "Add Stakeholder Owner" }).click();
    await page.getByRole("textbox", { name: "Owner thread id" }).fill("owner-synthetic");
    const mode = page.getByRole("combobox", { name: "Integration merges" });
    await expect.element(mode).toHaveTextContent("Ask an Owner");
    await mode.click();
    await page.getByRole("option", { name: "Merge directly" }).click();
    await expect.element(page.getByText("Integration merges: Merge directly")).toBeVisible();
    await expect
      .element(page.getByText(/merges directly only if its role allows merges/))
      .toBeVisible();
  });

  it("wraps a long Owner scope target inside the drawer at 390 px", async () => {
    const target = "abcdefghij".repeat(10);
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({
        threadRole: "owner",
        promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
        ownerScope: { kind: "repo", target },
      }),
    });
    await using _screen = await renderDrawer(env);
    await using _viewport = await narrowViewport();

    await expect
      .poll(() => document.querySelector("[data-owner-scope-summary]")?.textContent)
      .toContain(target);
    const summary = requireElement("[data-owner-scope-summary]");
    const scrollArea = requireElement('[data-slot="scroll-area-viewport"]');
    await expect.poll(() => hasHorizontalOverflow(summary)).toBe(false);
    await expect.poll(() => hasHorizontalOverflow(scrollArea)).toBe(false);
  });

  it("tells two long merge requests apart at 390 px", async () => {
    const first = `${REQUEST_URL_PREFIX}1842`;
    const second = `${REQUEST_URL_PREFIX}2957`;
    const decisions: Array<unknown> = [];
    using env = await createOwnerWithRequests(
      [makePendingApproval("approval-1842", first), makePendingApproval("approval-2957", second)],
      decisions,
    );
    await using _screen = await renderDrawer(env);
    await using _viewport = await narrowViewport();

    const panel = page.getByRole("region", { name: "Main merges" });
    await openMergeRequests();
    const firstRow = panel.getByRole("group", { name: `#1842 ${first}`, exact: true });
    const secondRow = panel.getByRole("group", { name: `#2957 ${second}`, exact: true });
    await expect.element(firstRow.getByText("#1842", { exact: true })).toBeVisible();
    await expect.element(secondRow.getByText("#2957", { exact: true })).toBeVisible();

    const urls = [firstRow, secondRow].map((row) => {
      const url = row.element().querySelector<HTMLElement>("[data-approval-detail]");
      if (url === null) throw new Error("Missing request URL");
      return url;
    });
    expect(urls.map((url) => url.textContent)).toEqual([first, second]);
    for (const url of urls) await expect.poll(() => hasHorizontalOverflow(url)).toBe(false);
    const scrollArea = panel.element().closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (scrollArea === null) throw new Error("Missing drawer scroll area");
    await expect.poll(() => hasHorizontalOverflow(scrollArea)).toBe(false);

    panel.getByRole("button", { name: "Merge requests", exact: true }).element().focus();
    const reached = new Set<Element | null>();
    for (let press = 0; press < 8; press += 1) {
      await userEvent.tab();
      reached.add(document.activeElement);
    }
    expect(urls.every((url) => reached.has(url))).toBe(true);

    await secondRow.getByRole("button", { name: "Approve" }).click();
    await expect
      .poll(() => decisions)
      .toEqual([{ approvalId: "approval-2957", decision: "approved" }]);
  });

  it("names a merge request with no number by its whole URL", async () => {
    const url = `${REQUEST_URL_PREFIX}new/a-branch-name-without-a-pull-request-number`;
    using env = await createOwnerWithRequests([makePendingApproval("approval-new", url)], []);
    await using _screen = await renderDrawer(env);
    await using _viewport = await narrowViewport();

    const panel = page.getByRole("region", { name: "Main merges" });
    await panel.getByRole("button", { name: "Merge requests", exact: true }).click();
    const row = panel.getByRole("group", { name: url, exact: true });
    await expect.element(row).toBeVisible();
    expect(row.element().textContent).not.toContain("#");
    const text = row.element().querySelector<HTMLElement>("[data-approval-detail]");
    expect(text?.textContent).toBe(url);
    await expect.poll(() => (text ? hasHorizontalOverflow(text) : true)).toBe(false);
  });

  it("stages the previous parent prompt and saves it against the refreshed revision", async () => {
    const previousDefaultPrompt = "Earlier role prompt.";
    const updates: ThreadConstitutionUpdateInput[] = [];
    const initial = makeConstitution({
      threadRole: "orch",
      promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.orch,
      previousDefaultPrompt,
      revision: NonNegativeInt.make(2),
    });
    using env = await createConstitutionHarness({
      canEdit: true,
      initial,
      onUpdate: (input) =>
        Effect.sync(() => {
          updates.push(input);
          return {
            constitution: makeConstitution({
              threadRole: "orch",
              promptSnapshot: previousDefaultPrompt,
              revision: NonNegativeInt.make(3),
            }),
          };
        }),
    });
    await using _screen = await renderDrawer(env);
    const restore = page.getByRole("button", { name: "Restore previous prompt" });
    await restore.click();
    await expect.element(restore).toBeDisabled();
    expect(updates).toHaveLength(0);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.element(page.getByText("rev 3", { exact: true })).toBeVisible();
    expect(updates).toEqual([
      { threadId: THREAD_ID, expectedRevision: 2, promptSnapshot: previousDefaultPrompt },
    ]);
    await expect.element(restore).not.toBeInTheDocument();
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
    await page.getByRole("button", { name: "Role prompt", exact: true }).click();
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
      .element(page.getByRole("textbox", { name: "Role prompt", exact: true }))
      .toHaveValue(GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker);
    expect(syncCalls).toEqual([{ threadId: THREAD_ID, expectedRevision: 3 }]);
  });

  describe("with unsaved Instructions and a newer role default", () => {
    const OLD_PROMPT = "Old worker prompt.";
    const SHIPPED = GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker;
    const EDIT = "Unsaved Instructions edit.";
    const SAVED_DOC = "Write tests first.";
    const AFTER_SYNC = {
      promptSnapshot: SHIPPED,
      promptSourceHash: computePromptSourceHash(SHIPPED),
      promptRevision: NonNegativeInt.make(2),
      updatedAt: IsoDateTime.make("2026-12-19T00:20:00.000Z"),
    };

    function createDriftHarness(
      updates: Array<ThreadConstitutionUpdateInput>,
      options: Pick<
        Parameters<typeof createConstitutionHarness>[0],
        "onGet" | "onUpdate" | "onSyncDefault"
      > = {},
    ) {
      return createConstitutionHarness({
        canEdit: true,
        initial: makeConstitution({
          promptSnapshot: OLD_PROMPT,
          promptSourceHash: computePromptSourceHash(OLD_PROMPT),
          revision: NonNegativeInt.make(3),
        }),
        onSyncDefault: () =>
          Effect.succeed({
            constitution: makeConstitution({
              ...AFTER_SYNC,
              revision: NonNegativeInt.make(4),
            }),
          }),
        onUpdate: (input) =>
          Effect.sync(() => {
            updates.push(input);
            return {
              constitution: makeConstitution({
                ...AFTER_SYNC,
                threadDoc: input.threadDoc ?? "",
                revision: NonNegativeInt.make((input.expectedRevision ?? 0) + 1),
                updatedAt: IsoDateTime.make("2026-12-19T00:40:00.000Z"),
              }),
            };
          }),
        ...options,
      });
    }

    async function editThenSync() {
      const instructions = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
      await instructions.fill(EDIT);
      await expect.element(page.getByText("Unsaved changes")).toBeVisible();
      await page.getByRole("button", { name: "Role prompt", exact: true }).click();
      await page.getByRole("button", { name: "Sync from default" }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Sync", exact: true })
        .click();
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect
        .element(page.getByRole("textbox", { name: "Role prompt", exact: true }))
        .toHaveValue(SHIPPED);
      await expect.element(instructions).toHaveValue(EDIT);
      await expect.element(page.getByText("Unsaved changes")).toBeVisible();
      return instructions;
    }

    it("keeps unsaved Instructions through a sync and saves them on the new revision", async () => {
      const updates: Array<ThreadConstitutionUpdateInput> = [];
      using env = await createDriftHarness(updates);
      await using _screen = await renderDrawer(env);

      const instructions = await editThenSync();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect
        .poll(() => updates)
        .toEqual([{ threadId: THREAD_ID, threadDoc: EDIT, expectedRevision: 4 }]);
      await expect.element(page.getByText("rev 5")).toBeVisible();
      await expect.element(instructions).toHaveValue(EDIT);
      await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
    });

    it("keeps the Instructions when a refresh follows the sync, then saves on that revision", async () => {
      const updates: Array<ThreadConstitutionUpdateInput> = [];
      const gets: Array<unknown> = [];
      using env = await createDriftHarness(updates, {
        onGet: (input) =>
          Effect.sync(() => {
            gets.push(input);
            return {
              constitution: makeConstitution({
                ...AFTER_SYNC,
                threadDoc: SAVED_DOC,
                revision: NonNegativeInt.make(5),
                updatedAt: IsoDateTime.make("2026-12-19T00:30:00.000Z"),
              }),
            };
          }),
      });
      await using screen = await renderDrawer(env);

      const instructions = await editThenSync();
      expect(gets).toEqual([]);
      await screen.rerender(drawerElement(env, undefined, 5));
      await expect.poll(() => gets).toEqual([{ threadId: THREAD_ID }]);
      // The badge reads the cached revision, so rev 5 means the refresh finished.
      await expect.element(page.getByText("rev 5")).toBeVisible();
      await expect.element(instructions).toHaveValue(EDIT);
      await expect.element(page.getByText("Unsaved changes")).toBeVisible();

      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect
        .poll(() => updates)
        .toEqual([{ threadId: THREAD_ID, threadDoc: EDIT, expectedRevision: 5 }]);
      await expect.element(page.getByText("rev 6")).toBeVisible();
      await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
    });

    it("keeps the draft on a revision conflict and discards it on Revert", async () => {
      const updates: Array<ThreadConstitutionUpdateInput> = [];
      using env = await createDriftHarness(updates, {
        onUpdate: (input) =>
          Effect.sync(() => updates.push(input)).pipe(
            Effect.andThen(
              Effect.fail(
                new ThreadConstitutionRevisionConflictError({
                  threadId: THREAD_ID,
                  expectedRevision: NonNegativeInt.make(4),
                  actualRevision: NonNegativeInt.make(9),
                }),
              ),
            ),
          ),
      });
      await using _screen = await renderDrawer(env);

      const instructions = await editThenSync();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect.element(page.getByText("Revision conflict")).toBeVisible();
      await expect.element(instructions).toHaveValue(EDIT);
      expect(updates).toEqual([{ threadId: THREAD_ID, threadDoc: EDIT, expectedRevision: 4 }]);

      await page.getByRole("button", { name: "Revert", exact: true }).click();
      await expect.element(instructions).toHaveValue(SAVED_DOC);
      await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
      await expect
        .element(page.getByRole("textbox", { name: "Role prompt", exact: true }))
        .toHaveValue(SHIPPED);
    });

    it("keeps the draft and writes nothing when the sync hits a revision conflict", async () => {
      const updates: Array<ThreadConstitutionUpdateInput> = [];
      const syncs: Array<unknown> = [];
      using env = await createDriftHarness(updates, {
        onSyncDefault: (input) =>
          Effect.sync(() => syncs.push(input)).pipe(
            Effect.andThen(
              Effect.fail(
                new ThreadConstitutionRevisionConflictError({
                  threadId: THREAD_ID,
                  expectedRevision: NonNegativeInt.make(3),
                  actualRevision: NonNegativeInt.make(9),
                }),
              ),
            ),
          ),
      });
      await using _screen = await renderDrawer(env);

      const instructions = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
      await instructions.fill(EDIT);
      await page.getByRole("button", { name: "Role prompt", exact: true }).click();
      await page.getByRole("button", { name: "Sync from default" }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("button", { name: "Sync", exact: true }).click();
      await expect.element(page.getByText("Revision conflict")).toBeVisible();
      await expect.element(dialog).not.toBeInTheDocument();

      expect(syncs).toEqual([{ threadId: THREAD_ID, expectedRevision: 3 }]);
      expect(updates).toEqual([]);
      await expect.element(page.getByText("rev 3")).toBeVisible();
      await expect.element(instructions).toHaveValue(EDIT);
      await expect.element(page.getByText("Unsaved changes")).toBeVisible();
      await expect
        .element(page.getByRole("textbox", { name: "Role prompt", exact: true }))
        .toHaveValue(OLD_PROMPT);
    });

    it("closes the dialog and shows the alert when the sync fails with another error", async () => {
      using env = await createDriftHarness([], {
        onSyncDefault: () =>
          Effect.fail(
            new ThreadConstitutionOperationError({
              threadId: THREAD_ID,
              operation: "syncDefault",
            }),
          ),
      });
      await using _screen = await renderDrawer(env);

      await page.getByRole("button", { name: "Sync from default" }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("button", { name: "Sync", exact: true }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      await expect.element(page.getByText("Failed to save Constitution")).toBeVisible();
      await expect
        .element(page.getByText(/Failed to syncDefault thread constitution/))
        .toBeVisible();
      await expect.element(page.getByText("Revision conflict")).not.toBeInTheDocument();
    });

    it("takes the new revision for a clean draft on Sync", async () => {
      const updates: Array<ThreadConstitutionUpdateInput> = [];
      using env = await createDriftHarness(updates);
      await using _screen = await renderDrawer(env);

      await page.getByRole("button", { name: "Role prompt", exact: true }).click();
      await page.getByRole("button", { name: "Sync from default" }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Sync", exact: true })
        .click();
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect
        .element(page.getByRole("textbox", { name: "Role prompt", exact: true }))
        .toHaveValue(SHIPPED);
      await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
      await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    });
  });

  describe("Constitution server refresh", () => {
    const original = "Original instructions.";
    const edited = "Local instructions.";
    const originalPrompt = "Original role prompt.";
    const changedPrompt = "Updated role prompt.";
    const initial = makeConstitution({
      threadDoc: original,
      promptSnapshot: originalPrompt,
      promptSourceHash: computePromptSourceHash(originalPrompt),
      revision: NonNegativeInt.make(3),
    });

    it.each([
      { label: "takes another writer's edit to an untouched field", changeDoc: false, dirty: true },
      { label: "keeps the local edit to the same field", changeDoc: true, dirty: true },
      { label: "refreshes a clean draft", changeDoc: true, dirty: false },
    ])("$label", async ({ changeDoc, dirty }) => {
      const updates: Array<ThreadConstitutionUpdateInput> = [];
      const reads: Array<unknown> = [];
      const newPrompt = changeDoc && dirty ? originalPrompt : changedPrompt;
      const latest = makeConstitution({
        ...initial,
        revision: NonNegativeInt.make(4),
        threadDoc: changeDoc ? "Server instructions." : original,
        promptSnapshot: newPrompt,
        promptSourceHash: computePromptSourceHash(newPrompt),
        updatedAt: IsoDateTime.make("2026-12-19T00:40:00.000Z"),
      });
      using env = await createConstitutionHarness({
        canEdit: true,
        initial,
        onGet: (input) =>
          Effect.sync(() => {
            reads.push(input);
            return { constitution: latest };
          }),
        onUpdate: (input) =>
          Effect.sync(() => {
            updates.push(input);
            return {
              constitution: makeConstitution({
                ...latest,
                threadDoc: input.threadDoc ?? latest.threadDoc,
                revision: NonNegativeInt.make(5),
                updatedAt: IsoDateTime.make("2026-12-19T00:50:00.000Z"),
              }),
            };
          }),
      });
      await using screen = await renderDrawer(env);
      const instructions = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
      await expect.element(instructions).toHaveValue(original);
      if (dirty) await instructions.fill(edited);
      await page.getByRole("button", { name: "Role prompt", exact: true }).click();
      const prompt = page.getByRole("textbox", { name: "Role prompt", exact: true });
      await expect.element(prompt).toHaveValue(originalPrompt);
      await screen.rerender(drawerElement(env, undefined, 4));
      await expect.element(page.getByText("rev 4")).toBeVisible();
      expect(reads).toEqual([{ threadId: THREAD_ID }]);
      expect(updates).toEqual([]);
      await expect.element(instructions).toHaveValue(dirty ? edited : latest.threadDoc);
      await expect.element(prompt).toHaveValue(newPrompt);
      const save = page.getByRole("button", { name: "Save", exact: true });
      if (dirty) {
        await expect.element(page.getByText("Unsaved changes")).toBeVisible();
        await save.click();
        await expect.element(page.getByText("rev 5")).toBeVisible();
        expect(updates).toEqual([{ threadId: THREAD_ID, threadDoc: edited, expectedRevision: 4 }]);
      }
      await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
      await expect.element(save).toBeDisabled();
      await expect.element(prompt).toHaveValue(newPrompt);
    });

    it("resets a dirty drawer when the thread changes", async () => {
      const other = ThreadId.make("other-thread");
      const reads: Array<unknown> = [];
      using env = await createConstitutionHarness({
        canEdit: true,
        initial,
        onGet: (input) =>
          Effect.sync(() => {
            reads.push(input);
            return {
              constitution: makeConstitution({
                threadId: other,
                threadDoc: "Other thread instructions.",
                revision: NonNegativeInt.make(2),
              }),
            };
          }),
      });
      await using screen = await renderDrawer(env);
      const instructions = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
      await instructions.fill(edited);
      await expect.element(page.getByText("Unsaved changes")).toBeVisible();
      await screen.rerender(drawerElement(env, undefined, 2, other));
      await expect.element(page.getByText("rev 2")).toBeVisible();
      expect(reads).toEqual([{ threadId: other }]);
      await expect.element(instructions).toHaveValue("Other thread instructions.");
      await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
      await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    });

    describe("scope and Stakeholder inputs", () => {
      const owner = makeConstitution({
        threadRole: "owner",
        promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
        threadDoc: original,
        revision: NonNegativeInt.make(3),
      });
      const savedScope = { kind: "repo", target: "acme/web", paths: ["src", "docs"] } as const;
      const target = () => page.getByRole("textbox", { name: "Owner scope target" });
      const paths = () => page.getByRole("textbox", { name: "Owner scope paths" });

      function createHarness(base: ThreadConstitution, changes: Partial<ThreadConstitution> = {}) {
        const latest = makeConstitution({
          ...base,
          ...changes,
          revision: NonNegativeInt.make(4),
          updatedAt: IsoDateTime.make("2026-12-19T00:40:00.000Z"),
        });
        return createConstitutionHarness({
          canEdit: true,
          initial: base,
          onGet: () => Effect.succeed({ constitution: latest }),
        });
      }

      async function refreshToRevision4(
        screen: Awaited<ReturnType<typeof renderDrawer>>,
        env: Awaited<ReturnType<typeof createConstitutionHarness>>,
      ) {
        await screen.rerender(drawerElement(env, undefined, 4));
        await expect.element(page.getByText("rev 4")).toBeVisible();
      }

      it("keeps typed scope paths, their focus and the next keys across a new revision", async () => {
        using env = await createHarness(owner, { standingAuthority: "act-and-log" });
        await using screen = await renderDrawer(env);
        const instructions = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
        await instructions.fill(edited);
        await paths().fill("src/api");
        await refreshToRevision4(screen, env);
        await expect.element(paths()).toHaveValue("src/api");
        await expect.element(paths()).toHaveFocus();
        await userEvent.keyboard("/v2");
        await expect.element(paths()).toHaveValue("src/api/v2");
        await expect.element(instructions).toHaveValue(edited);
      });

      it("keeps the scope paths while the target is cleared for retyping", async () => {
        using env = await createHarness({ ...owner, ownerScope: savedScope });
        await using screen = await renderDrawer(env);
        await expect.element(paths()).toHaveValue("src, docs");
        await target().fill("");
        await refreshToRevision4(screen, env);
        await expect.element(target()).toHaveValue("");
        await expect.element(paths()).toHaveValue("src, docs");
      });

      it("keeps the focus in the target while the user types across a new revision", async () => {
        using env = await createHarness(owner);
        await using screen = await renderDrawer(env);
        await target().fill("acme/");
        await refreshToRevision4(screen, env);
        await expect.element(target()).toHaveFocus();
        await userEvent.keyboard("web");
        await expect.element(target()).toHaveValue("acme/web");
      });

      it("shows a scope that another writer changed and keeps the Instructions", async () => {
        using env = await createHarness(
          { ...owner, ownerScope: savedScope },
          { ownerScope: { kind: "repo", target: "acme/server", paths: ["lib"] } },
        );
        await using screen = await renderDrawer(env);
        const instructions = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
        await instructions.fill(edited);
        await refreshToRevision4(screen, env);
        await expect.element(target()).toHaveValue("acme/server");
        await expect.element(paths()).toHaveValue("lib");
        await expect.element(instructions).toHaveValue(edited);
      });

      it("restores the saved scope inputs on Revert", async () => {
        using env = await createHarness({ ...owner, ownerScope: savedScope });
        await using _screen = await renderDrawer(env);
        await target().fill("acme/other");
        await paths().fill("lib");
        await page.getByRole("button", { name: "Revert", exact: true }).click();
        await expect.element(target()).toHaveValue("acme/web");
        await expect.element(paths()).toHaveValue("src, docs");
      });

      it("keeps a Stakeholder row with no id across a new revision", async () => {
        const orch = makeConstitution({
          threadRole: "orch",
          promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.orch,
          threadDoc: original,
          revision: NonNegativeInt.make(3),
        });
        using env = await createHarness(orch);
        await using screen = await renderDrawer(env);
        await page.getByRole("button", { name: "Add Stakeholder Owner" }).click();
        await expect.element(page.getByRole("textbox", { name: "Owner thread id" })).toBeVisible();
        await refreshToRevision4(screen, env);
        await expect.element(page.getByRole("textbox", { name: "Owner thread id" })).toBeVisible();
      });
    });
  });

  describe("with a change from another writer", () => {
    const EDIT = "Local instructions.";
    const PROMPT_EDIT = "Edited Worker prompt.";
    const BEHIND = /This drawer still shows an older revision\./;
    const LATEST = /This drawer now shows the latest revision\./;
    const EDITS_KEPT = /Your unsaved edits are still here/;
    const SAME_ROLE_ONLY = /A Role prompt edit stays only while the role is the same\./;
    const worker = makeConstitution({ revision: NonNegativeInt.make(3) });
    const owner = makeConstitution({
      threadRole: "owner",
      promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
      revision: NonNegativeInt.make(3),
    });
    const otherThread = ThreadId.make("other-thread");

    const instructions = () => page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
    const rolePrompt = () => page.getByRole("textbox", { name: "Role prompt", exact: true });
    const save = () => page.getByRole("button", { name: "Save", exact: true });
    const footerReload = () => page.getByRole("button", { name: "Reload", exact: true });
    const reloadLatest = () => page.getByRole("button", { name: "Reload latest" });
    const droppedTexts = () =>
      Array.from(
        document.querySelectorAll("[data-dropped-prompt-edit] [role=region]"),
        (box) => box.textContent,
      );

    /** Accepts a write only on its current revision, as the server does. */
    async function createServer(initial: ThreadConstitution, updateReply = Promise.resolve()) {
      const updates: Array<ThreadConstitutionUpdateInput> = [];
      let current = initial;
      const conflict = (expectedRevision: ThreadConstitution["revision"]) =>
        Effect.fail(
          new ThreadConstitutionRevisionConflictError({
            threadId: THREAD_ID,
            expectedRevision,
            actualRevision: current.revision,
          }),
        );
      const write = (changes: Partial<ThreadConstitution>) => {
        current = {
          ...current,
          ...changes,
          revision: NonNegativeInt.make(current.revision + 1),
          updatedAt: IsoDateTime.make("2026-12-19T01:00:00.000Z"),
        };
        return current;
      };
      const env = await createConstitutionHarness({
        canEdit: true,
        initial,
        onGet: (input) =>
          Effect.sync(() => ({
            constitution:
              input.threadId === THREAD_ID
                ? current
                : makeConstitution({
                    threadId: input.threadId,
                    revision: NonNegativeInt.make(2),
                  }),
          })),
        onUpdate: (input) =>
          Effect.gen(function* () {
            updates.push(input);
            yield* Effect.promise(() => updateReply);
            if (input.expectedRevision !== current.revision) {
              return yield* conflict(input.expectedRevision ?? NonNegativeInt.make(0));
            }
            const role = input.threadRole;
            return {
              constitution: write({
                ...(role === undefined
                  ? {}
                  : { threadRole: role, promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS[role] }),
                ...(input.threadDoc === undefined ? {} : { threadDoc: input.threadDoc }),
              }),
            };
          }),
        onSyncDefault: () => Effect.suspend(() => conflict(initial.revision)),
      });
      return { env, updates, write, [Symbol.dispose]: () => env[Symbol.dispose]() };
    }

    const writeReviewer = (server: Awaited<ReturnType<typeof createServer>>) =>
      server.write({
        threadRole: "reviewer",
        promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.reviewer,
      });

    async function editRolePrompt(text: string) {
      await page.getByRole("button", { name: "Role prompt", exact: true }).click();
      await rolePrompt().fill(text);
    }

    const pickReviewer = () => pickRole(/^Review/, "Use the new prompt");

    it.each([
      {
        sender: "Save",
        dirty: true,
        send: async () => {
          await instructions().fill(EDIT);
          await save().click();
        },
      },
      {
        sender: "a grant change",
        dirty: false,
        send: () =>
          page
            .getByRole("region", { name: "Main merges" })
            .getByRole("button", { name: "Standard" })
            .click(),
      },
      {
        sender: "Sync from default",
        dirty: false,
        send: async () => {
          await page.getByRole("button", { name: "Sync from default" }).click();
          await page
            .getByRole("alertdialog")
            .getByRole("button", { name: "Sync", exact: true })
            .click();
        },
      },
    ])("explains a conflict from $sender on both revisions", async ({ dirty, send }) => {
      using server = await createServer(owner);
      await using screen = await renderDrawer(server.env);
      const expectEditsKept = async () => {
        for (const sentence of [EDITS_KEPT, SAME_ROLE_ONLY]) {
          const text = page.getByText(sentence);
          if (dirty) await expect.element(text).toBeVisible();
          else await expect.element(text).not.toBeInTheDocument();
        }
      };
      await expect.element(instructions()).toBeVisible();
      server.write({ standingAuthority: "act-and-log" });
      await send();

      await expect.element(page.getByText("Revision conflict")).toBeVisible();
      await expect.element(page.getByText(BEHIND)).toBeVisible();
      await expect.element(reloadLatest()).toBeEnabled();
      await expectEditsKept();

      await screen.rerender(drawerElement(server.env, undefined, 4));
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.element(page.getByText(LATEST)).toBeVisible();
      await expect.element(page.getByText("Revision conflict")).not.toBeInTheDocument();
      await expect.element(page.getByText(BEHIND)).not.toBeInTheDocument();
      await expect.element(reloadLatest()).not.toBeInTheDocument();
      await expectEditsKept();
    });

    it("keeps the Instructions and typed scope paths on Reload latest, then saves", async () => {
      using server = await createServer(owner);
      await using _screen = await renderDrawer(server.env);
      const paths = page.getByRole("textbox", { name: "Owner scope paths" });
      await instructions().fill(EDIT);
      await paths.fill("src/api");
      server.write({ standingAuthority: "act-and-log" });
      await save().click();
      await reloadLatest().click();

      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.element(instructions()).toHaveValue(EDIT);
      await expect.element(paths).toHaveValue("src/api");
      await expect.element(page.getByText(LATEST)).toBeVisible();
      await save().click();
      await expect.element(page.getByText("rev 5")).toBeVisible();
      await expect.element(page.getByText(LATEST)).not.toBeInTheDocument();
      expect(server.updates).toEqual([
        { threadId: THREAD_ID, threadDoc: EDIT, expectedRevision: 3 },
        { threadId: THREAD_ID, threadDoc: EDIT, expectedRevision: 4 },
      ]);
    });

    it("keeps an edit on the footer Reload", async () => {
      using server = await createServer(worker);
      await using _screen = await renderDrawer(server.env);
      await instructions().fill(EDIT);
      server.write({ standingAuthority: "act-and-log" });
      await footerReload().click();
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.element(instructions()).toHaveValue(EDIT);
      await expect.element(page.getByText("Unsaved changes")).toBeVisible();
    });

    it("clears the conflict banner on a close", async () => {
      using server = await createServer(worker);
      await using _screen = await render(<ClosableDrawer env={server.env} />);
      await instructions().fill(EDIT);
      server.write({ standingAuthority: "act-and-log" });
      await save().click();
      await expect.element(page.getByText("Revision conflict")).toBeVisible();
      await closeAndReopenDrawer();
      await expect.element(instructions()).toHaveValue(EDIT);
      await expect.element(page.getByText("Revision conflict")).not.toBeInTheDocument();
    });

    it("enables Reload again when a refresh overtakes it", async () => {
      const load = Promise.withResolvers<void>();
      using env = await createConstitutionHarness({
        canEdit: true,
        initial: worker,
        onGet: () =>
          Effect.promise(async () => {
            await load.promise;
            return { constitution: { ...worker, revision: NonNegativeInt.make(4) } };
          }),
      });
      await using screen = await renderDrawer(env);
      await footerReload().click();
      await expect.element(footerReload()).toBeDisabled();
      await screen.rerender(drawerElement(env, undefined, 4));
      load.resolve();
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.element(footerReload()).toBeEnabled();
    });

    it("drops a Role prompt edit when another writer changes the role", async () => {
      using server = await createServer(worker);
      await using screen = await renderDrawer(server.env);
      await editRolePrompt(PROMPT_EDIT);
      writeReviewer(server);
      await screen.rerender(drawerElement(server.env, undefined, 4));

      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.element(rolePrompt()).toHaveValue(GOVERNANCE_ROLE_DEFAULT_PROMPTS.reviewer);
      await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
      await expect
        .element(page.getByText(/Your edit of the Role prompt for Worker no longer applies/))
        .toBeVisible();
      expect(droppedTexts()).toEqual([PROMPT_EDIT]);
      await expect
        .element(page.getByRole("group", { name: "Role prompt edit removed" }))
        .toBeVisible();
      const announced = Array.from(
        document.querySelectorAll("[role=alert]"),
        (alert) => alert.textContent ?? "",
      );
      expect(announced.filter((text) => text.includes("no longer applies"))).toEqual([
        "The role changed. Your edit of the Role prompt for Worker no longer applies.",
      ]);

      await instructions().fill(EDIT);
      await save().click();
      await expect.element(page.getByText("rev 5")).toBeVisible();
      expect(server.updates).toEqual([
        { threadId: THREAD_ID, threadDoc: EDIT, expectedRevision: 4 },
      ]);
    });

    it("warns before Reload latest that a Role prompt edit needs the same role", async () => {
      using server = await createServer(worker);
      await using _screen = await renderDrawer(server.env);
      await editRolePrompt(PROMPT_EDIT);
      writeReviewer(server);
      await save().click();
      await expect.element(reloadLatest()).toBeVisible();
      await expect.element(page.getByText(SAME_ROLE_ONLY)).toBeVisible();
      await reloadLatest().click();
      await expect.poll(droppedTexts).toEqual([PROMPT_EDIT]);
    });

    it("shows a long dropped edit in a scroll box and copies it when another writer changes the role", async () => {
      const longEdit = `${"One more rule.\n".repeat(60)}${"x".repeat(400)}`;
      using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
      using server = await createServer(worker);
      await using screen = await renderDrawer(server.env);
      await editRolePrompt(longEdit);
      writeReviewer(server);
      await screen.rerender(drawerElement(server.env, undefined, 4));

      await expect.element(rolePrompt()).toHaveValue(GOVERNANCE_ROLE_DEFAULT_PROMPTS.reviewer);
      await expect
        .element(page.getByRole("region", { name: "Removed Role prompt text for Worker" }))
        .toHaveAttribute("tabindex", "0");
      expect(droppedTexts()).toEqual([longEdit]);
      const box = requireElement("[data-dropped-prompt-edit] [role=region]");
      expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
      expect(hasHorizontalOverflow(box)).toBe(false);
      await page.getByRole("button", { name: "Copy removed text for Worker" }).click();
      await expect.poll(() => write.mock.calls).toEqual([[longEdit]]);
    });

    it("shows the edit that the user's own role choice drops until the user dismisses it", async () => {
      using server = await createServer(worker);
      await using _screen = await render(<ClosableDrawer env={server.env} />);
      await editRolePrompt(PROMPT_EDIT);
      await pickReviewer();
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.poll(droppedTexts).toEqual([PROMPT_EDIT]);
      expect(server.updates).toEqual([
        { threadId: THREAD_ID, threadRole: "reviewer", customRoleId: null, expectedRevision: 3 },
      ]);

      server.write({ standingAuthority: "act-and-log" });
      await footerReload().click();
      await expect.element(page.getByText("rev 5")).toBeVisible();
      await instructions().fill(EDIT);
      await page.getByRole("button", { name: "Revert", exact: true }).click();
      await instructions().fill(EDIT);
      await save().click();
      await expect.element(page.getByText("rev 6")).toBeVisible();
      await closeAndReopenDrawer();
      expect(droppedTexts()).toEqual([PROMPT_EDIT]);

      await page.getByRole("button", { name: "Dismiss removed text for Worker" }).click();
      await expect.poll(droppedTexts).toEqual([]);
    });

    it("clears the banner on a thread switch and keeps the refused dropped edit until a dismiss", async () => {
      using server = await createServer(worker);
      await using screen = await renderDrawer(server.env);
      await editRolePrompt(PROMPT_EDIT);
      writeReviewer(server);
      await save().click();
      await reloadLatest().click();
      await expect.element(page.getByText(LATEST)).toBeVisible();
      await expect.poll(droppedTexts).toEqual([PROMPT_EDIT]);

      await screen.rerender(drawerElement(server.env, undefined, 2, otherThread));
      await expect.element(page.getByText("rev 2")).toBeVisible();
      expect(droppedTexts()).toEqual([]);
      await screen.rerender(drawerElement(server.env, undefined, 4));
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.element(page.getByText(LATEST)).not.toBeInTheDocument();
      expect(droppedTexts()).toEqual([PROMPT_EDIT]);

      await page.getByRole("button", { name: "Dismiss removed text for Worker" }).click();
      await expect.poll(droppedTexts).toEqual([]);
      await screen.rerender(drawerElement(server.env, undefined, 2, otherThread));
      await expect.element(page.getByText("rev 2")).toBeVisible();
      await screen.rerender(drawerElement(server.env, undefined, 4));
      await expect.element(page.getByText("rev 4")).toBeVisible();
      expect(droppedTexts()).toEqual([]);
    });

    it.each([
      { reply: "a saved role", conflicts: false },
      { reply: "a conflict", conflicts: true },
    ])("shows no alert on another thread when $reply arrives late", async ({ conflicts }) => {
      const reply = Promise.withResolvers<void>();
      using server = await createServer(worker, reply.promise);
      await using screen = await renderDrawer(server.env);
      await editRolePrompt(PROMPT_EDIT);
      await pickReviewer();
      await expect.poll(() => server.updates.length).toBe(1);
      if (conflicts) {
        server.write({
          threadRole: "owner",
          promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
        });
      }

      await screen.rerender(drawerElement(server.env, undefined, 2, otherThread));
      await expect.element(page.getByText("rev 2")).toBeVisible();
      // The pending choice belongs to the first thread, so the inputs of this thread stay enabled.
      await expect.element(instructions()).toBeEnabled();
      const replyHandled = runBehind(server.env, "syncDefault");
      reply.resolve();
      await replyHandled;
      await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
      await expect.element(roleSection().getByText("Coder", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Role prompt", exact: true }).click();
      await expect.element(rolePrompt()).toHaveValue(GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker);
      expect(droppedTexts()).toEqual([]);
      await expect.element(page.getByText("Revision conflict")).not.toBeInTheDocument();
      await expect
        .element(page.getByText("Another change came first", { exact: true }))
        .not.toBeInTheDocument();
    });
  });

  describe("with a reply or a load that did not arrive", () => {
    const EDIT = "First thread edit.";
    const NEW_EDIT = "Edit after the reply.";
    const SECOND_DOC = "Second thread instructions.";
    const second = ThreadId.make("second-thread");
    const firstConstitution = makeConstitution({
      threadRole: "owner",
      promptSnapshot: "Old Owner prompt.",
      promptSourceHash: computePromptSourceHash("Old Owner prompt."),
      revision: NonNegativeInt.make(3),
    });
    const secondConstitution = makeConstitution({
      threadId: second,
      threadRole: "owner",
      promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
      threadDoc: SECOND_DOC,
      revision: NonNegativeInt.make(2),
    });

    const instructions = () => page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const loadAlert = () => page.getByText("Failed to load Constitution");

    /** Holds each reply for the first thread until `release`. The second thread replies at once. */
    async function createThreads(
      options: {
        readonly initial?: ThreadConstitution | null;
        readonly firstFails?: boolean;
        readonly secondLoad?: "succeeds" | "fails" | "is interrupted";
      } = {},
    ) {
      const { initial = firstConstitution, firstFails = false } = options;
      const reply = Promise.withResolvers<void>();
      const server = { secondLoad: options.secondLoad ?? "succeeds" };
      const writes: Array<ThreadConstitutionUpdateInput> = [];
      const failure = (threadId: ThreadId, operation: "get" | "update" | "syncDefault") =>
        Effect.fail(new ThreadConstitutionOperationError({ threadId, operation }));
      const firstReply = (
        operation: "get" | "update" | "syncDefault",
        changes: Partial<ThreadConstitution> = {},
      ) =>
        Effect.promise(() => reply.promise).pipe(
          Effect.andThen(
            firstFails
              ? failure(THREAD_ID, operation)
              : Effect.succeed({
                  constitution: {
                    ...firstConstitution,
                    ...changes,
                    revision: NonNegativeInt.make(4),
                  },
                }),
          ),
        );
      const env = await createConstitutionHarness({
        canEdit: true,
        initial,
        onGet: ({ threadId }) => {
          if (threadId === THREAD_ID) return firstReply("get");
          if (server.secondLoad === "is interrupted") return Effect.interrupt;
          return server.secondLoad === "fails"
            ? failure(second, "get")
            : Effect.succeed({ constitution: secondConstitution });
        },
        onUpdate: (input) =>
          Effect.suspend(() => {
            writes.push(input);
            const { threadDoc = firstConstitution.threadDoc } = input;
            return input.threadId === THREAD_ID
              ? firstReply("update", { threadDoc })
              : Effect.succeed({
                  constitution: {
                    ...secondConstitution,
                    threadDoc,
                    revision: NonNegativeInt.make(3),
                  },
                });
          }),
        onSyncDefault: () => firstReply("syncDefault"),
      });
      return {
        env,
        server,
        writes,
        writesToSecond: () => writes.filter((write) => write.threadId === second),
        async release(command: Parameters<typeof runBehind>[1]) {
          const handled = runBehind(env, command);
          reply.resolve();
          await handled;
          // The mode switch renders after the reply, so a check that follows sees its effect.
          await button("Preview").click();
          await expect.element(instructions()).not.toBeInTheDocument();
          await button("Edit").click();
          await expect.element(instructions()).toBeInTheDocument();
        },
        [Symbol.dispose]: () => env[Symbol.dispose](),
      };
    }

    async function pressSaveShortcut() {
      (button("Reload").element() as HTMLElement).focus();
      await userEvent.keyboard("{Control>}{Enter}{/Control}");
    }

    async function expectFieldsOff() {
      await expect.element(instructions()).toBeDisabled();
      await expect.element(instructions()).toHaveValue("");
      await expect.element(button("Change the role")).toBeDisabled();
      for (const name of ["Ask first", "Sync from default", "Revert", "Save"]) {
        await expect.element(button(name)).toBeDisabled();
      }
      await expect
        .element(page.getByRole("region", { name: "Main merges" }))
        .not.toBeInTheDocument();
      await expect.element(loadAlert()).toBeVisible();
      await expect.element(page.getByText("Read-only access")).not.toBeInTheDocument();
      await expect.element(button("Retry")).toBeEnabled();
      await expect.element(button("Reload")).toBeEnabled();
    }

    async function retryThenSave(threads: Awaited<ReturnType<typeof createThreads>>) {
      threads.server.secondLoad = "succeeds";
      await button("Retry").click();
      await expect.element(instructions()).toHaveValue(SECOND_DOC);
      await expect.element(loadAlert()).not.toBeInTheDocument();
      await saveSecond(threads);
    }

    async function saveSecond(threads: Awaited<ReturnType<typeof createThreads>>) {
      await instructions().fill(NEW_EDIT);
      await button("Save").click();
      await expect.element(page.getByText("rev 3")).toBeVisible();
      await expect.element(instructions()).toHaveValue(NEW_EDIT);
      expect(threads.writesToSecond()).toEqual([
        { threadId: second, threadDoc: NEW_EDIT, expectedRevision: 2 },
      ]);
    }

    const senders = [
      {
        sender: "Save",
        behind: "syncDefault" as const,
        send: async () => {
          await instructions().fill(EDIT);
          await button("Save").click();
          await expect.element(button("Saving…")).toBeVisible();
        },
      },
      {
        sender: "Reload",
        behind: "get" as const,
        send: async () => {
          await button("Reload").click();
          await expect.element(button("Reload")).toBeDisabled();
        },
      },
      {
        sender: "the merge setting",
        behind: "syncDefault" as const,
        send: async () => {
          await button("Standard").click();
          await expect.element(button("Standard")).toHaveAttribute("aria-pressed", "true");
        },
      },
      {
        sender: "Sync from default",
        behind: "update" as const,
        send: async () => {
          await button("Sync from default").click();
          await button("Sync").click();
          await expect.element(button("Syncing…")).toBeVisible();
        },
      },
    ];

    it.each(senders)(
      "keeps a late reply to $sender out of a thread that did not load",
      async ({ behind, send }) => {
        using threads = await createThreads({ secondLoad: "fails" });
        await using screen = await renderDrawer(threads.env);
        await send();
        await screen.rerender(drawerElement(threads.env, undefined, undefined, second));
        await expectFieldsOff();

        await threads.release(behind);
        await pressSaveShortcut();
        expect(threads.writesToSecond()).toEqual([]);
        await expectFieldsOff();
        await retryThenSave(threads);
      },
    );

    it.each([
      ...senders.map((sender) => ({ ...sender, initial: firstConstitution })),
      {
        sender: "the first load",
        behind: "get" as const,
        send: () => expect.element(page.getByText("Loading Constitution…")).toBeVisible(),
        initial: null,
      },
    ])(
      "keeps a late error from $sender out of a thread in the cache",
      async ({ behind, send, initial }) => {
        using threads = await createThreads({ initial, firstFails: true });
        threads.env.registry.set(
          threads.env.constitutionEnvironment.cachedAtom({
            environmentId: ENVIRONMENT_ID,
            threadId: second,
          }),
          secondConstitution,
        );
        await using screen = await renderDrawer(threads.env);
        const expectSecondUnchanged = async () => {
          await expect.element(page.getByText("rev 2")).toBeVisible();
          await expect.element(instructions()).toHaveValue(SECOND_DOC);
          await expect.element(instructions()).toBeEnabled();
          await expect.element(button("Reload")).toBeEnabled();
          await expect.element(button("Human only")).toHaveAttribute("aria-pressed", "true");
          await expect.element(button("Human only")).toBeEnabled();
          await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
          await expect.element(loadAlert()).not.toBeInTheDocument();
          await expect
            .element(page.getByText("Failed to save Constitution"))
            .not.toBeInTheDocument();
        };
        await send();
        await screen.rerender(drawerElement(threads.env, undefined, undefined, second));
        await expectSecondUnchanged();

        await threads.release(behind);
        await expectSecondUnchanged();
        await saveSecond(threads);
      },
    );

    it.each(["result", "error"] as const)(
      "keeps a late %s of a merge decision out of the next Owner thread",
      async (outcome) => {
        const firstRequest = makePendingApproval("first-request", `${REQUEST_URL_PREFIX}71`);
        const secondRequest = {
          ...makePendingApproval("second-request", `${REQUEST_URL_PREFIX}72`),
          cappingOwnerThreadIds: [second],
        };
        const reply = Promise.withResolvers<void>();
        const decisions: Array<string> = [];
        let approvals = [firstRequest];
        const decide = ({ approvalId }: { readonly approvalId: string }) =>
          Effect.gen(function* () {
            decisions.push(approvalId);
            if (approvalId === secondRequest.id) {
              return { approval: { ...secondRequest, status: "approved" as const } };
            }
            yield* Effect.promise(() => reply.promise);
            if (outcome === "error") {
              return yield* new HierarchyRequestError({ message: "First decision failed." });
            }
            return { approval: { ...firstRequest, status: "approved" as const } };
          });
        using env = await createConstitutionHarness({
          canEdit: true,
          initial: firstConstitution,
          governance: {
            [WS_METHODS.governanceApprovalsList]: () => Effect.sync(() => ({ approvals })),
            [WS_METHODS.governanceApprovalsDecide]: decide as never,
          },
        });
        env.registry.set(
          env.constitutionEnvironment.cachedAtom({
            environmentId: ENVIRONMENT_ID,
            threadId: second,
          }),
          secondConstitution,
        );
        await using screen = await renderDrawer(env);
        await openMergeRequests();
        await button("Approve").click();
        await expect.poll(() => decisions).toEqual([firstRequest.id]);

        // The second request arrives after the first thread read its list.
        approvals = [firstRequest, secondRequest];
        await screen.rerender(drawerElement(env, undefined, undefined, second));
        await expect.element(page.getByText("1 pending")).toBeVisible();
        const handled = runAtomCommand(
          env.registry,
          env.governanceEnvironment.decideApproval,
          {
            environmentId: ENVIRONMENT_ID,
            input: { approvalId: firstRequest.id, decision: "approved" },
          },
          { reportFailure: false },
        );
        reply.resolve();
        await handled;
        await button("Preview").click();
        await expect.element(instructions()).not.toBeInTheDocument();

        await expect.element(page.getByText("First decision failed.")).not.toBeInTheDocument();
        await expect.element(page.getByText("1 pending")).toBeVisible();
        await openMergeRequests();
        await expect.element(page.getByRole("group", { name: /#72/ })).toBeVisible();
        await expect.element(page.getByRole("group", { name: /#71/ })).not.toBeInTheDocument();
        await button("Approve").click();
        await expect.element(page.getByText("1 approved")).toBeVisible();
        expect(decisions.at(-1)).toBe(secondRequest.id);
      },
    );

    it("keeps an edit made after a return to the thread when its earlier Save replies", async () => {
      using threads = await createThreads();
      await using screen = await renderDrawer(threads.env);
      await instructions().fill(EDIT);
      await button("Save").click();
      await expect.poll(() => threads.writes.length).toBe(1);
      await screen.rerender(drawerElement(threads.env, undefined, undefined, second));
      await expect.element(instructions()).toHaveValue(SECOND_DOC);
      await screen.rerender(drawerElement(threads.env));
      await expect.element(instructions()).toHaveValue(firstConstitution.threadDoc);
      await instructions().fill(NEW_EDIT);

      await threads.release("get");
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.element(instructions()).toHaveValue(NEW_EDIT);
      await button("Save").click();
      await expect
        .poll(() => threads.writes)
        .toEqual([
          { threadId: THREAD_ID, threadDoc: EDIT, expectedRevision: 3 },
          { threadId: THREAD_ID, threadDoc: NEW_EDIT, expectedRevision: 4 },
        ]);
    });

    it.each(["fails", "is interrupted"] as const)(
      "keeps the fields off when the load %s, until Retry succeeds",
      async (secondLoad) => {
        using threads = await createThreads({ secondLoad });
        await using _screen = await render(
          drawerElement(threads.env, undefined, undefined, second),
        );
        await expectFieldsOff();
        await pressSaveShortcut();
        expect(threads.writes).toEqual([]);
        await retryThenSave(threads);
      },
    );
  });

  it("keeps unsaved Instructions when an Owner grant change saves", async () => {
    const updates: Array<ThreadConstitutionUpdateInput> = [];
    const owner = makeConstitution({
      threadRole: "owner",
      promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
      revision: NonNegativeInt.make(5),
    });
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: owner,
      onUpdate: (input) =>
        Effect.sync(() => {
          updates.push(input);
          return {
            constitution: {
              ...owner,
              threadDoc: input.threadDoc ?? owner.threadDoc,
              mainMergeGrant: input.mainMergeGrant
                ? buildMainMergeGrant(input.mainMergeGrant.preset ?? "human_only", {
                    updatedAt: "2026-12-19T00:30:00.000Z",
                    updatedBy: "user",
                  })
                : owner.mainMergeGrant,
              revision: NonNegativeInt.make((input.expectedRevision ?? 0) + 1),
              updatedAt: IsoDateTime.make("2026-12-19T00:30:00.000Z"),
            },
          };
        }),
    });
    await using _screen = await renderDrawer(env);

    const instructions = page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
    await instructions.fill("Unsaved Owner edit.");
    await page
      .getByRole("region", { name: "Main merges" })
      .getByRole("button", { name: "Standard" })
      .click();
    await expect.poll(() => updates.length).toBe(1);
    await expect.element(page.getByText("rev 6")).toBeVisible();
    await expect.element(instructions).toHaveValue("Unsaved Owner edit.");
    await expect.element(page.getByText("Unsaved changes")).toBeVisible();

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => updates.length).toBe(2);
    expect(updates[0]).toEqual({
      threadId: THREAD_ID,
      mainMergeGrant: { preset: "standard" },
      expectedRevision: 5,
    });
    expect(updates[1]).toEqual({
      threadId: THREAD_ID,
      threadDoc: "Unsaved Owner edit.",
      expectedRevision: 6,
    });
  });

  it("blocks Sync from default while the Role prompt has an unsaved edit", async () => {
    const oldPrompt = "Old worker prompt.";
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({
        promptSnapshot: oldPrompt,
        promptSourceHash: computePromptSourceHash(oldPrompt),
      }),
    });
    await using _screen = await renderDrawer(env);

    const sync = page.getByRole("button", { name: "Sync from default" });
    await expect.element(sync).toBeEnabled();
    await page.getByRole("button", { name: "Role prompt", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Role prompt", exact: true })
      .fill("Edited Role prompt.");
    await expect.element(sync).toBeDisabled();
  });

  it("blocks Sync from default and Save while a role choice runs", async () => {
    const oldPrompt = "Old worker prompt.";
    const reply = Promise.withResolvers<void>();
    const initial = makeConstitution({
      promptSnapshot: oldPrompt,
      promptSourceHash: computePromptSourceHash(oldPrompt),
    });
    using env = await createConstitutionHarness({
      canEdit: true,
      initial,
      onGet: () => Effect.succeed({ constitution: initial }),
      onUpdate: () =>
        Effect.promise(() => reply.promise).pipe(
          Effect.as({
            constitution: makeConstitution({
              threadRole: "reviewer",
              revision: NonNegativeInt.make(2),
            }),
          }),
        ),
    });
    await using _screen = await renderDrawer(env);

    const sync = page.getByRole("button", { name: "Sync from default" });
    await expect.element(sync).toBeEnabled();
    await page.getByRole("textbox", { name: "Instructions (THREAD.md)" }).fill("Unsaved.");
    await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await pickRole(/^Review/, "Use the new prompt");
    await expect.element(sync).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await expect
      .element(page.getByRole("textbox", { name: "Instructions (THREAD.md)" }))
      .toHaveValue("Unsaved.");
    reply.resolve();
    await expect.element(page.getByText("rev 2")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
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

    const panel = page.getByRole("region", { name: "Main merges" });
    await expect.element(panel.getByText("No GitHub branch protection")).toBeVisible();
    await expect
      .element(panel.getByText("Branch main has no GitHub branch protection."))
      .toBeVisible();
    await expect
      .element(panel.getByText(/do not prove the business logic/))
      .not.toBeInTheDocument();

    await panel.getByRole("button", { name: "Standard" }).click();
    await expect.element(panel.getByText(/do not prove the business logic/)).toBeVisible();
    await expect.element(panel.getByText(/At most 400 changed lines and 3/)).toBeVisible();
    expect(updates).toEqual([
      { threadId: THREAD_ID, mainMergeGrant: { preset: "standard" }, expectedRevision: 5 },
    ]);

    await panel.getByRole("button", { name: "Autonomous" }).click();
    const checks = panel.getByRole("switch", { name: "CI checks passing" });
    await expect.element(checks).toBeChecked();
    await expect
      .element(panel.getByLabelText("Line limit"))
      .toHaveAttribute("placeholder", "Unlimited");
    await checks.click();
    await expect.poll(() => updates.at(-1)?.mainMergeGrant?.requireChecksPassing).toBe(false);
    // The request list starts collapsed, but its count stays in view.
    await expect.element(panel.getByText("1 pending", { exact: true })).toBeVisible();
    await expect.element(panel.getByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    await openMergeRequests();
    await panel.getByRole("button", { name: "Approve" }).click();
    // The counts follow the request states.
    await expect.element(panel.getByText("1 approved", { exact: true })).toBeVisible();
    await expect.element(panel.getByText("1 pending", { exact: true })).not.toBeInTheDocument();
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

  const actions = ["approve", "view_rules"] as const;
  describe("with merge replies out of order", () => {
    const first = makePendingApproval("first-request", `${REQUEST_URL_PREFIX}81`);
    const second = makePendingApproval("second-request", `${REQUEST_URL_PREFIX}82`);
    const third = makePendingApproval("third-request", `${REQUEST_URL_PREFIX}83`);
    const row = (number: number) =>
      page.getByRole("group", { name: new RegExp(`^#${String(number)} `) });
    const press = (number: number, name: string) =>
      row(number).getByRole("button", { name, exact: true }).click();
    const count = (text: string) => page.getByText(text, { exact: true });

    type Operation = "list" | "decide" | "merge";

    /** Each reply holds what the server had at the request. `hold` keeps back the next replies. */
    async function createServer(requests: ReadonlyArray<GovernanceMergeApproval>) {
      const server = { requests, keepsStatuses: false };
      const received: Array<Operation> = [];
      const held: Partial<Record<Operation, Promise<void>>> = {};
      const lost: Partial<Record<Operation, Effect.Effect<never, RpcClientError.RpcClientError>>> =
        {};
      const setStatus = (id: string, status: GovernanceMergeApproval["status"]) => {
        if (server.keepsStatuses) return;
        server.requests = server.requests.map((entry) =>
          entry.id === id ? { ...entry, status } : entry,
        );
      };
      const reply = <A,>(operation: Operation, answer: () => A) =>
        Effect.suspend(() => {
          const value = answer();
          const gate = held[operation];
          const loss = lost[operation];
          received.push(operation);
          return (gate ? Effect.promise(() => gate) : Effect.void).pipe(
            Effect.andThen(loss ?? Effect.succeed(value)),
          );
        });
      const env = await createConstitutionHarness({
        canEdit: true,
        initial: makeConstitution({
          threadRole: "owner",
          promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
        }),
        governance: {
          [WS_METHODS.governanceApprovalsList]: () =>
            reply("list", () => ({ approvals: server.requests })),
          [WS_METHODS.governanceApprovalsDecide]: ({
            approvalId,
          }: {
            readonly approvalId: string;
          }) =>
            reply("decide", () => {
              setStatus(approvalId, "approved");
              return { approval: server.requests.find((entry) => entry.id === approvalId)! };
            }),
          [WS_METHODS.governanceMergeExecute]: ({ approvalId }: { readonly approvalId: string }) =>
            reply("merge", () => {
              setStatus(approvalId, "expired");
              return { merged: true, mergeCommitSha: "fedcba" };
            }),
        } as never,
      });
      return {
        env,
        server,
        lost,
        /** Resolves when the server has the held requests, so a test knows what a reply holds. */
        async hold(operation: Operation, send: () => Promise<void>, requestCount = 1) {
          const before = received.length;
          const gate = Promise.withResolvers<void>();
          held[operation] = gate.promise;
          await send();
          await expect
            .poll(() => received.slice(before))
            .toEqual(Array.from({ length: requestCount }, () => operation));
          delete held[operation];
          return gate.resolve;
        },
        [Symbol.dispose]: () => env[Symbol.dispose](),
      };
    }

    const refresh = () => page.getByRole("button", { name: "Refresh", exact: true }).click();

    // The third request is only in the held list, so its row shows that the panel used that list.
    it.each(["Refresh", "a new load"] as const)(
      "keeps an approval and a merge when an older list arrives from %s",
      async (source) => {
        using merges = await createServer([first, second]);
        await using screen = await renderDrawer(merges.env);
        await openMergeRequests();
        await press(82, "Approve");
        await expect.element(count("1 approved")).toBeVisible();

        merges.server.requests = [...merges.server.requests, third];
        const release = await merges.hold("list", () => {
          if (source === "Refresh") return refresh();
          // Another command object starts the load again, as a permission that returns does.
          const governanceEnvironment = {
            ...merges.env.governanceEnvironment,
            listApprovals: { ...merges.env.governanceEnvironment.listApprovals },
          };
          return screen.rerender(drawerElement({ ...merges.env, governanceEnvironment }));
        });
        await press(81, "Approve");
        await expect.element(count("2 approved")).toBeVisible();
        await press(82, "Merge");
        await expect.element(row(82)).not.toBeInTheDocument();

        release();
        await expect.element(row(83)).toBeVisible();
        await expect.element(count("1 approved")).toBeVisible();
        await expect.element(count("1 pending")).toBeVisible();
        await expect.element(row(82)).not.toBeInTheDocument();
      },
    );

    it("keeps a list that arrives during a decision and during a merge", async () => {
      using merges = await createServer([first]);
      await using _screen = await renderDrawer(merges.env);
      await openMergeRequests();
      const releaseDecision = await merges.hold("decide", () => press(81, "Approve"));
      merges.server.requests = [first, second];
      await refresh();
      await expect.element(row(82)).toBeVisible();
      releaseDecision();
      await expect.element(count("1 approved")).toBeVisible();
      await expect.element(row(82)).toBeVisible();

      const releaseMerge = await merges.hold("merge", () => press(81, "Merge"));
      merges.server.requests = [{ ...first, status: "approved" }, second, third];
      await refresh();
      await expect.element(row(83)).toBeVisible();
      releaseMerge();
      await expect.element(row(81)).not.toBeInTheDocument();
      await expect.element(row(83)).toBeVisible();

      // The list is newer than the held decision, because it already holds the merge.
      const releaseOldDecision = await merges.hold("decide", () => press(82, "Approve"));
      merges.server.requests = [{ ...second, status: "expired" }, third];
      await refresh();
      await expect.element(row(82)).not.toBeInTheDocument();
      releaseOldDecision();
      await press(83, "Approve");
      await expect.element(count("1 approved")).toBeVisible();
      await expect.element(row(82)).not.toBeInTheDocument();
    });

    it("shows two decisions that were sent at the same time", async () => {
      using merges = await createServer([first, second]);
      await using _screen = await renderDrawer(merges.env);
      await openMergeRequests();
      const release = await merges.hold(
        "decide",
        async () => {
          await press(81, "Approve");
          await press(82, "Approve");
        },
        2,
      );
      release();
      await expect.element(count("2 approved")).toBeVisible();
    });

    const losses = [
      { loss: "an interrupt", effect: Effect.interrupt },
      {
        loss: "a dropped socket",
        effect: Effect.fail(
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({ message: "Socket closed.", cause: null }),
          }),
        ),
      },
    ];
    const unconfirmed = () =>
      page.getByText(
        "The server did not confirm the request. Refresh the list before you try again.",
        { exact: true },
      );

    it.each(losses)("reads the list again when $loss loses a reply", async ({ effect }) => {
      using merges = await createServer([first]);
      await using _screen = await renderDrawer(merges.env);
      await openMergeRequests();
      const failure = page.getByText("Could not load approvals.");
      merges.lost.decide = effect;
      merges.lost.list = Effect.interrupt;
      await press(81, "Approve");
      await expect.element(failure).toBeVisible();
      await expect.element(count("1 pending")).toBeVisible();

      merges.server.requests = [first];
      delete merges.lost.list;
      await press(81, "Approve");
      await expect.element(count("1 approved")).toBeVisible();
      await expect.element(failure).not.toBeInTheDocument();

      merges.lost.merge = effect;
      await press(81, "Merge");
      await expect.element(row(81)).not.toBeInTheDocument();
      await expect.element(page.getByText("Socket closed.")).not.toBeInTheDocument();
    });

    it.each(
      losses.flatMap((loss) => [
        { ...loss, action: "Approve", status: "pending" as const },
        { ...loss, action: "Merge", status: "approved" as const },
      ]),
    )(
      "asks for a Refresh when $loss loses $action and the list is unchanged",
      async ({ action, status, effect }) => {
        using merges = await createServer([{ ...first, status }]);
        await using _screen = await renderDrawer(merges.env);
        await openMergeRequests();
        merges.server.keepsStatuses = true;
        merges.lost.decide = effect;
        merges.lost.merge = effect;
        await press(81, action);
        await expect.element(unconfirmed()).toBeVisible();
        await expect
          .element(row(81).getByRole("button", { name: action, exact: true }))
          .toBeEnabled();
        await refresh();
        await expect.element(unconfirmed()).not.toBeInTheDocument();
      },
    );

    it.each(losses)(
      "shows no text when $loss loses a reply and the list changed",
      async ({ effect }) => {
        using merges = await createServer([first, second, third]);
        await using _screen = await renderDrawer(merges.env);
        await openMergeRequests();
        merges.lost.decide = effect;
        merges.lost.merge = effect;
        await press(81, "Approve");
        // The panel turns the button on after it decided about the text.
        await expect
          .element(row(81).getByRole("button", { name: "Merge", exact: true }))
          .toBeEnabled();
        await expect.element(unconfirmed()).not.toBeInTheDocument();
        await press(81, "Merge");
        await expect.element(row(81)).not.toBeInTheDocument();
        // A confirmed decision keeps an earlier text, so a text for the merge would still show.
        delete merges.lost.decide;
        await press(83, "Approve");
        await expect.element(count("1 approved")).toBeVisible();
        await expect.element(unconfirmed()).not.toBeInTheDocument();

        // The list no longer has the request.
        merges.lost.decide = effect;
        merges.server.requests = merges.server.requests.filter((entry) => entry.id === third.id);
        await press(82, "Approve");
        await expect.element(row(82)).not.toBeInTheDocument();
        delete merges.lost.merge;
        await press(83, "Merge");
        await expect.element(row(83)).not.toBeInTheDocument();
        await expect.element(unconfirmed()).not.toBeInTheDocument();
      },
    );
  });

  it.each(actions)("handles a pending Owner merge: %s", async (action) => {
    let guardNow = 1_000;
    const restoreGuardClock = setMergeGuardClockForTesting(() => guardNow);
    using _restoreGuard = { [Symbol.dispose]: restoreGuardClock };
    const request: GovernanceMergeApproval = {
      id: "main-request",
      threadId: THREAD_ID,
      prUrl: "https://github.com/acme/web/pull/65",
      headSha: "abcdef",
      baseRef: "main",
      cappingOwnerThreadIds: [],
      ownerDecisions: {},
      status: "pending",
      decidedByActor: null,
      decisionNote: null,
      createdAt: IsoDateTime.make("2026-12-19T00:00:00.000Z"),
      decidedAt: null,
      mainRequest: {
        prNumber: 65,
        prTitle: "Fix search",
        changedLines: 5936,
        checksPassed: 3,
        checksTotal: 3,
        reasons: ["Line limit exceeded."],
      },
    };
    const calls: unknown[] = [];
    const owner = makeConstitution({ threadRole: "owner" });
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: owner,
      onGet: () => Effect.succeed({ constitution: owner }),
      onUpdate: (input) =>
        Effect.sync(() => {
          calls.push(input);
          return { constitution: owner };
        }),
      governance: {
        [WS_METHODS.governanceApprovalsList]: () =>
          Effect.succeed({ approvals: calls.length ? [] : [request] }),
        [WS_METHODS.governanceApprovalsDecide]: (input: never) =>
          Effect.sync(() => {
            calls.push(input);
            return { approval: { ...request, status: "approved" } };
          }),
        [WS_METHODS.governanceMergeExecute]: (input: never) =>
          Effect.sync(() => {
            calls.push(input);
            return { merged: true, mergeCommitSha: "1234" };
          }),
        [WS_METHODS.governanceEventsSubscribe]: (() => Stream.never) as never,
      },
    });
    await using screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <CoordinatorQueuesRuntimeContext value={CONNECTED_QUEUES}>
          <GovernancePendingMergeCard
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            governance={env.governanceEnvironment}
            constitution={env.constitutionEnvironment}
            queues={env.queuesEnvironment}
          />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByText("Line limit exceeded.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Switch to Autonomous" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "View merge rules" })).toBeVisible();
    guardNow += 600;
    if (action === "view_rules") {
      using navigateSpy = vi
        .spyOn(screen.router!, "navigate")
        .mockResolvedValue(undefined as never);
      await screen.getByRole("button", { name: "View merge rules" }).click();
      expect(calls).toEqual([]);
      expect(env.registry.get(pendingThreadConstitutionOpenAtom)).toMatchObject({
        ref: scopeThreadRef(ENVIRONMENT_ID, THREAD_ID),
        focusSection: "main-merges",
      });
      expect(navigateSpy).toHaveBeenCalledExactlyOnceWith({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId: THREAD_ID },
      });
      return;
    }
    await screen.getByRole("button", { name: "Approve and merge #65 into main, web" }).click();
    await expect.element(screen.getByText("Line limit exceeded.")).not.toBeInTheDocument();
    const merge = { threadId: THREAD_ID, prUrl: request.prUrl, headSha: request.headSha };
    expect(calls).toEqual([
      { approvalId: request.id, decision: "approved" },
      { ...merge, approvalId: request.id },
    ]);
  });

  it("places Decision authority and Settle policy below Instructions, saves Settle policy immediately, and marks immediate controls", async () => {
    const settleCalls: Array<{ readonly threadId: ThreadId; readonly settlePolicy: string }> = [];
    const owner = makeConstitution({
      threadRole: "owner",
      promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
    });
    const serverConfig = {
      settings: { governanceMainAutoMergePaused: false, threadCustomRoles: [] },
      environment: {
        databaseMigration: 175,
        capabilities: { threadSettlePolicy: true },
      },
    } as unknown as ServerConfig;
    const settlePolicyCommand = {
      label: "set-settle-policy",
      permissionAtom: () => Atom.make(true),
      run: (
        _registry: unknown,
        request: { readonly input: { readonly threadId: ThreadId; readonly settlePolicy: string } },
      ) => {
        settleCalls.push(request.input);
        return Effect.succeed({ ok: true });
      },
    };
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: owner,
      serverConfig,
      shell: {
        id: THREAD_ID,
        environmentId: ENVIRONMENT_ID,
        hierarchyRole: "owner",
        settlePolicy: null,
        autoSettleDisabledAt: null,
        constitutionSummary: {
          threadRole: "owner",
          revision: 1,
          promptRevision: 1,
          hasThreadDoc: true,
        },
      } as unknown as EnvironmentThreadShell,
    });
    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ToastProvider timeout={0}>
          <ThreadConstitutionDrawer
            open
            onOpenChange={() => {}}
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            constitutionEnvironment={env.constitutionEnvironment}
            governanceEnvironment={env.governanceEnvironment}
            serverEnvironment={env.serverEnvironment}
            settlePolicyCommand={settlePolicyCommand as never}
            roleSettings={{}}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    const instructionsEl = page
      .getByRole("textbox", { name: "Instructions (THREAD.md)" })
      .element();
    const decisionEl = page.getByRole("group", { name: "Decision authority" }).element();
    const settleEl = page.getByRole("group", { name: "Settle policy" }).element();
    expect(
      instructionsEl.compareDocumentPosition(decisionEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      decisionEl.compareDocumentPosition(settleEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Role, Settle policy, and Main merges preset each label immediate saves.
    expect(
      [...document.querySelectorAll("*")].filter(
        (node) => node.childElementCount === 0 && node.textContent === "Saves immediately",
      ).length,
    ).toBe(3);

    await page
      .getByRole("group", { name: "Settle policy" })
      .getByRole("button", { name: "Explicit only" })
      .click();
    await expect
      .poll(() => settleCalls)
      .toEqual([{ threadId: THREAD_ID, settlePolicy: "explicit" }]);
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

  it("keeps Applies now on the saved rule during unsaved edits, shows Paused and loading states, and links to Merge rules", async () => {
    const owner = makeConstitution({ threadRole: "owner" });
    let releaseSave!: () => void;
    const pendingSave = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const onOpenChange = vi.fn<(open: boolean) => void>();

    using env = await createConstitutionHarness({
      onGet: () => Effect.succeed({ constitution: owner }),
      onUpdate: (input) =>
        Effect.promise(async () => {
          await pendingSave;
          return {
            constitution: {
              ...owner,
              mainMergeGrant: buildMainMergeGrant(input.mainMergeGrant?.preset ?? "human_only", {
                updatedAt: "2026-12-19T00:30:00.000Z",
                updatedBy: "user",
              }),
              revision: NonNegativeInt.make(owner.revision + 1),
            },
          };
        }),
    });

    await using screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ToastProvider timeout={0}>
          <ThreadConstitutionDrawer
            open
            onOpenChange={onOpenChange}
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            constitutionEnvironment={env.constitutionEnvironment}
            governanceEnvironment={env.governanceEnvironment}
            roleSettings={{}}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    const panel = page.getByRole("region", { name: "Main merges" });
    const appliesNow = () => panel.getByRole("group", { name: /^Applies now\./ });
    await expect
      .element(appliesNow())
      .toHaveAttribute(
        "aria-label",
        "Applies now. Human only. You approve each merge into main. Default.",
      );

    await panel.getByRole("button", { name: "Standard" }).click();
    // While the preset save is still unsaved, Applies now stays on the saved rule.
    await expect.element(panel.getByText(/At most 400 changed lines and 3/)).toBeVisible();
    await expect
      .element(appliesNow())
      .toHaveAttribute(
        "aria-label",
        "Applies now. Human only. You approve each merge into main. Default.",
      );

    releaseSave();
    await expect
      .element(appliesNow())
      .toHaveAttribute(
        "aria-label",
        "Applies now. Standard. At most 400 changed lines and 3 automatic merges a day. CI, coverage, and independent review must pass. Set in: this thread.",
      );

    await screen.rerender(
      <RegistryContext.Provider value={env.registry}>
        <ToastProvider timeout={0}>
          <ThreadConstitutionDrawer
            open
            onOpenChange={onOpenChange}
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            constitutionEnvironment={env.constitutionEnvironment}
            governanceEnvironment={env.governanceEnvironment}
            roleSettings={{}}
            machinePaused
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );
    await expect
      .element(appliesNow())
      .toHaveAttribute(
        "aria-label",
        "Applies now. Paused. Main merges are paused on this machine. Saved rule: Standard.",
      );
    await expect.element(panel.getByText("Paused on this machine")).not.toBeInTheDocument();

    await screen.rerender(
      <RegistryContext.Provider value={env.registry}>
        <ToastProvider timeout={0}>
          <ThreadConstitutionDrawer
            open
            onOpenChange={onOpenChange}
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            constitutionEnvironment={env.constitutionEnvironment}
            governanceEnvironment={env.governanceEnvironment}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );
    await expect.element(panel.getByText("Loading merge rule…")).toBeVisible();

    const navigateSpy = vi.spyOn(screen.router!, "navigate");
    await panel.getByRole("button", { name: "Open computer settings", exact: true }).click();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(navigateSpy).toHaveBeenCalledWith({
      to: "/settings/threads",
      hash: "governance",
      search: { machine: ENVIRONMENT_ID },
    });
  });

  it("holds Applies now in loading instead of showing a stale cache when shellRevision is higher", async () => {
    const staleOwner = makeConstitution({
      threadRole: "owner",
      mainMergeGrant: null,
      revision: NonNegativeInt.make(1),
    });
    using env = await createConstitutionHarness({
      onGet: () => Effect.never,
    });
    env.registry.set(
      env.constitutionEnvironment.cachedAtom(scopeThreadRef(ENVIRONMENT_ID, THREAD_ID)),
      staleOwner,
    );

    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ToastProvider timeout={0}>
          <ThreadConstitutionDrawer
            open
            onOpenChange={() => {}}
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            shellRevision={2}
            constitutionEnvironment={env.constitutionEnvironment}
            governanceEnvironment={env.governanceEnvironment}
            roleSettings={{}}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    const panel = page.getByRole("region", { name: "Main merges" });
    await expect.element(panel.getByText("Loading merge rule…")).toBeVisible();
    await expect.element(panel.getByRole("group", { name: /Human only/ })).not.toBeInTheDocument();
  });

  it("shows Rule not reported instead of Human only when cache is stale on an older server", async () => {
    const staleOwner = makeConstitution({
      threadRole: "owner",
      mainMergeGrant: null,
      revision: NonNegativeInt.make(1),
    });
    const staleShell = {
      constitutionSummary: {
        threadRole: "owner",
        revision: NonNegativeInt.make(2),
        promptRevision: NonNegativeInt.make(1),
        hasThreadDoc: false,
      },
    } as unknown as EnvironmentThreadShell;
    using env = await createConstitutionHarness({
      shell: staleShell,
      serverConfig: { environment: { capabilities: {} } } as unknown as ServerConfig,
      onGet: () => Effect.never,
    });
    env.registry.set(
      env.constitutionEnvironment.cachedAtom(scopeThreadRef(ENVIRONMENT_ID, THREAD_ID)),
      staleOwner,
    );

    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ToastProvider timeout={0}>
          <ThreadConstitutionDrawer
            open
            onOpenChange={() => {}}
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            shellRevision={2}
            constitutionEnvironment={env.constitutionEnvironment}
            governanceEnvironment={env.governanceEnvironment}
            serverEnvironment={env.serverEnvironment}
            roleSettings={{}}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    const panel = page.getByRole("region", { name: "Main merges" });
    const appliesNow = panel.getByRole("group", { name: /^Applies now\./ });
    await expect
      .element(appliesNow)
      .toHaveAttribute(
        "aria-label",
        "Applies now. Rule not reported. This server does not report the merge rule here. Open this thread to check it. Older server.",
      );
    await expect.element(panel.getByRole("group", { name: /Human only/ })).not.toBeInTheDocument();
  });

  it("holds Applies now in loading when cache is stale on a summary before server config loads", async () => {
    const staleOwner = makeConstitution({
      threadRole: "owner",
      mainMergeGrant: null,
      revision: NonNegativeInt.make(1),
    });
    const staleShell = {
      constitutionSummary: {
        threadRole: "owner",
        revision: NonNegativeInt.make(2),
        promptRevision: NonNegativeInt.make(1),
        hasThreadDoc: false,
      },
    } as unknown as EnvironmentThreadShell;
    using env = await createConstitutionHarness({
      shell: staleShell,
      serverConfig: null,
      onGet: () => Effect.never,
    });
    env.registry.set(
      env.constitutionEnvironment.cachedAtom(scopeThreadRef(ENVIRONMENT_ID, THREAD_ID)),
      staleOwner,
    );

    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ToastProvider timeout={0}>
          <ThreadConstitutionDrawer
            open
            onOpenChange={() => {}}
            environmentId={ENVIRONMENT_ID}
            threadId={THREAD_ID}
            shellRevision={2}
            constitutionEnvironment={env.constitutionEnvironment}
            governanceEnvironment={env.governanceEnvironment}
            serverEnvironment={env.serverEnvironment}
            roleSettings={{}}
          />
        </ToastProvider>
      </RegistryContext.Provider>,
    );

    const panel = page.getByRole("region", { name: "Main merges" });
    await expect.element(panel.getByText("Loading merge rule…")).toBeVisible();
    await expect.element(panel.getByRole("group", { name: /Human only/ })).not.toBeInTheDocument();
  });

  it("keeps the Constitution open under StrictMode from a pending open request and stays closed after closing and switching threads", async () => {
    const owner = makeConstitution({ threadRole: "owner" });
    const otherThreadId = ThreadId.make("thread-other");
    using env = await createConstitutionHarness({
      onGet: () => Effect.succeed({ constitution: owner }),
    });

    function StrictModeHost(props: { readonly threadId: ThreadId }) {
      const { open, focusSection, setDrawerOpen } = usePendingThreadConstitutionOpen(
        scopeThreadRef(ENVIRONMENT_ID, props.threadId),
        true,
      );
      return (
        <ThreadConstitutionDrawer
          open={open}
          onOpenChange={setDrawerOpen}
          environmentId={ENVIRONMENT_ID}
          threadId={props.threadId}
          focusSection={focusSection}
          constitutionEnvironment={env.constitutionEnvironment}
          governanceEnvironment={env.governanceEnvironment}
          roleSettings={{}}
        />
      );
    }

    env.registry.set(
      pendingThreadConstitutionOpenAtom,
      createPendingThreadConstitutionOpen(scopeThreadRef(ENVIRONMENT_ID, THREAD_ID), "main-merges"),
    );

    const renderHost = (threadId: ThreadId) => (
      <StrictMode>
        <RegistryContext.Provider value={env.registry}>
          <ToastProvider timeout={0}>
            <StrictModeHost threadId={threadId} />
          </ToastProvider>
        </RegistryContext.Provider>
      </StrictMode>
    );

    await using screen = await render(renderHost(THREAD_ID));
    const drawer = page.getByRole("dialog", { name: "Constitution", exact: true });
    await expect.element(drawer).toBeVisible();
    await expect.poll(() => env.registry.get(pendingThreadConstitutionOpenAtom)).toBeNull();

    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect.element(drawer).not.toBeInTheDocument();

    // Switch to another thread and back; the drawer must stay closed.
    await screen.rerender(renderHost(otherThreadId));
    await screen.rerender(renderHost(THREAD_ID));
    await expect.element(drawer).not.toBeInTheDocument();
  });
});
