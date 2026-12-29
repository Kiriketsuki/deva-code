import "~/index.css";

import {
  listBuiltInRoles,
  listOwnRoles,
  type RolePermissions,
} from "@deva/client-runtime/state/constitution-settings";
import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  type RoleDefinition,
  type ServerSettings,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { RolePermissionFields } from "./RolePermissionFields";
import { useTemplateEditorDialog } from "./TemplateEditorDialog";

const ENVIRONMENT_ID = EnvironmentId.make("office");
const OTHER: RoleDefinition = {
  id: "other",
  name: "Other",
  baseRole: "worker",
  deny: [],
  prompt: "",
};
const HELPER: RoleDefinition = {
  id: "helper",
  name: "Release helper",
  baseRole: "owner",
  deny: ["spawn"],
  prompt: "Release it.",
};
const SETTINGS: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  environmentTemplates: {
    helper: {
      ...BUILTIN_ENVIRONMENT_TEMPLATES.coder,
      id: "helper",
      name: "Release helper",
      builtIn: false,
    },
    old_tools: {
      ...BUILTIN_ENVIRONMENT_TEMPLATES.coder,
      id: "old_tools",
      name: "Travel notes",
      builtIn: false,
    },
  },
  threadCustomRoles: [HELPER, OTHER],
  threadRoleDefaultPrompts: { worker: "Build it our way." },
  defaultEnvironmentTemplateId: "helper",
};

function setup(settings: ServerSettings | null = SETTINGS) {
  const settingsAtom = serverEnvironment.settingsValueAtom(ENVIRONMENT_ID);
  const registry = AtomRegistry.make({
    initialValues: [Atom.initialValue(settingsAtom, settings, { skipInitialRun: true })],
  });
  registry.mount(settingsAtom);
  return registry;
}

function RoleDialogHarness({ settings }: { readonly settings: ServerSettings }) {
  const editor = useTemplateEditorDialog({
    environmentId: ENVIRONMENT_ID,
    settings,
    configuredMcpServerNames: [],
    knownSkillCount: 0,
    lockedReason: undefined,
    promptLockedReason: undefined,
  });
  const coder = listBuiltInRoles(SETTINGS).find((role) => role.template.id === "coder")!;
  return (
    <>
      <button type="button" onClick={editor.create}>
        New role
      </button>
      <button type="button" onClick={() => editor.openBuiltIn(coder)}>
        Open Coder
      </button>
      <button type="button" onClick={() => editor.openOwn(listOwnRoles(SETTINGS)[1]!)}>
        Open helper
      </button>
      <button type="button" onClick={() => editor.openOwn(listOwnRoles(SETTINGS)[2]!)}>
        Open old role
      </button>
      {editor.dialog}
    </>
  );
}

const harness = (registry: AtomRegistry.AtomRegistry, settings = SETTINGS) => (
  <RegistryContext.Provider value={registry}>
    <RoleDialogHarness settings={settings} />
  </RegistryContext.Provider>
);

function liveSettings() {
  const registries = new DisposableStack();
  return {
    show(settings: ServerSettings | null) {
      const registry = registries.adopt(setup(settings), (value) => value.dispose());
      return harness(registry, settings ?? DEFAULT_SERVER_SETTINGS);
    },
    [Symbol.dispose]: () => registries.dispose(),
  };
}

const withPrompt = (prompt: string): ServerSettings => ({
  ...SETTINGS,
  threadCustomRoles: [{ ...HELPER, prompt }, OTHER],
});

