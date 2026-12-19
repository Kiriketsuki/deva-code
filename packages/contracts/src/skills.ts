import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** Precedence order is strictly `project > central > native`. */
export const SkillSourceKind = Schema.Literals(["project", "central", "native"]);
export type SkillSourceKind = typeof SkillSourceKind.Type;

export const CentralSkillRoot = Schema.Struct({
  path: TrimmedNonEmptyString,
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  label: Schema.optionalKey(TrimmedNonEmptyString),
});
export type CentralSkillRoot = typeof CentralSkillRoot.Type;

export const CentralSkillRoots = ForwardCompatibleArray(CentralSkillRoot);
export type CentralSkillRoots = typeof CentralSkillRoots.Type;

export const CentralSkillRootStatus = Schema.Struct({
  path: Schema.String,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  builtIn: Schema.Boolean,
  enabled: Schema.Boolean,
  exists: Schema.Boolean,
  skillCount: NonNegativeInt,
  error: Schema.optionalKey(Schema.String),
});
export type CentralSkillRootStatus = typeof CentralSkillRootStatus.Type;

/** Compact skill metadata safe for catalogs, composer autocomplete, and MCP listing (no SKILL.md body). */
export const CentralSkillSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  tags: Schema.Array(TrimmedNonEmptyString).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  triggers: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  version: Schema.optionalKey(TrimmedNonEmptyString),
  source: SkillSourceKind,
  rootPath: Schema.optionalKey(Schema.String),
  skillPath: Schema.String,
  contentHash: Schema.optionalKey(Schema.String),
  companionFiles: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  shadowedSources: Schema.Array(SkillSourceKind).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  settingsEnabled: Schema.Boolean,
  enabled: Schema.Boolean,
  userInvocable: Schema.optionalKey(Schema.Boolean),
  userInvocationOnly: Schema.optionalKey(Schema.Boolean),
  /** True when filtered out by the active thread's session/template policy and unlockable on human send. */
  templateLocked: Schema.optionalKey(Schema.Boolean),
  providers: Schema.Array(ProviderInstanceId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type CentralSkillSummary = typeof CentralSkillSummary.Type;

export const SkillsRegistryListInput = Schema.Struct({
  cwd: Schema.optional(TrimmedNonEmptyString),
  projectId: Schema.optional(ProjectId),
  threadId: Schema.optional(ThreadId),
  reload: Schema.optional(Schema.Boolean),
});
export type SkillsRegistryListInput = typeof SkillsRegistryListInput.Type;

export const SkillsRegistryListResult = Schema.Struct({
  roots: Schema.Array(CentralSkillRootStatus),
  skills: Schema.Array(CentralSkillSummary),
  catalogHash: Schema.String,
});
export type SkillsRegistryListResult = typeof SkillsRegistryListResult.Type;

export const SkillsRootsUpdateInput = Schema.Struct({
  roots: Schema.Array(CentralSkillRoot),
});
export type SkillsRootsUpdateInput = typeof SkillsRootsUpdateInput.Type;

export const SkillsRootsUpdateResult = Schema.Struct({
  roots: Schema.Array(CentralSkillRootStatus),
  catalogHash: Schema.String,
});
export type SkillsRootsUpdateResult = typeof SkillsRootsUpdateResult.Type;

export const SkillsReadInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  cwd: Schema.optional(TrimmedNonEmptyString),
  projectId: Schema.optional(ProjectId),
  /** Optional relative path to a companion file inside the skill directory. */
  relativePath: Schema.optional(TrimmedNonEmptyString),
});
export type SkillsReadInput = typeof SkillsReadInput.Type;

export const SkillsReadResult = Schema.Struct({
  skill: CentralSkillSummary,
  /** Present when reading a companion file instead of SKILL.md. */
  relativePath: Schema.optionalKey(Schema.String),
  content: Schema.String,
  sizeBytes: NonNegativeInt,
  truncated: Schema.Boolean,
  /** Included only for same-host sessions so local agents can invoke bundled scripts. */
  localRootPath: Schema.optionalKey(Schema.String),
  companionFilesReadOnly: Schema.Boolean,
});
export type SkillsReadResult = typeof SkillsReadResult.Type;

export const SkillsRegistryErrorCode = Schema.Literals([
  "not_found",
  "path_traversal",
  "file_too_large",
  "invalid_root",
  "read_failed",
  "unauthorized_unlock",
]);
export type SkillsRegistryErrorCode = typeof SkillsRegistryErrorCode.Type;

export class SkillsRegistryError extends Schema.TaggedError<SkillsRegistryError>()(
  "SkillsRegistryError",
  {
    code: SkillsRegistryErrorCode,
    skillId: Schema.optional(Schema.String),
    relativePath: Schema.optional(Schema.String),
    path: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.code) {
      case "not_found":
        return this.relativePath
          ? `Skill companion file '${this.relativePath}' was not found.`
          : this.skillId
            ? `Skill '${this.skillId}' was not found.`
            : "Skill was not found.";
      case "path_traversal":
        return this.relativePath
          ? `Path '${this.relativePath}' escapes the skill root directory.`
          : "Requested path escapes the skill root directory.";
      case "file_too_large":
        return this.relativePath
          ? `Skill file '${this.relativePath}' exceeds the maximum readable size.`
          : "Skill file exceeds the maximum readable size.";
      case "invalid_root":
        return this.path
          ? `Invalid central skill root '${this.path}'.`
          : "Invalid central skill root.";
      case "read_failed":
        return this.relativePath
          ? `Failed to read skill file '${this.relativePath}'.`
          : "Failed to read skill content.";
      case "unauthorized_unlock":
        return "Only server-verified human invocations may grant JIT skill unlocks.";
    }
  }
}
