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
import * as HostProcess from "@deva/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { mapSettingsSecrets, type SettingsSecret } from "../settingsSecrets.ts";
import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeInstance = Schema.decodeUnknownExit(ProviderInstanceConfig);
const decodeInstanceId = Schema.decodeUnknownExit(ProviderInstanceId);
const decodeSource = Schema.decodeUnknownExit(UsageLimitSourceConfig);
const encodeName = (value: string) => Buffer.from(value, "utf8").toString("base64url");
const decodeName = (value: string) => Buffer.from(value, "base64url").toString("utf8");
// T3 Code names secret files with base64url text, the same scheme as Deva Code.
const SECRET_NAME = /^[A-Za-z0-9_-]{1,512}$/;
const POLICY_OPERATIONS: ReadonlySet<string> = new Set([
  "write-managed-setting",
  "use-disallowed-provider",
]);

/** One entry of the source directory. `instance` and `source` hold secret values: server only. */
interface SourceEntry {
  readonly candidate: Omit<ProviderImportCandidate, "status"> & {
    readonly status?: ProviderImportCandidateStatus;
  };
  readonly instance?: ProviderInstanceConfig;
  readonly source?: UsageLimitSourceConfig;
}

interface SourceRead {
  readonly directory: string;
  readonly entries: ReadonlyArray<SourceEntry>;
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** A name for the person: the variable of an environment secret, or the field of a config secret. */
function secretLabel(secret: SettingsSecret, fieldPrefix: string, sourceKeyName: string): string {
  if (secret.environmentVariable !== undefined) return secret.environmentVariable;
  if (secret.secretName === sourceKeyName) return "managementKey";
  const rest = secret.secretName.slice(fieldPrefix.length);
  const field = rest.split("-")[0] ?? "";
  const decoded = decodeName(field);
  return /^[A-Za-z][A-Za-z0-9]*$/.test(decoded) ? decoded : "secret";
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
  const platform = yield* HostProcess.Platform;

  const sameDirectory = (a: string, b: string) =>
    platform === "win32"
      ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
      : path.resolve(a) === path.resolve(b);

  const resolveDirectory = (input: string | undefined) => {
    const raw = input ?? path.join(homeDirectory, ".t3", "userdata");
    // Only a leading `~` is expanded. Paths inside imported configs stay as they are.
    const expanded = /^~(?=$|[\\/])/.test(raw) ? path.join(homeDirectory, raw.slice(1)) : raw;
    if (!path.isAbsolute(expanded)) {
      return Effect.fail(new ProviderImportError({ reason: "invalidDirectory", directory: raw }));
    }
    const directory = path.resolve(expanded);
    return sameDirectory(directory, config.stateDir)
      ? Effect.fail(new ProviderImportError({ reason: "sameDirectory", directory }))
      : Effect.succeed(directory);
  };

  // The parse error is dropped on purpose: its text can quote the file, and the file holds secrets.
  const readSettingsFile = (directory: string) =>
    fs.readFileString(path.join(directory, "settings.json")).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderImportError({
            reason: cause.reason._tag === "NotFound" ? "settingsNotFound" : "settingsUnreadable",
            directory,
          }),
      ),
      Effect.flatMap((text) =>
        decodeJson(text).pipe(
          Effect.map(asRecord),
          Effect.mapError(
            // oxlint-disable-next-line deva/require-error-cause -- RPC wire error with no cause field; a parse error can quote secret text
            () => new ProviderImportError({ reason: "settingsUnreadable", directory }),
          ),
        ),
      ),
    );

  // A missing, empty or unreadable file all mean the same to the person: the value is not there.
  const readSecret = (directory: string, name: string) =>
    SECRET_NAME.test(name)
      ? fs.readFile(path.join(directory, "secrets", `${name}.bin`)).pipe(
          Effect.map((bytes) =>
            bytes.byteLength > 0 ? Buffer.from(bytes).toString("utf8") : undefined,
          ),
          Effect.orElseSucceed(() => undefined),
        )
      : Effect.undefined;

  /** Reads the settings file one time, and each secret file it names one time. */
  const readSource = Effect.fn("T3CodeProviderImport.readSource")(function* (
    input: string | undefined,
  ) {
    const directory = yield* resolveDirectory(input);
    const file = yield* readSettingsFile(directory);
    const entries: Array<SourceEntry> = [];
    const instances: Record<string, ProviderInstanceConfig> = {};
    const sources: Record<string, UsageLimitSourceConfig> = {};

    for (const [id, raw] of Object.entries(asRecord(file.providerInstances))) {
      const decodedId = decodeInstanceId(id);
      const decoded = decodeInstance(raw);
      const record = asRecord(raw);
      const driver = typeof record.driver === "string" ? record.driver : "";
      const label = typeof record.displayName === "string" ? record.displayName : id;
      if (Exit.isFailure(decodedId) || Exit.isFailure(decoded)) {
        entries.push({
          candidate: candidateBase("providerInstance", id, label, driver, "invalid"),
        });
        continue;
      }
      instances[id] = decoded.value;
    }
    for (const [id, raw] of Object.entries(asRecord(file.usageLimitSources))) {
      const decoded = decodeSource(raw);
      const record = asRecord(raw);
      const kind = typeof record.kind === "string" ? record.kind : "";
      const label = typeof record.label === "string" ? record.label : id;
      if (Exit.isFailure(decoded) || id.trim() === "") {
        entries.push({ candidate: candidateBase("usageLimitSource", id, label, kind, "invalid") });
        continue;
      }
      sources[id] = decoded.value;
    }

    for (const [id, instance] of Object.entries(instances)) {
      const one = withEntries({ [id]: instance }, {});
      const filled = yield* fillSecrets(directory, one, {
        fieldPrefix: `provider-config-${encodeName(id)}-${encodeName(instance.driver)}-`,
        sourceKeyName: "",
      });
      const imported = filled.settings.providerInstances[ProviderInstanceId.make(id)]!;
      entries.push({
        candidate: {
          ...candidateBase("providerInstance", id, instance.displayName ?? id, instance.driver),
          secretsFound: filled.found,
          secretsMissing: filled.missing,
        },
        instance: imported,
      });
    }
    for (const [id, source] of Object.entries(sources)) {
      const one = withEntries({}, { [id]: source });
      const filled = yield* fillSecrets(directory, one, {
        fieldPrefix: `usage-limit-source-${encodeName(id)}-`,
        sourceKeyName: `usage-limit-source-${encodeName(id)}`,
      });
      const imported = filled.settings.usageLimitSources[UsageLimitSourceId.make(id)]!;
      entries.push({
        candidate: {
          ...candidateBase("usageLimitSource", id, source.label ?? id, source.kind),
          secretsFound: filled.found,
          secretsMissing: filled.missing,
        },
        source: imported,
      });
    }
    yield* Effect.annotateCurrentSpan({ "import.entries": entries.length });
    return { directory, entries } satisfies SourceRead;
  });

  /** Puts each saved secret of `one` in place of its redaction marker, read from the source store. */
  const fillSecrets = Effect.fn("T3CodeProviderImport.fillSecrets")(function* (
    directory: string,
    one: ServerSettings,
    names: { readonly fieldPrefix: string; readonly sourceKeyName: string },
  ) {
    const wanted: Array<SettingsSecret> = [];
    mapSettingsSecrets(one, (secret) => {
      if (secret.redacted) wanted.push(secret);
      return { value: secret.value, redacted: secret.redacted };
    });
    const values = new Map<string, string>();
    const found: Array<string> = [];
    const missing: Array<string> = [];
    for (const secret of wanted) {
      const value = yield* readSecret(directory, secret.secretName);
      const label = secretLabel(secret, names.fieldPrefix, names.sourceKeyName);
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

  const statusOf = (current: ServerSettings, entry: SourceEntry): ProviderImportCandidateStatus => {
    const { candidate } = entry;
    if (candidate.status !== undefined) return candidate.status;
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
    return candidate.secretsMissing.length > 0 ? "secretMissing" : "new";
  };

  const toCandidate = (current: ServerSettings, entry: SourceEntry): ProviderImportCandidate => ({
    ...entry.candidate,
    status: statusOf(current, entry),
  });

  const preview: T3CodeProviderImport["Service"]["preview"] = Effect.fn(
    "T3CodeProviderImport.preview",
  )(function* (input) {
    const read = yield* readSource(input.directory);
    const current = yield* settings.getSettings;
    return {
      directory: read.directory,
      candidates: read.entries.map((entry) => toCandidate(current, entry)),
    };
  });

  const writeEntry = (entry: SourceEntry) =>
    entry.instance !== undefined
      ? settings.updateProviderInstance({
          operation: "create",
          instanceId: ProviderInstanceId.make(entry.candidate.id),
          instance: entry.instance,
        })
      : settings.updateSettings({
          usageLimitSources: { [UsageLimitSourceId.make(entry.candidate.id)]: entry.source! },
        });

  const importOne = Effect.fn("T3CodeProviderImport.importOne")(function* (entry: SourceEntry) {
    const current = yield* settings.getSettings;
    const candidate = toCandidate(current, entry);
    const result = {
      kind: candidate.kind,
      id: candidate.id,
      label: candidate.label,
      status: candidate.status,
      secretsMissing: candidate.secretsMissing,
    };
    if (!isImportableProviderImportStatus(candidate.status)) {
      return { ...result, outcome: "skipped" } satisfies ProviderImportResult;
    }
    // Each write is one settings save: its secrets roll back if the save fails.
    const error = yield* writeEntry(entry).pipe(
      Effect.match({ onSuccess: () => undefined, onFailure: (failure) => failure }),
    );
    if (error === undefined)
      return { ...result, outcome: "imported" } satisfies ProviderImportResult;
    if (error.operation === "create-provider-instance") {
      return { ...result, status: "exists", outcome: "skipped" } satisfies ProviderImportResult;
    }
    // The operation and ids only: the cause of a secret write can name the stored file.
    yield* Effect.logWarning("provider import write failed", {
      kind: candidate.kind,
      id: candidate.id,
      operation: error.operation,
    });
    return {
      ...result,
      outcome: "failed",
      failure: POLICY_OPERATIONS.has(error.operation) ? "policy" : "write",
    } satisfies ProviderImportResult;
  });

  const apply: T3CodeProviderImport["Service"]["apply"] = Effect.fn("T3CodeProviderImport.apply")(
    function* (input) {
      const read = yield* readSource(input.directory);
      const selected = (kind: ProviderImportCandidate["kind"], ids: ReadonlyArray<string>) =>
        [...new Set(ids)].map(
          (id) =>
            read.entries.find(
              (entry) => entry.candidate.kind === kind && entry.candidate.id === id,
            ) ?? {
              candidate: candidateBase(kind, id, id, "", "invalid"),
            },
        );
      const results = yield* Effect.forEach(
        [
          ...selected("providerInstance", input.providerInstanceIds),
          ...selected("usageLimitSource", input.usageLimitSourceIds),
        ],
        importOne,
      );
      return { directory: read.directory, results };
    },
  );

  return T3CodeProviderImport.of({ preview, apply });
});

function candidateBase(
  kind: ProviderImportCandidate["kind"],
  id: string,
  label: string,
  driver: string,
  status?: ProviderImportCandidateStatus,
): SourceEntry["candidate"] {
  return {
    kind,
    id,
    label,
    driver,
    secretsFound: [],
    secretsMissing: [],
    ...(status !== undefined ? { status } : {}),
  };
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
