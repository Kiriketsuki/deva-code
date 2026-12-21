import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A T3 Code data directory on the server host. Absent means the default one of the user that runs
 * the server. A leading `~` names that user's home.
 */
export const ProviderImportDirectory = TrimmedNonEmptyString.check(Schema.isMaxLength(4096));
export type ProviderImportDirectory = typeof ProviderImportDirectory.Type;

export const ProviderImportPreviewInput = Schema.Struct({
  directory: Schema.optionalKey(ProviderImportDirectory),
});
export type ProviderImportPreviewInput = typeof ProviderImportPreviewInput.Type;

export const ProviderImportCandidateKind = Schema.Literals([
  "providerInstance",
  "usageLimitSource",
]);
export type ProviderImportCandidateKind = typeof ProviderImportCandidateKind.Type;

/**
 * `new` imports with every secret. `secretMissing` imports without the secrets in `secretsMissing`.
 * The other states never import.
 */
export const ProviderImportCandidateStatus = Schema.Literals([
  "new",
  "secretMissing",
  "exists",
  "driverNotKept",
  "invalid",
]);
export type ProviderImportCandidateStatus = typeof ProviderImportCandidateStatus.Type;

export const isImportableProviderImportStatus = (status: ProviderImportCandidateStatus): boolean =>
  status === "new" || status === "secretMissing";

/** One provider instance or usage limit source. It names secrets, and never carries their values. */
export const ProviderImportCandidate = Schema.Struct({
  kind: ProviderImportCandidateKind,
  id: Schema.String,
  label: Schema.String,
  /** The driver of a provider instance, or the kind of a usage limit source. */
  driver: Schema.String,
  status: ProviderImportCandidateStatus,
  secretsFound: Schema.Array(Schema.String),
  secretsMissing: Schema.Array(Schema.String),
});
export type ProviderImportCandidate = typeof ProviderImportCandidate.Type;

export const ProviderImportPreview = Schema.Struct({
  directory: Schema.String,
  candidates: Schema.Array(ProviderImportCandidate),
});
export type ProviderImportPreview = typeof ProviderImportPreview.Type;

export const ProviderImportApplyInput = Schema.Struct({
  directory: Schema.optionalKey(ProviderImportDirectory),
  providerInstanceIds: Schema.Array(Schema.String).check(Schema.isMaxLength(256)),
  usageLimitSourceIds: Schema.Array(Schema.String).check(Schema.isMaxLength(256)),
});
export type ProviderImportApplyInput = typeof ProviderImportApplyInput.Type;

export const ProviderImportOutcome = Schema.Literals(["imported", "skipped", "failed"]);
export type ProviderImportOutcome = typeof ProviderImportOutcome.Type;

export const ProviderImportFailureReason = Schema.Literals(["policy", "write"]);
export type ProviderImportFailureReason = typeof ProviderImportFailureReason.Type;

export const ProviderImportResult = Schema.Struct({
  kind: ProviderImportCandidateKind,
  id: Schema.String,
  label: Schema.String,
  outcome: ProviderImportOutcome,
  /** The status that skipped the candidate, or the one it imported with. */
  status: ProviderImportCandidateStatus,
  failure: Schema.optionalKey(ProviderImportFailureReason),
  secretsMissing: Schema.Array(Schema.String),
});
export type ProviderImportResult = typeof ProviderImportResult.Type;

export const ProviderImportApplyResult = Schema.Struct({
  directory: Schema.String,
  results: Schema.Array(ProviderImportResult),
});
export type ProviderImportApplyResult = typeof ProviderImportApplyResult.Type;

export const ProviderImportErrorReason = Schema.Literals([
  "invalidDirectory",
  "sameDirectory",
  "settingsNotFound",
  "settingsUnreadable",
]);
export type ProviderImportErrorReason = typeof ProviderImportErrorReason.Type;

/** The message names the directory and the reason only. It never holds a setting or a secret. */
export class ProviderImportError extends Schema.TaggedError<ProviderImportError>()(
  "ProviderImportError",
  {
    reason: ProviderImportErrorReason,
    directory: Schema.String,
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "invalidDirectory":
        return `The import directory must be an absolute path: ${this.directory}.`;
      case "sameDirectory":
        return `The import directory is the data directory of this server: ${this.directory}.`;
      case "settingsNotFound":
        return `No settings.json in ${this.directory}.`;
      case "settingsUnreadable":
        return `Could not read settings.json in ${this.directory}.`;
    }
  }
}
