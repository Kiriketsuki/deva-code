import * as NodeOS from "node:os";

import {
  DEFAULT_SERVER_SETTINGS,
  isImportableProviderImportStatus,
  ProviderImportError,
  ProviderInstanceConfig,
  ProviderInstanceId,
  type ServerSettingsError,
  UsageLimitSourceConfig,
  UsageLimitSourceId,
  type ProviderImportApplyInput,
  type ProviderImportApplyResult,
  type ProviderImportCandidate,
  type ProviderImportCandidateStatus,
  type ProviderImportPreview,
  type ProviderImportPreviewInput,
  type ProviderImportResult,
  type ServerSettings,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  findImportSlotCollision,
  mapSettingsSecrets,
  type SettingsSecret,
  slotStems,
} from "../settingsSecrets.ts";
import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";
import {
  MAX_ENTRIES_PER_KIND,
  MAX_SLOT_NAME_CHARS,
  openSourceFiles,
  type SecretFiles,
  type SlotClaim,
} from "./T3CodeImportFiles.ts";
import { hasDuplicateRows, isAllowedSourceId, isReservedId } from "./T3CodeImportIds.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeInstance = Schema.decodeUnknownExit(ProviderInstanceConfig);
const decodeInstanceId = Schema.decodeUnknownExit(ProviderInstanceId);
const decodeSource = Schema.decodeUnknownExit(UsageLimitSourceConfig);
const encodeName = (value: string) => Buffer.from(value, "utf8").toString("base64url");
const decodeName = (value: string) => Buffer.from(value, "base64url").toString("utf8");
const POLICY_OPERATIONS: ReadonlySet<string> = new Set([
  "write-managed-setting",
  "use-disallowed-provider",
]);
/** Write failures that mean another entry holds the id or a secret slot: the import skips them. */
const EXISTS_OPERATIONS: ReadonlySet<string> = new Set([
  "create-provider-instance",
  "create-usage-limit-source",
  "secret-slot-collision",
]);

/**
 * One entry of the source directory. `one` holds the entry alone, with each saved secret still a
 * redaction marker. Secret values load only on apply, and only for a selected entry.
 */
interface SourceEntry {
  readonly candidate: Omit<ProviderImportCandidate, "status" | "secretsFound" | "secretsMissing">;
  readonly invalid: boolean;
  /** The key of the slot claims of this entry. An entry outside the source has none, and reads nothing. */
  readonly owner: string;
  /** The entry alone. Present only when the id and the config decode, so a write cannot throw. */
  readonly one?: ServerSettings;
  readonly instanceId?: ProviderInstanceId;
  readonly sourceId?: UsageLimitSourceId;
  readonly names: { readonly fieldPrefix: string; readonly sourceKeyName: string };
}

interface SecretCheck {
  readonly found: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<string>;
}

const NO_SECRETS: SecretCheck = { found: [], missing: [] };
const NO_NAMES: SourceEntry["names"] = { fieldPrefix: "", sourceKeyName: "" };

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** A name for the person: the variable of an environment secret, or the field of a config secret. */
function secretLabel(secret: SettingsSecret, names: SourceEntry["names"]): string {
  if (secret.environmentVariable !== undefined) return secret.environmentVariable;
  if (secret.secretName === names.sourceKeyName) return "managementKey";
  const rest = secret.secretName.slice(names.fieldPrefix.length);
  const field = rest.split("-")[0] ?? "";
  const decoded = decodeName(field);
  return /^[A-Za-z][A-Za-z0-9]*$/.test(decoded) ? decoded : "secret";
}

/**
 * Marks each restored variable sensitive. The schema defaults `sensitive` to false apart from
 * `valueRedacted`, and a plain row would put the restored secret in the settings file.
 */
function withSensitiveRestores(instance: ProviderInstanceConfig): ProviderInstanceConfig {
  if (instance.environment === undefined) return instance;
  return {
    ...instance,
    environment: instance.environment.map((variable) =>
      variable.valueRedacted === true && typeof variable.value === "string"
        ? { ...variable, sensitive: true }
        : variable,
    ),
  };
}

/** The saved secrets of `one`: each one a redaction marker in the source settings. */
function savedSecrets(one: ServerSettings): ReadonlyArray<SettingsSecret> {
  const wanted: Array<SettingsSecret> = [];
  mapSettingsSecrets(one, (secret) => {
    if (secret.redacted) wanted.push(secret);
    return { value: secret.value, redacted: secret.redacted };
  });
  return wanted;
}

