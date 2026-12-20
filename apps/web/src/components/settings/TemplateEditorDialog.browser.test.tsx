import { BUILTIN_ENVIRONMENT_TEMPLATES, EnvironmentId } from "@deva/contracts";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useTemplateEditorDialog } from "./TemplateEditorDialog";

function TemplateDialogHarness() {
  const editor = useTemplateEditorDialog({
    environmentId: EnvironmentId.make("template-test"),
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