it("refreshes the prompt before a rename and keeps the rename across two more changes", async () => {
  using live = liveSettings();
  await using screen = await render(live.show(SETTINGS));
  await screen.getByRole("button", { name: "Open helper" }).click();
  const prompt = page.getByRole("textbox", { name: "Role prompt" });
  const name = page.getByRole("textbox", { name: "Name" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await screen.rerender(live.show(withPrompt("Two")));
  await expect.element(prompt).toHaveValue("Two");
  await name.fill("My helper");
  await screen.rerender(live.show(withPrompt("Three")));
  await expect.element(page.getByText(/Somebody changed this role/)).toBeVisible();
  await expect.element(save).toBeDisabled();
  await expect.element(name).toHaveValue("My helper");
  await expect.element(prompt).toHaveValue("Two");
  await page.getByRole("button", { name: "Keep my text" }).click();
  await expect.element(save).toBeEnabled();
  await expect.element(name).toHaveValue("My helper");
  await screen.rerender(live.show(withPrompt("Four")));
  await screen.rerender(live.show(withPrompt("Five")));
  await expect.element(save).toBeDisabled();
  await page.getByRole("button", { name: "Use the new version" }).click();
  await expect.element(prompt).toHaveValue("Five");
  await expect.element(name).toHaveValue(HELPER.name);
  await expect.element(save).toBeEnabled();
});

it("protects an edited built-in prompt only when its own prompt changes", async () => {
  using live = liveSettings();
  await using screen = await render(live.show(SETTINGS));
  await screen.getByRole("button", { name: "Open Coder" }).click();
  const prompt = page.getByRole("textbox", { name: "Role prompt" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await prompt.fill("Mine");
  await screen.rerender(live.show(withPrompt("Unrelated")));
  await expect.element(save).toBeEnabled();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  await screen.rerender(live.show({ ...SETTINGS, threadRoleDefaultPrompts: { worker: "New" } }));
  await expect.element(save).toBeDisabled();
  await expect.element(prompt).toHaveValue("Mine");
  await page.getByRole("button", { name: "Use the new version" }).click();
  await expect.element(prompt).toHaveValue("New");
  await expect.element(save).toBeDisabled();
});

it("keeps edits offline and allows only a copy after another device removes permissions", async () => {
  using live = liveSettings();
  await using screen = await render(live.show(SETTINGS));
  await screen.getByRole("button", { name: "Open helper" }).click();
  const prompt = page.getByRole("textbox", { name: "Role prompt" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await prompt.fill("Keep this");
  await screen.rerender(live.show(null));
  await expect.element(page.getByText(/Somebody deleted this role/)).not.toBeInTheDocument();
  await screen.rerender(live.show({ ...SETTINGS, threadCustomRoles: [OTHER] }));
  await expect.element(save).toBeDisabled();
  await expect.element(page.getByText(/Somebody deleted this role/)).toBeVisible();
  await page.getByRole("button", { name: "Make a copy" }).click();
  await expect.element(prompt).toHaveValue("Keep this");
  await expect.element(save).toBeEnabled();
});

it("copies a built-in role and previews its thread names", async () => {
  const registry = setup();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(harness(registry));
  await screen.getByRole("button", { name: "Open Coder" }).click();
  await page.getByRole("button", { name: "Save as my own role" }).click();
  await expect.element(page.getByRole("textbox", { name: "Name" })).toHaveValue("Coder Copy");

  await page.getByRole("button", { name: /^More/ }).click();
  await expect
    .element(page.getByText("Title preview: Build: {{area}} · {{slug}}"))
    .toBeInTheDocument();
  const prefix = page.getByRole("textbox", { name: "Title prefix" });
  const pattern = page.getByRole("textbox", { name: "Title pattern" });
  await expect.element(prefix).toHaveValue("Build:");
  await userEvent.fill(prefix, "Team:");
  await userEvent.fill(pattern, "Team: {{area}}");
  await expect.element(page.getByText("Title preview: Team: {{area}}")).toBeInTheDocument();
});

// The save writes the whole list of custom roles, so a wrong list would remove roles.
it.each([
  { list: "is not loaded", settings: null, reason: /settings of this machine are not loaded yet/ },
  {
    list: "lost the role to another client",
    settings: DEFAULT_SERVER_SETTINGS,
    reason: /Somebody deleted this role/,
  },
])("saves nothing when the list of the server $list", async ({ settings, reason }) => {
  const registry = setup(settings);
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(harness(registry));
  await screen.getByRole("button", { name: "Open helper" }).click();
  const save = page.getByRole("button", { name: "Save", exact: true });
  if (settings === null) await save.click();
  else await expect.element(save).toBeDisabled();
  await expect.element(page.getByText(reason)).toBeVisible();
});

// The server can store a new role while its reply is lost. Here no server answers at all.
it("does not bring a new role back when somebody deleted it before the retry", async () => {
  using _random = vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
    if (array instanceof Uint8Array) array.fill(0x1f);
    return array;
  });
  using live = liveSettings();
  await using screen = await render(live.show(SETTINGS));
  await screen.getByRole("button", { name: "New role" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Night watch");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(page.getByRole("alert")).toBeVisible();

  const created: RoleDefinition = { ...OTHER, id: "night-watch-1f1f1f1f", name: "Night watch" };
  await screen.rerender(live.show({ ...SETTINGS, threadCustomRoles: [HELPER, OTHER, created] }));
  await screen.rerender(live.show(SETTINGS));
  await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await expect.element(page.getByText(/Somebody deleted this role/)).toBeVisible();
});

it("sets a built-in prompt back to the shipped text and names the role that shares it", async () => {
  const registry = setup();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(harness(registry));
  await screen.getByRole("button", { name: "Open Coder" }).click();
  await expect.element(page.getByText(/also the prompt of Fix/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Compare" }).click();
  await expect.element(page.getByText(`- ${GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker}`)).toBeVisible();
  await expect.element(page.getByText("+ Build it our way.")).toBeVisible();
  await page.getByRole("button", { name: "Set back" }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Role prompt" }))
    .toHaveValue(GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker);
  await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

// Permissions cannot have an ID with an underscore, so no save can complete this role.
it("lets a person delete or copy a role with an old ID, but not save it", async () => {
  const registry = setup();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(harness(registry));
  await screen.getByRole("button", { name: "Open old role" }).click();
  await expect.element(page.getByRole("textbox", { name: "Name" })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Make a copy" })).toBeEnabled();
  await expect
    .element(page.getByRole("button", { name: "Save", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.element(page.getByText(/lose the tools and skills of this role/)).toBeVisible();
  await expect.element(page.getByText(/may not write, merge or start/)).not.toBeInTheDocument();
});

it("takes a right away with a switch and never offers one that the base role lacks", async () => {
  const changes: Array<Partial<RolePermissions>> = [];
  const fields = (value: RolePermissions) => (
    <RolePermissionFields
      value={value}
      disabled={false}
      onChange={(change) => changes.push(change)}
    />
  );
  await using screen = await render(fields({ baseRole: "orch", deny: ["spawn"], prompt: "" }));
  await screen.getByRole("switch", { name: "Merge" }).click();
  await screen.getByRole("switch", { name: "Start threads" }).click();
  expect(changes).toEqual([{ deny: ["spawn", "merge"] }, { deny: [] }]);
  await screen.rerender(fields({ baseRole: "worker", deny: [], prompt: "" }));
  await expect.element(screen.getByRole("switch", { name: "Write" })).toBeEnabled();
  await expect.element(screen.getByRole("switch", { name: "Merge" })).toBeDisabled();
  await expect.element(screen.getByRole("switch", { name: "Merge" })).not.toBeChecked();
});
