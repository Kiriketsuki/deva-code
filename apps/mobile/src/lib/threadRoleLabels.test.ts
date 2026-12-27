import { BUILTIN_ENVIRONMENT_TEMPLATES, DEFAULT_SERVER_SETTINGS } from "@deva/contracts";
import { getMessages } from "gt-react-native";
import { expect, it } from "vite-plus/test";
import { composerRoleLabel } from "./threadRoleLabels";

it.each([
  ["review", { threadDoc: "My rules" }, "Review"],
  ["default", { customRoleId: "missing" }, "missing"],
  ["default", { threadRole: "none" }, null],
  ["default", { threadRole: "reviewer" }, "Reviewer"],
] as const)("shows the composer role for %s with %j", async (id, input, label) => {
  expect(
    composerRoleLabel(
      BUILTIN_ENVIRONMENT_TEMPLATES[id],
      input,
      true,
      DEFAULT_SERVER_SETTINGS,
      await getMessages(),
    ),
  ).toBe(label);
});
