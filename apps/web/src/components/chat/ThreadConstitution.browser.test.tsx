import "~/index.css";

import type { HierarchyBroadcastPreviewInput, HierarchyBroadcastSendInput } from "@deva/contracts";
import { HierarchyPolicyEditor, InheritedPolicyBanner } from "../HierarchyPolicyEditor";
import { HierarchyBroadcastDialog } from "../HierarchyBroadcastDialog";
import { hierarchyEnvironment } from "../../state/hierarchy";

import {
  HierarchyRequestError,
  HierarchyPolicyRevisionConflict,
  type HierarchyPolicySetInput,
  buildMainMergeGrant,
  computePromptSourceHash,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  GOVERNANCE_ROLE_IDS,
  IsoDateTime,
  NonNegativeInt,
  ThreadConstitutionRevisionConflictError,
  ThreadId,
  WS_METHODS,
  type GovernanceMergeApproval,
  type ThreadConstitutionUpdateInput,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  createConstitutionHarness,
  ENVIRONMENT_ID,
  THREAD_ID,
  makeConstitution,
} from "./threadConstitution.test-support";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { GovernancePendingMergeCard } from "./GovernancePendingMergeCard";
import { GovernanceMainMergeToasts } from "./GovernanceMainMergeToasts";
import { ThreadConstitutionBadge } from "./ThreadConstitutionBadge";
import { ThreadConstitutionDrawer } from "./ThreadConstitutionDrawer";
import { ThreadRolePicker, type ThreadRoleSelection } from "./ThreadRolePicker";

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

  it("lists the 5 governance roles plus custom roles and emits the selection", async () => {
    const onPick = vi.fn();
    await using screen = await render(<StatefulRolePicker onPick={onPick} />);

    const trigger = screen.getByRole("combobox", { name: "Role", exact: true });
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
        onClick={onClick}
      />,
    );

    const activeTrigger = screen.getByRole("button", {
      name: "Constitution: Security Auditor",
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
    const customTrigger = screen.getByRole("button", {
      name: "Constitution: Release Orch",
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

    // A role switch warns beside Role, even with the role copy collapsed.
    const rolePicker = page.getByRole("combobox", { name: "Role", exact: true });
    await rolePicker.click();
    await page.getByRole("option", { name: /Reviewer/ }).click();
    await expect
      .element(
        page.getByText(
          "Saving the new role replaces the Role prompt with the role's default prompt.",
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByText(GOVERNANCE_ROLE_DEFAULT_PROMPTS.reviewer))
      .not.toBeInTheDocument();

    // The open panel previews the new role's default prompt and drops the old snapshot.
    await promptToggle.click();
    await expect
      .element(page.getByRole("textbox", { name: "Role prompt", exact: true }))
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
    await panel.getByRole("button", { name: "Merge requests", exact: true }).click();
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

  const actions = ["approve", "switch", "already autonomous", "lost ownership"];
  it.each(actions)("handles a pending Owner merge: %s", async (action) => {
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
    const autonomous = {
      ...owner,
      mainMergeGrant: buildMainMergeGrant("autonomous", {
        updatedAt: owner.updatedAt,
        updatedBy: "user",
      }),
    };
    let current = owner;
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: owner,
      onGet: () => Effect.sync(() => ({ constitution: current })),
      onUpdate: (input) =>
        Effect.sync(() => {
          calls.push(input);
          return { constitution: autonomous };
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
        <GovernancePendingMergeCard
          environmentId={ENVIRONMENT_ID}
          threadId={THREAD_ID}
          governance={env.governanceEnvironment}
          constitution={env.constitutionEnvironment}
        />
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByText("Line limit exceeded.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Switch to Autonomous" }))
      .toBeVisible();
    if (action === "already autonomous") {
      current = autonomous;
    } else if (action === "lost ownership") {
      current = makeConstitution({ threadRole: "worker" });
    }
    await screen
      .getByRole("button", {
        name: action === "approve" ? "Approve once" : "Switch to Autonomous",
      })
      .click();
    if (action === "lost ownership") {
      await expect
        .element(screen.getByRole("alert"))
        .toHaveTextContent(
          "This thread is no longer an Owner. Only an Owner can switch to Autonomous.",
        );
      expect(calls).toEqual([]);
      return;
    }
    await expect.element(screen.getByText("Line limit exceeded.")).not.toBeInTheDocument();
    const merge = { threadId: THREAD_ID, prUrl: request.prUrl, headSha: request.headSha };
    if (action === "approve") {
      expect(calls).toEqual([
        { approvalId: request.id, decision: "approved" },
        { ...merge, approvalId: request.id },
      ]);
    } else {
      expect(calls).toEqual([
        ...(action === "switch"
          ? [
              {
                threadId: THREAD_ID,
                expectedRevision: owner.revision,
                mainMergeGrant: { preset: "autonomous" },
              },
            ]
          : []),
        { ...merge, enforceOwnerPolicy: true },
      ]);
    }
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
