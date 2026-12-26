import {
  isBuiltInEnvironmentTemplateId,
  type BuiltInEnvironmentTemplateId,
  type EnvironmentTemplate,
} from "@deva/contracts";
import { msg, type M } from "gt-i18n";

// The router sends the original descriptions to the model.
const pickerDescriptions = {
  default: msg("All your tools and skills"),
  minimal: msg("Chat only, without extra tools"),
  owner: msg("Leads a project and starts other threads"),
  orchestrator: msg("Splits a job and leads its threads"),
  answerer: msg("Answers questions about the work of an Owner"),
  coder: msg("Builds a change in the code"),
  fix: msg("Finds and repairs a defect"),
  review: msg("Reviews pull requests and issues"),
  plan: msg("Plans a change before the build"),
  research: msg("Reads and compares sources"),
  "browser-qa": msg("Tests a page in the browser"),
} satisfies Record<BuiltInEnvironmentTemplateId, string>;

export function templatePickerDescription(template: EnvironmentTemplate, resolve: M) {
  return template.builtIn && isBuiltInEnvironmentTemplateId(template.id)
    ? resolve(pickerDescriptions[template.id])
    : template.description.trim();
}
