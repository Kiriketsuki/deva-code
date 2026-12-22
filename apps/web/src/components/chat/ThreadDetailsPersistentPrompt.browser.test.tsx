import "~/index.css";

import {
  NonNegativeInt,
  ProjectId,
  summarizeThreadConstitution,
  type ThreadConstitution,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { makeThreadFixture } from "~/test-fixtures";
import { render } from "../../../test/render";
import {
  createConstitutionHarness,
  ENVIRONMENT_ID,
  THREAD_ID,
  makeConstitution,
} from "./threadConstitution.test-support";
import { ThreadDetailsPersistentPrompt } from "./ThreadDetailsPersistentPrompt";

function configuredShell(document: ThreadConstitution) {
  const shell = makeThreadFixture({
    environmentId: ENVIRONMENT_ID,
    id: THREAD_ID,
    projectId: ProjectId.make("project"),
  });
  return {
    ...shell,
    constitutionSummary: summarizeThreadConstitution(document),
    source: { ...shell.source, toolOverrides: { templateId: "coder" } },
  };
}

function setup(
  env: Awaited<ReturnType<typeof createConstitutionHarness>>,
  options: {
    compact?: boolean;
    onOpen?: () => void;
  } = {},
) {
  return render(
    <RegistryContext.Provider value={env.registry}>
      <ThreadDetailsPersistentPrompt
        environmentId={ENVIRONMENT_ID}
        threadId={THREAD_ID}
        projectId={ProjectId.make("project")}
        compact={options.compact ?? false}
        onOpenConstitution={options.onOpen ?? vi.fn()}
        constitutionEnvironment={env.constitutionEnvironment}
      />
    </RegistryContext.Provider>,
  );
}

it("opens Add without fetching an unconfigured thread", async () => {
  const onGet = vi.fn(() => Effect.succeed({ constitution: makeConstitution() }));
  using env = await createConstitutionHarness({ onGet });
  const onOpen = vi.fn();
  await using _screen = await setup(env, { onOpen });
  await page.getByRole("button", { name: "Add Constitution", exact: true }).click();
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onGet).not.toHaveBeenCalled();
});

it("disables the empty row without update permission", async () => {
  using env = await createConstitutionHarness({ canEdit: false });
  await using _screen = await setup(env);
  await expect
    .element(page.getByRole("button", { name: "No Constitution", exact: true }))
    .toBeDisabled();
});

it("hydrates once and expands Markdown alongside the role and template", async () => {
  const doc = makeConstitution({ threadDoc: "First\nSecond\nThird\n\n## Final instruction" });
  const onGet = vi.fn(() => Effect.succeed({ constitution: doc }));
  const onOpen = vi.fn();
  using env = await createConstitutionHarness({ shell: configuredShell(doc), onGet });
  await using _screen = await setup(env, { onOpen });
  await expect.element(page.getByText("Worker")).toBeVisible();
  await expect.element(page.getByText("Coder")).toBeVisible();
  await expect.element(page.getByText("THREAD.md")).toBeVisible();
  await page.getByText(/Third…/).click();
  await expect.element(page.getByRole("heading", { name: "Final instruction" })).toBeVisible();
  await page.getByRole("button", { name: "Collapse Constitution", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "Expand Constitution", exact: true }))
    .toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Edit Constitution", exact: true }).click();
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onGet).toHaveBeenCalledOnce();
});

it("offers View for a cached read-only prompt without refetching", async () => {
  const doc = makeConstitution({ threadDoc: "", promptSnapshot: "Review only" });
  const onGet = vi.fn(() => Effect.succeed({ constitution: doc }));
  using env = await createConstitutionHarness({
    shell: configuredShell(doc),
    initial: doc,
    canEdit: false,
    onGet,
  });
  const onOpen = vi.fn();
  await using _screen = await setup(env, { onOpen });
  await expect.element(page.getByText("Review only")).toBeVisible();
  // An empty THREAD.md falls back to the saved role prompt, so the preview names its source.
  await expect.element(page.getByText("Role prompt", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "View Constitution", exact: true }).click();
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onGet).not.toHaveBeenCalled();
});

it("names the Constitution region and offers Instructions (THREAD.md) for a role only", async () => {
  const doc = makeConstitution({ threadDoc: "", promptSnapshot: "" });
  using env = await createConstitutionHarness({ shell: configuredShell(doc), initial: doc });
  const onOpen = vi.fn();
  await using _screen = await setup(env, { onOpen });
  await expect
    .element(page.getByRole("region", { name: "Constitution", exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Worker")).toBeVisible();
  await expect.element(page.getByText("Role prompt", { exact: true })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Add Instructions (THREAD.md)", exact: true }).click();
  expect(onOpen).toHaveBeenCalledOnce();
});

it("keeps the Constitution label on a populated Instructions (THREAD.md) preview", async () => {
  const doc = makeConstitution({ threadDoc: "Keep diffs small." });
  using env = await createConstitutionHarness({ shell: configuredShell(doc), initial: doc });
  await using _screen = await setup(env);
  await expect
    .element(page.getByRole("region", { name: "Constitution", exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Keep diffs small.")).toBeVisible();
  await expect.element(page.getByText("Role prompt", { exact: true })).not.toBeInTheDocument();
});

it("opens the drawer from the compact summary", async () => {
  const doc = makeConstitution();
  using env = await createConstitutionHarness({ shell: configuredShell(doc), initial: doc });
  const onOpen = vi.fn();
  await using _screen = await setup(env, { onOpen, compact: true });
  await page.getByRole("button", { name: "Worker · Coder · THREAD.md" }).click();
  expect(onOpen).toHaveBeenCalledOnce();
});

it("labels a compact Role prompt fallback without a role, template or document", async () => {
  const doc = makeConstitution({
    threadRole: "none",
    threadDoc: "",
    promptSnapshot: "Review only",
  });
  const shell = {
    ...makeThreadFixture({
      environmentId: ENVIRONMENT_ID,
      id: THREAD_ID,
      projectId: ProjectId.make("project"),
    }),
    constitutionSummary: summarizeThreadConstitution(doc),
  };
  using env = await createConstitutionHarness({ shell, initial: doc });
  const onOpen = vi.fn();
  await using _screen = await setup(env, { onOpen, compact: true });
  const row = page.getByRole("button", { name: "Role prompt: Review only", exact: true });
  await expect.element(row).toBeVisible();
  await row.click();
  expect(onOpen).toHaveBeenCalledOnce();
});

it("retries an older response without showing the superseded prompt", async () => {
  const doc = makeConstitution({
    revision: NonNegativeInt.make(2),
    threadDoc: "Updated instruction",
  });
  const onGet = vi
    .fn(() => Effect.succeed({ constitution: doc }))
    .mockReturnValueOnce(Effect.succeed({ constitution: makeConstitution() }));
  using env = await createConstitutionHarness({ shell: configuredShell(doc), onGet });
  await using _screen = await setup(env);
  const alert = page.getByRole("alert");
  await expect.element(alert).toBeVisible();
  await expect.element(alert).toHaveTextContent("Could not load the Constitution. Retry");
  await expect.element(page.getByText("Write tests first.")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.element(page.getByText("Updated instruction")).toBeVisible();
  expect(onGet).toHaveBeenCalledTimes(2);
});
