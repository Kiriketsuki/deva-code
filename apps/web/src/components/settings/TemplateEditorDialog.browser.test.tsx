import "~/index.css";

import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { useTemplateEditorDialog } from "./TemplateEditorDialog";

const ENVIRONMENT_ID = EnvironmentId.make("template-test");

function TemplateDialogHarness() {
  const editor = useTemplateEditorDialog({
    environmentId: ENVIRONMENT_ID,
    allTemplates: Object.values(BUILTIN_ENVIRONMENT_TEMPLATES),
    existingCustomIds: new Set(),
    configuredMcpServerNames: [],
    knownSkillCount: 0,
    canCreateCustom: true,
  });
  return (
    <>
      <button type="button" onClick={() => editor.clone(BUILTIN_ENVIRONMENT_TEMPLATES.coder)}>
        Clone
      </button>
      <button
        type="button"
        onClick={() =>
          editor.saveAsRole(BUILTIN_ENVIRONMENT_TEMPLATES.coder, {
            baseRole: "worker",
            prompt: "Build it.",
            deny: [],
          })
        }
      >
        Save role
      </button>
      {editor.dialog}
    </>
  );
}

it("previews a cloned naming pattern and updates it as the user edits", async () => {
  await using screen = await render(<TemplateDialogHarness />);
  await screen.getByRole("button", { name: "Clone" }).click();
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
    list: "got the same ID from another client",
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      threadCustomRoles: [
        { id: "coder-custom", name: "Other", baseRole: "worker" as const, deny: [], prompt: "" },
      ],
    },
    reason: /custom role with this ID already exists/,
  },
])("saves no role of a thread when the list of the server $list", async ({ settings, reason }) => {
  const settingsAtom = serverEnvironment.settingsValueAtom(ENVIRONMENT_ID);
  const registry = AtomRegistry.make({
    initialValues: [Atom.initialValue(settingsAtom, settings, { skipInitialRun: true })],
  });
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  registry.mount(settingsAtom);
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <TemplateDialogHarness />
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: "Save role" }).click();
  await expect.element(page.getByPlaceholder("security-reviewer")).toHaveValue("coder-custom");
  await page.getByRole("button", { name: "Create role" }).click();
  await expect.element(page.getByText(reason)).toBeVisible();
});