export class T3CodeProviderImport extends Context.Service<
  T3CodeProviderImport,
  {
    readonly preview: (
      input: ProviderImportPreviewInput,
    ) => Effect.Effect<ProviderImportPreview, ProviderImportError | ServerSettingsError>;
    readonly apply: (
      input: ProviderImportApplyInput,
    ) => Effect.Effect<ProviderImportApplyResult, ProviderImportError | ServerSettingsError>;
  }
>()("deva/provider/T3CodeProviderImport") {}

export const make = Effect.fn("T3CodeProviderImport.make")(function* (
  keptDrivers: ReadonlySet<string>,
  homeDirectory: string = NodeOS.homedir(),
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettingsService;

  const openSource = () =>
    openSourceFiles({
      homeDirectory,
      guarded: [config.stateDir, config.secretsDir],
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  /** Reads the settings file one time, and parses each entry. It reads no secret file. */
  const readSource = Effect.fn("T3CodeProviderImport.readSource")(function* () {
    const files = yield* openSource();
    const text = yield* files.readSettings;
    const file = yield* decodeJson(text).pipe(
      Effect.map(asRecord),
      Effect.mapError(
        // oxlint-disable-next-line deva/require-error-cause -- RPC wire error with no cause field; a parse error can quote secret text
        () => new ProviderImportError({ reason: "settingsUnreadable", directory: files.directory }),
      ),
    );
    const rawInstances = Object.entries(asRecord(file.providerInstances));
    const rawSources = Object.entries(asRecord(file.usageLimitSources));
    if (rawInstances.length > MAX_ENTRIES_PER_KIND || rawSources.length > MAX_ENTRIES_PER_KIND) {
      return yield* new ProviderImportError({
        reason: "settingsUnreadable",
        directory: files.directory,
      });
    }
    const entries: Array<SourceEntry> = [];
    const claims: Array<SlotClaim> = [];
    /**
     * Claims the slot stems of one raw id, before any decode of its entry, and returns the id
     * encoded that one time. A stem longer than a slot name needs no claim, because no file holds
     * a slot of it. Undefined then: the entry is refused, with at most its shorter stems claimed.
     */
    const claim = (
      owner: string,
      id: string,
      stemsOf: ReadonlyArray<(encodedId: string) => string>,
    ) => {
      // Base64url text is never shorter than its input: a longer id is refused without encoding.
      if (id.length > MAX_SLOT_NAME_CHARS) return undefined;
      const encodedId = encodeName(id);
      const stems = stemsOf.map((stemOf) => stemOf(encodedId));
      const fitting = stems.filter((stem) => stem.length <= MAX_SLOT_NAME_CHARS);
      for (const stem of fitting) claims.push({ owner, stem });
      return fitting.length === stems.length ? encodedId : undefined;
    };
    for (const [index, [id, raw]] of rawInstances.entries()) {
      const record = asRecord(raw);
      const driver = typeof record.driver === "string" ? record.driver : "";
      const label = typeof record.displayName === "string" ? record.displayName : id;
      const owner = `providerInstance#${index}`;
      const refused: SourceEntry = {
        candidate: candidateBase("providerInstance", id, label, driver),
        invalid: true,
        owner,
        names: NO_NAMES,
      };
      const encodedId = claim(owner, id, [slotStems.providerEnvironment, slotStems.providerConfig]);
      if (encodedId === undefined) {
        entries.push(refused);
        continue;
      }
      const decodedId = decodeInstanceId(id);
      const decoded = decodeInstance(raw);
      // The id must decode to the identical key: a trimmed or changed id would name another slot.
      if (
        Exit.isFailure(decodedId) ||
        decodedId.value !== id ||
        isReservedId(id) ||
        Exit.isFailure(decoded) ||
        hasDuplicateRows(decoded.value)
      ) {
        entries.push(refused);
        continue;
      }
      const instance = withSensitiveRestores(decoded.value);
      entries.push({
        candidate: candidateBase(
          "providerInstance",
          id,
          instance.displayName ?? id,
          instance.driver,
        ),
        invalid: false,
        owner,
        one: withEntries({ [id]: instance }, {}),
        instanceId: decodedId.value,
        names: {
          fieldPrefix: `${slotStems.providerConfig(encodedId)}-${encodeName(instance.driver)}-`,
          sourceKeyName: "",
        },
      });
    }
    for (const [index, [id, raw]] of rawSources.entries()) {
      const record = asRecord(raw);
      const kind = typeof record.kind === "string" ? record.kind : "";
      const label = typeof record.label === "string" ? record.label : id;
      const owner = `usageLimitSource#${index}`;
      const encodedId = claim(owner, id, [slotStems.usageLimitSource]);
      const decoded = encodedId === undefined ? undefined : decodeSource(raw);
      if (
        encodedId === undefined ||
        decoded === undefined ||
        Exit.isFailure(decoded) ||
        !isAllowedSourceId(id)
      ) {
        entries.push({
          candidate: candidateBase("usageLimitSource", id, label, kind),
          invalid: true,
          owner,
          names: NO_NAMES,
        });
        continue;
      }
      const sourceKeyName = slotStems.usageLimitSource(encodedId);
      entries.push({
        candidate: candidateBase(
          "usageLimitSource",
          id,
          decoded.value.label ?? id,
          decoded.value.kind,
        ),
        invalid: false,
        owner,
        one: withEntries({}, { [id]: decoded.value }),
        sourceId: UsageLimitSourceId.make(id),
        names: { fieldPrefix: `${sourceKeyName}-`, sourceKeyName },
      });
    }
    yield* Effect.annotateCurrentSpan({ "import.entries": entries.length });
    const secrets = yield* files.openSecrets(claims);
    return { files, entries, secrets };
  });

  /** Checks that each saved secret of `entry` exists. It reads no secret content. */
  const checkSecrets = Effect.fn("T3CodeProviderImport.checkSecrets")(function* (
    entry: SourceEntry,
    source: SecretFiles,
  ) {
    if (entry.one === undefined) return NO_SECRETS;
    const found: Array<string> = [];
    const missing: Array<string> = [];
    for (const secret of savedSecrets(entry.one)) {
      const label = secretLabel(secret, entry.names);
      ((yield* source.hasSecret(entry.owner, secret.secretName)) ? found : missing).push(label);
    }
    return { found, missing } satisfies SecretCheck;
  });

  /** Puts each saved secret of `entry` in place of its redaction marker, read from the source. */
  const fillSecrets = Effect.fn("T3CodeProviderImport.fillSecrets")(function* (
    entry: SourceEntry,
    one: ServerSettings,
    source: SecretFiles,
  ) {
    const values = new Map<string, string>();
    const found: Array<string> = [];
    const missing: Array<string> = [];
    for (const secret of savedSecrets(one)) {
      const value = yield* source.readSecret(entry.owner, secret.secretName);
      const label = secretLabel(secret, entry.names);
      if (value === undefined) {
        missing.push(label);
      } else {
        values.set(secret.secretName, value);
        found.push(label);
      }
    }
    const filled = mapSettingsSecrets(one, (secret) => {
      if (!secret.redacted) return { value: secret.value, redacted: false };
      return { value: values.get(secret.secretName) ?? "", redacted: false };
    });
    return { settings: filled, found, missing };
  });

  const statusOf = (
    current: ServerSettings,
    entry: SourceEntry,
    secrets: SecretCheck,
  ): ProviderImportCandidateStatus => {
    const { candidate } = entry;
    if (entry.invalid) return "invalid";
    if (candidate.kind === "providerInstance") {
      if (!keptDrivers.has(candidate.driver)) return "driverNotKept";
      // A built-in default instance has the driver kind as id, and exists without a settings entry.
      if (
        keptDrivers.has(candidate.id) ||
        Object.hasOwn(current.providerInstances, candidate.id) ||
        Object.hasOwn(current.textGenerators, candidate.id)
      ) {
        return "exists";
      }
    } else if (Object.hasOwn(current.usageLimitSources, candidate.id)) {
      return "exists";
    }
    if (entry.one !== undefined && findImportSlotCollision(current, entry.one) !== undefined) {
      return "exists";
    }
    return secrets.missing.length > 0 ? "secretMissing" : "new";
  };

  const preview: T3CodeProviderImport["Service"]["preview"] = Effect.fn(
    "T3CodeProviderImport.preview",
  )(function* () {
    const { files, entries, secrets: source } = yield* readSource();
    const current = yield* settings.getSettings;
    const candidates = yield* Effect.forEach(entries, (entry) =>
      checkSecrets(entry, source).pipe(
        Effect.map((secrets): ProviderImportCandidate => ({
          ...entry.candidate,
          status: statusOf(current, entry, secrets),
          secretsFound: secrets.found,
          secretsMissing: secrets.missing,
        })),
      ),
    );
    return { directory: files.directory, candidates };
  });

  /** Writes with the ids readSource decoded. readSource sets one of them for each valid entry. */
  const writeEntry = (entry: SourceEntry, filled: ServerSettings) => {
    const { instanceId, sourceId } = entry;
    const instance = instanceId === undefined ? undefined : filled.providerInstances[instanceId];
    if (instanceId !== undefined && instance !== undefined) {
      return settings.importProviderInstance(instanceId, instance);
    }
    const source = sourceId === undefined ? undefined : filled.usageLimitSources[sourceId];
    return sourceId !== undefined && source !== undefined
      ? settings.createUsageLimitSource(sourceId, source)
      : Effect.die("provider import entry without a decoded id");
  };

  const importOne = Effect.fn("T3CodeProviderImport.importOne")(function* (
    entry: SourceEntry,
    source: SecretFiles,
  ) {
    const current = yield* settings.getSettings;
    const before = statusOf(current, entry, NO_SECRETS);
    const result = {
      kind: entry.candidate.kind,
      id: entry.candidate.id,
      label: entry.candidate.label,
    };
    if (!isImportableProviderImportStatus(before) || entry.one === undefined) {
      return {
        ...result,
        status: before,
        secretsMissing: [],
        outcome: "skipped",
      } satisfies ProviderImportResult;
    }
    // Only now, for a selected entry that can import, the secret files load.
    const filled = yield* fillSecrets(entry, entry.one, source);
    const status: ProviderImportCandidateStatus =
      filled.missing.length > 0 ? "secretMissing" : "new";
    const written = { ...result, status, secretsMissing: filled.missing };
    // Each write is one settings save under the write lock: its secrets roll back if the save fails.
    const error = yield* writeEntry(entry, filled.settings).pipe(
      Effect.match({ onSuccess: () => undefined, onFailure: (failure) => failure }),
    );
    if (error === undefined) {
      return { ...written, outcome: "imported" } satisfies ProviderImportResult;
    }
    if (EXISTS_OPERATIONS.has(error.operation)) {
      return { ...written, status: "exists", outcome: "skipped" } satisfies ProviderImportResult;
    }
    // The operation and ids only: the cause of a secret write can name the stored file.
    yield* Effect.logWarning("provider import write failed", {
      kind: entry.candidate.kind,
      id: entry.candidate.id,
      operation: error.operation,
    });
    return {
      ...written,
      outcome: "failed",
      failure: POLICY_OPERATIONS.has(error.operation) ? "policy" : "write",
    } satisfies ProviderImportResult;
  });

  const apply: T3CodeProviderImport["Service"]["apply"] = Effect.fn("T3CodeProviderImport.apply")(
    function* (input) {
      const { files, entries, secrets } = yield* readSource();
      const selected = (kind: ProviderImportCandidate["kind"], ids: ReadonlyArray<string>) =>
        [...new Set(ids)].map(
          (id): SourceEntry =>
            entries.find((entry) => entry.candidate.kind === kind && entry.candidate.id === id) ?? {
              candidate: candidateBase(kind, id, id, ""),
              invalid: true,
              owner: "",
              names: NO_NAMES,
            },
        );
      const results = yield* Effect.forEach(
        [
          ...selected("providerInstance", input.providerInstanceIds),
          ...selected("usageLimitSource", input.usageLimitSourceIds),
        ],
        (entry) => importOne(entry, secrets),
      );
      return { directory: files.directory, results };
    },
  );

  return T3CodeProviderImport.of({ preview, apply });
});

function candidateBase(
  kind: ProviderImportCandidate["kind"],
  id: string,
  label: string,
  driver: string,
): SourceEntry["candidate"] {
  return { kind, id, label, driver };
}

function withEntries(
  providerInstances: Record<string, ProviderInstanceConfig>,
  usageLimitSources: Record<string, UsageLimitSourceConfig>,
): ServerSettings {
  return {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: providerInstances as ServerSettings["providerInstances"],
    usageLimitSources: usageLimitSources as ServerSettings["usageLimitSources"],
  };
}

export const keptDriverKinds = (): ReadonlySet<string> =>
  new Set(BUILT_IN_DRIVERS.map((driver) => driver.driverKind as string));

export const layer = Layer.effect(T3CodeProviderImport, make(keptDriverKinds()));
