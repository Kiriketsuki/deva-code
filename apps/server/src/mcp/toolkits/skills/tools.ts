import { OrchestratorMcpFailure, SkillSourceKind } from "@deva/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as SkillsRegistryService from "../../../skills/SkillsRegistryService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const CompactSkillSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  tags: Schema.Array(Schema.String),
  triggers: Schema.Array(Schema.String),
  version: Schema.optionalKey(Schema.String),
  source: SkillSourceKind,
  companionFiles: Schema.Array(Schema.String),
  enabled: Schema.Boolean,
});

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    SkillsRegistryService.SkillsRegistryService,
  ],
};

const SkillListTool = Tool.make("deva_skill_list", {
  ...shared,
  description: "List available skills (project > central > native).",
  parameters: Schema.Struct({
    source: Schema.optional(SkillSourceKind),
    query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  }),
  success: Schema.Struct({
    skills: Schema.Array(CompactSkillSummary),
    catalogHash: Schema.String,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const SkillSearchTool = Tool.make("deva_skill_search", {
  ...shared,
  description: "Search skills by name, tag, trigger, or description.",
  parameters: Schema.Struct({
    query: Schema.String.check(Schema.isMaxLength(200)),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  }),
  success: Schema.Struct({
    skills: Schema.Array(CompactSkillSummary),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const SkillReadTool = Tool.make("deva_skill_read", {
  ...shared,
  description: "Read a skill's SKILL.md and metadata by id.",
  parameters: Schema.Struct({
    id: Schema.String.check(Schema.isMaxLength(200)),
  }),
  success: Schema.Struct({
    skill: CompactSkillSummary,
    content: Schema.String,
    sizeBytes: Schema.Number,
    truncated: Schema.Boolean,
    localRootPath: Schema.optionalKey(Schema.String),
    companionFilesReadOnly: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const SkillReadFileTool = Tool.make("deva_skill_read_file", {
  ...shared,
  description: "Read a companion file inside a skill directory.",
  parameters: Schema.Struct({
    id: Schema.String.check(Schema.isMaxLength(200)),
    relativePath: Schema.String.check(Schema.isMaxLength(500)),
  }),
  success: Schema.Struct({
    id: Schema.String,
    relativePath: Schema.String,
    content: Schema.String,
    sizeBytes: Schema.Number,
    truncated: Schema.Boolean,
    readOnly: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const SkillsToolkit = Toolkit.make(
  SkillListTool,
  SkillSearchTool,
  SkillReadTool,
  SkillReadFileTool,
);
