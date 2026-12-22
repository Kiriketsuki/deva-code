import "~/index.css";

import {
  DEFAULT_SERVER_SETTINGS,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  type GovernanceRoleId,
  type RoleDefinition,
} from "@deva/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { KillSwitchControl } from "./GovernanceSettings";
import { CustomRolesEditor, RolePromptsEditor } from "./ThreadRolesSettings";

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

  it("pauses and resumes main auto-merges", async () => {
    const onSetPaused = vi.fn<(paused: boolean) => void>();
    await using _screen = await render(<KillSwitchHarness onSetPaused={onSetPaused} />);

    await expect.element(page.getByText("Active", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Pause automatic main merges" }).click();
    await expect.element(page.getByText("Paused", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Resume automatic main merges" }).click();
    await expect.element(page.getByText("Active", { exact: true })).toBeVisible();
    expect(onSetPaused.mock.calls).toEqual([[true], [false]]);
  });
});
