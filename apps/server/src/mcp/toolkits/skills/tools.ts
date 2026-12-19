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

const SkillTool = Tool.make("deva_skill", {
  ...shared,
  description:
    "Skills (project > central > native). list: enabled skills, optional `source`. search: `query`, optional `source` and `limit`. read: SKILL.md by `id`. read_file: companion file by `id` and `relativePath`.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "search", "read", "read_file"]),
    id: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
    relativePath: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
    source: Schema.optional(SkillSourceKind),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  }),
  success: Schema.Union([
    Schema.Struct({
      skills: Schema.Array(CompactSkillSummary),
      catalogHash: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({
      skill: CompactSkillSummary,
      content: Schema.String,
      sizeBytes: Schema.Number,
      truncated: Schema.Boolean,
      localRootPath: Schema.optionalKey(Schema.String),
      companionFilesReadOnly: Schema.Boolean,
    }),
    Schema.Struct({
      id: Schema.String,
      relativePath: Schema.String,
      content: Schema.String,
      sizeBytes: Schema.Number,
      truncated: Schema.Boolean,
      readOnly: Schema.Boolean,
    }),
  ]),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const SkillsToolkit = Toolkit.make(SkillTool);
