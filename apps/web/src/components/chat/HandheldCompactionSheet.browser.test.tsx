import "~/index.css";
import {
  HandheldCompactionId,
  ThreadId,
  type HandheldCompactionMutation,
  type HandheldCompactionSession,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { HandheldCompactionSheet } from "./HandheldCompactionSheet";

const AT = DateTime.makeUnsafe("2026-12-19T00:00:00.000Z");

function makeSession(
  overrides: Partial<HandheldCompactionSession> = {},
): HandheldCompactionSession {
  return {
    id: HandheldCompactionId.make("hc-browser-1"),
    threadId: ThreadId.make("thread-browser-1"),
    providerThreadId: null,
    status: "paused_for_compaction",
    triggerReason: "threshold",
    awayModePaused: false,
    usage: {
      usedTokens: 100_000,
      maxTokens: 200_000,
      autoCompactThreshold: 160_000,
      triggerThresholdTokens: 136_000,
      source: "provider_turn",
    },
    items: [
      {
        id: "goal-1",
        category: "goal",
        text: "Finish handheld compaction UI",
        checked: true,
        source: "extracted",
        tokenEstimate: 2_000,
      },
      {
        id: "decision-1",
        category: "decision",
        text: "Keep /compact separate from /reseed",
        checked: true,
        source: "extracted",
        tokenEstimate: 3_000,
      },
    ],
    sections: [
      {
        providerKey: "workspace_diff",
        title: "Working tree summary",
        priority: 10,
        markdown: "2 modified files",
        included: true,
        required: true,
        tokenEstimate: 1_000,
      },
      {
        providerKey: "open_files",
        title: "Open editor files",
        priority: 20,
        markdown: "ChatView.tsx",
        included: false,
        tokenEstimate: 500,
      },
    ],
    userNotes: "",
    estimatedReseedTokens: 6_000,
    extractionError: null,
    reseedRunId: null,
    reseedError: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function applyMutation(
  session: HandheldCompactionSession,
  mutation: HandheldCompactionMutation,
): HandheldCompactionSession {
  switch (mutation.type) {
    case "toggleItem":
      return {
        ...session,
        items: session.items.map((item) =>
          item.id === mutation.itemId ? { ...item, checked: mutation.checked } : item,
        ),
      };
    case "setAllChecked":
      return {
        ...session,
        items: session.items.map((item) =>
          mutation.category === undefined || item.category === mutation.category
            ? { ...item, checked: mutation.checked }
            : item,
        ),
      };
    case "editItem":
      return {
        ...session,
        items: session.items.map((item) =>
          item.id === mutation.itemId
            ? {
                ...item,
                ...(mutation.text !== undefined ? { text: mutation.text } : {}),
                ...(mutation.category !== undefined ? { category: mutation.category } : {}),
              }
            : item,
        ),
      };
    case "addItem":
      return {
        ...session,
        items: [
          ...session.items,
          {
            id: `manual-${session.items.length + 1}`,
            category: mutation.category,
            text: mutation.text,
            checked: mutation.checked ?? true,
            source: "manual",
            tokenEstimate: 250,
          },
        ],
      };
    case "removeItem":
      return {
        ...session,
        items: session.items.filter((item) => item.id !== mutation.itemId),
      };
    case "toggleSection":
      return {
        ...session,
        sections: session.sections.map((section) =>
          section.providerKey === mutation.providerKey && section.required !== true
            ? { ...section, included: mutation.included }
            : section,
        ),
      };
    case "setUserNotes":
      return {
        ...session,
        userNotes: mutation.userNotes,
      };
  }
}

function StatefulHarness(props: {
  readonly initial: HandheldCompactionSession;
  readonly canOperate?: boolean;
  readonly onMutateSpy: (mutation: HandheldCompactionMutation) => void;
  readonly onConfirmSpy: (options?: { readonly userNotes?: string }) => void;
  readonly onCancelSpy: () => void;
  readonly onRetrySpy: () => void;
  readonly onOpenChangeSpy?: (open: boolean) => void;
}) {
  const [session, setSession] = useState(props.initial);
  const [open, setOpen] = useState(true);
  return (
    <HandheldCompactionSheet
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        props.onOpenChangeSpy?.(nextOpen);
      }}
      session={session}
      canOperate={props.canOperate ?? true}
      onMutate={(mutation) => {
        props.onMutateSpy(mutation);
        setSession((current) => applyMutation(current, mutation));
      }}
      onConfirmReseed={props.onConfirmSpy}
      onCancel={props.onCancelSpy}
      onRetryExtract={props.onRetrySpy}
    />
  );
}

describe("HandheldCompactionSheet", () => {
  it("supports select all/none, item toggle, inline edit, delete, manual note, and token preview", async () => {
    const onMutateSpy = vi.fn();
    const onConfirmSpy = vi.fn();
    const onCancelSpy = vi.fn();
    const onRetrySpy = vi.fn();

    await using _screen = await render(
      <StatefulHarness
        initial={makeSession()}
        onMutateSpy={onMutateSpy}
        onConfirmSpy={onConfirmSpy}
        onCancelSpy={onCancelSpy}
        onRetrySpy={onRetrySpy}
      />,
    );

    await expect.element(page.getByText("Pre-compaction handoff")).toBeVisible();
    await expect.element(page.getByText("2 of 2 selected")).toBeVisible();
    await expect.element(page.getByText(/100k → ~6k \(94% saved\)/)).toBeVisible();

    // Select none disables Clear & Reseed.
    await page.getByRole("button", { name: "Select none" }).click();
    expect(onMutateSpy).toHaveBeenCalledWith({ type: "setAllChecked", checked: false });
    await expect.element(page.getByText("0 of 2 selected")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Clear & Reseed" })).toBeDisabled();

    // Select all re-enables Clear & Reseed.
    await page.getByRole("button", { name: "Select all" }).click();
    expect(onMutateSpy).toHaveBeenCalledWith({ type: "setAllChecked", checked: true });
    await expect.element(page.getByText("2 of 2 selected")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Clear & Reseed" })).toBeEnabled();

    // Toggle individual item.
    await page.getByRole("checkbox", { name: "Finish handheld compaction UI" }).click();
    expect(onMutateSpy).toHaveBeenCalledWith({
      type: "toggleItem",
      itemId: "goal-1",
      checked: false,
    });
    await expect.element(page.getByText("1 of 2 selected")).toBeVisible();

    // Inline edit.
    const editButtons = page.getByRole("button", { name: "Edit item" });
    await editButtons.nth(0).click();
    const editInput = page.getByRole("textbox", { name: "Edit checklist item" });
    await userEvent.clear(editInput);
    await userEvent.type(editInput, "Ship full handheld compaction UI{Enter}");
    expect(onMutateSpy).toHaveBeenCalledWith({
      type: "editItem",
      itemId: "goal-1",
      text: "Ship full handheld compaction UI",
    });
    await expect.element(page.getByText("Ship full handheld compaction UI")).toBeVisible();

    // Delete item.
    const deleteButtons = page.getByRole("button", { name: "Delete item" });
    await deleteButtons.nth(1).click();
    expect(onMutateSpy).toHaveBeenCalledWith({ type: "removeItem", itemId: "decision-1" });
    await expect
      .element(page.getByText("Keep /compact separate from /reseed"))
      .not.toBeInTheDocument();

    // Add manual note.
    await page.getByRole("button", { name: "Add manual note" }).click();
    const manualInput = page.getByRole("textbox", { name: "Manual checklist note" });
    await userEvent.type(manualInput, "Run knip and i18n check{Enter}");
    expect(onMutateSpy).toHaveBeenCalledWith({
      type: "addItem",
      category: "active_work",
      text: "Run knip and i18n check",
      checked: true,
    });
    await expect.element(page.getByText("Run knip and i18n check")).toBeVisible();

    // Confirm Clear & Reseed.
    await page.getByRole("button", { name: "Clear & Reseed" }).click();
    expect(onConfirmSpy).toHaveBeenCalledTimes(1);
  });

  it("handles keyboard navigation, Mod+Enter reseed, and inverse Resume action", async () => {
    const onMutateSpy = vi.fn();
    const onConfirmSpy = vi.fn();
    const onCancelSpy = vi.fn();
    const onRetrySpy = vi.fn();

    await using _screen = await render(
      <StatefulHarness
        initial={makeSession()}
        onMutateSpy={onMutateSpy}
        onConfirmSpy={onConfirmSpy}
        onCancelSpy={onCancelSpy}
        onRetrySpy={onRetrySpy}
      />,
    );

    await expect.element(page.getByText("Finish handheld compaction UI")).toBeVisible();

    // Move focus to first item and toggle with Space.
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard(" ");
    expect(onMutateSpy).toHaveBeenCalledWith({
      type: "toggleItem",
      itemId: "goal-1",
      checked: false,
    });

    // Trigger Clear & Reseed via Ctrl+Enter.
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(onConfirmSpy).toHaveBeenCalledTimes(1);

    // Inverse action: Resume without compacting.
    await page.getByRole("button", { name: "Resume without compacting" }).click();
    expect(onCancelSpy).toHaveBeenCalledTimes(1);
  });

  it("disables mutating controls in read-only mode", async () => {
    const onMutateSpy = vi.fn();
    const onConfirmSpy = vi.fn();
    const onCancelSpy = vi.fn();
    const onRetrySpy = vi.fn();

    await using _screen = await render(
      <StatefulHarness
        initial={makeSession({ awayModePaused: true })}
        canOperate={false}
        onMutateSpy={onMutateSpy}
        onConfirmSpy={onConfirmSpy}
        onCancelSpy={onCancelSpy}
        onRetrySpy={onRetrySpy}
      />,
    );

    await expect.element(page.getByText("Paused while away")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Clear & Reseed" })).toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Resume without compacting" }))
      .toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Select none" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Add manual note" })).toBeDisabled();
    await expect
      .element(
        page.getByText("This connection is read-only and cannot edit or reseed this thread."),
      )
      .toBeVisible();
  });

  it("passes edited userNotes atomically into onConfirmReseed without firing an unawaited setUserNotes race (F5 & F10)", async () => {
    const onMutateSpy = vi.fn();
    const onConfirmSpy = vi.fn();
    const onCancelSpy = vi.fn();
    const onRetrySpy = vi.fn();

    await using _screen = await render(
      <StatefulHarness
        initial={makeSession()}
        onMutateSpy={onMutateSpy}
        onConfirmSpy={onConfirmSpy}
        onCancelSpy={onCancelSpy}
        onRetrySpy={onRetrySpy}
      />,
    );

    // Uncheck all checklist items so only the edited userNotes enables Clear & Reseed.
    await page.getByRole("button", { name: "Select none" }).click();
    await expect.element(page.getByRole("button", { name: "Clear & Reseed" })).toBeDisabled();
    onMutateSpy.mockClear();

    const notesTextarea = page.getByLabelText("Extra handoff notes");
    await expect.element(notesTextarea).toHaveAttribute("maxlength", "16000");
    await userEvent.click(notesTextarea);
    await userEvent.type(notesTextarea, "Preserve edited notes on reseed");

    const confirmButton = page.getByRole("button", { name: "Clear & Reseed" });
    await expect.element(confirmButton).toBeEnabled();
    await confirmButton.click();

    expect(onMutateSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: "setUserNotes" }));
    expect(onConfirmSpy).toHaveBeenCalledTimes(1);
    expect(onConfirmSpy).toHaveBeenCalledWith({
      userNotes: "Preserve edited notes on reseed",
    });

    // Manual note input also enforces maxLength 2000.
    await page.getByRole("button", { name: "Add manual note" }).click();
    await expect
      .element(page.getByRole("textbox", { name: "Manual checklist note" }))
      .toHaveAttribute("maxlength", "2000");
  });
});
