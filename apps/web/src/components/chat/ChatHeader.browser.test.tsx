import {
  resolveThreadCoordinationStates,
  type ThreadCoordinationState,
} from "@deva/client-runtime/state/thread-topology";
import {
  EnvironmentId,
  ThreadId,
  RunId,
  ProviderInstanceId,
  type ScopedThreadRef,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({ openMenu, closeMenu: () => {}, readMenu: () => null }),
}));

import { render } from "../../../test/render";
import { environmentThreadShells } from "../../state/threads";
import { ChatHeader } from "./ChatHeader";

function header(
  title: string,
  coordination?: ThreadCoordinationState,
  onOpenDescendantThread?: (ref: ScopedThreadRef) => void,
) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        {...(coordination === undefined ? {} : { coordination })}
        onOpenDescendantThread={onOpenDescendantThread}
        isServerThread
        activeProject={null}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("shows a live thread wait even when no active descendants are counted", async () => {
  using stack = new DisposableStack();
  const root = {
    environmentId: EnvironmentId.make("environment"),
    id: ThreadId.make("thread"),
    blockedOnThreadWait: true,
  };
  const shells = environmentThreadShells.quietThreadShellsAtom;
  const registry = AtomRegistry.make({
    initialValues: [[shells, [root], { skipInitialRun: true }]],
  });
  stack.defer(() => registry.dispose());
  stack.defer(registry.mount(shells));
  await using screen = await render(
    <RegistryContext value={registry}>{header("Owner")}</RegistryContext>,
  );
  const chip = screen.getByTestId("header-coordination-pill");
  await expect.element(chip).toBeVisible();
  expect(chip.element().textContent?.trim()).toBe("Waiting");
  await expect.element(chip).toHaveAttribute("aria-label", "Waiting on another thread");
  await chip.click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Waiting on another thread")).toBeVisible();
  await expect
    .element(dialog.getByText("This thread is waiting on another thread to finish."))
    .toBeVisible();
  await expect.element(dialog).not.toHaveTextContent("0 active");
});

it("distinguishes self work, waiting and attention, and opens a remote grandchild", async () => {
  const environmentId = EnvironmentId.make("environment");
  const root = { environmentId, id: ThreadId.make("thread") };
  const runtime = {
    status: "running" as const,
    activeRunId: RunId.make("running"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const direct = {
    environmentId,
    id: ThreadId.make("direct"),
    title: "Coordinator",
    runtime,
    hierarchyParentThreadId: root.id,
  };
  const remote = {
    environmentId: EnvironmentId.make("remote"),
    id: ThreadId.make("remote-task"),
    title: "Remote worker",
    runtime,
    delegatedFrom: { environmentId, threadId: direct.id },
  };
  const select = vi.fn();
  const renderHeader = (working: boolean, attention: boolean, idle = false) =>
    header(
      "Owner",
      resolveThreadCoordinationStates([
        { ...root, runtime: working ? runtime : null },
        ...(idle ? [] : [direct, { ...remote, hasPendingApprovals: attention }]),
      ]).get("environment:thread"),
      select,
    );
  await using screen = await render(renderHeader(false, false, true));
  const chip = screen.getByTestId("header-coordination-pill");
  await expect.element(chip).not.toBeInTheDocument();
  await screen.rerender(renderHeader(true, false));
  expect(chip.element().textContent).toContain("Working · 1 direct · 1 nested");
  await screen.rerender(renderHeader(true, true));
  await expect.element(chip).toHaveTextContent("Child needs you");
  await chip.click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Child needs attention")).toBeVisible();
  await dialog.getByRole("button", { name: /Remote worker.*Approval/ }).click();
  expect(select).toHaveBeenCalledWith({ environmentId: remote.environmentId, threadId: remote.id });
  await expect.element(dialog).not.toBeInTheDocument();
  select.mockClear();
  await screen.rerender(renderHeader(false, false));
  expect(chip.element().textContent).toContain("Waiting · 1 direct · 1 nested");
  await chip.click();
  await expect.element(dialog.getByText("Waiting on descendants")).toBeVisible();
  await expect.element(dialog.getByText("2 active · 1 direct · 1 nested")).toBeVisible();
  await dialog.getByText("via Coordinator").click();
  expect(select).toHaveBeenCalledWith({ environmentId: remote.environmentId, threadId: remote.id });
  await expect.element(dialog).not.toBeInTheDocument();
});
