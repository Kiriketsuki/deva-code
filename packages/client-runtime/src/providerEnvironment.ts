import {
  defaultInstanceIdForDriver,
  isManagedSettingPath,
  type ManagedPolicySummary,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  type ProviderInstanceMutation,
  type ExecutionEnvironmentPlatform,
} from "@deva/contracts";

import { managedByOrganization, managedInstanceLocks } from "./managedInstanceLocks.ts";
import { reconcileRowsDraft, type RowsDraft, seedRowsDraft } from "./rowsDraft.ts";

type Environment = ReadonlyArray<ProviderInstanceEnvironmentVariable>;

const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const ENVIRONMENT_VARIABLE_NAME_MAX_CHARS = 128;
const DRAFT_ROW_ID_PREFIX = "provider-env-";
const MASK = "\u2022\u2022\u2022\u2022\u2022\u2022";

let environmentVariableDraftId = 0;
let savedEnvironmentVariableRowId = 0;

export type EnvironmentDraftRow = {
  readonly id: string;
  readonly name: string;
  readonly value: ProviderInstanceEnvironmentVariable["value"];
  readonly sensitive: boolean;
  readonly valueRedacted?: boolean;
};

type EnvironmentDraftPatch = Partial<Omit<EnvironmentDraftRow, "id">>;

export function newEnvironmentDraftRow(): EnvironmentDraftRow {
  return {
    id: `${DRAFT_ROW_ID_PREFIX}${environmentVariableDraftId++}`,
    name: "",
    value: "",
    sensitive: true,
  };
}

function makeEnvironmentDraftRow(
  variable: ProviderInstanceEnvironmentVariable,
  id = `saved-env-${savedEnvironmentVariableRowId++}`,
): EnvironmentDraftRow {
  return {
    id,
    name: variable.name,
    value: variable.value,
    sensitive: variable.sensitive,
    ...(variable.valueRedacted !== undefined ? { valueRedacted: variable.valueRedacted } : {}),
  };
}

/** A blank row is skipped; any other row with a bad name, or a saved secret with no name, holds back every edit. */
export function environmentRowBlocksPublish(row: EnvironmentDraftRow): boolean {
  const name = row.name.trim();
  if (ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)) return false;
  return (
    name.length > 0 || row.value !== "" || row.sensitive !== true || row.valueRedacted === true
  );
}

/** The variables the rows stand for, or undefined while a row holds back the edit. */
export function publishedEnvironment(
  rows: ReadonlyArray<EnvironmentDraftRow>,
): Environment | undefined {
  if (rows.some(environmentRowBlocksPublish)) return undefined;
  return rows.flatMap(({ id: _id, ...row }) => {
    const name = row.name.trim();
    return ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name) ? [{ ...row, name }] : [];
  });
}

/** A typed value is no longer the stored secret, so it clears the row's redaction. */
export function patchEnvironmentDraftRow(
  row: EnvironmentDraftRow,
  patch: EnvironmentDraftPatch,
): EnvironmentDraftRow {
  return { ...row, ...patch, ...(patch.value !== undefined ? { valueRedacted: false } : {}) };
}

export function environmentRowSensitiveToggle(row: EnvironmentDraftRow): EnvironmentDraftPatch {
  const sensitive = !row.sensitive;
  if (!sensitive) return { sensitive, valueRedacted: false };
  return row.valueRedacted === undefined
    ? { sensitive }
    : { sensitive, valueRedacted: row.valueRedacted };
}

// A reseed gives each variable the id of the next unclaimed row with its current name, so another
// tab's edit neither remounts a row mid-typing nor hands its typed value to another variable.
function toEnvironmentDraftRows(
  environment: Environment,
  previousRows: ReadonlyArray<EnvironmentDraftRow> = [],
) {
  const unclaimed = [...previousRows];
  return environment.map((variable) => {
    const match = unclaimed.findIndex((row) => row.name === variable.name);
    const [previous] = match < 0 ? [] : unclaimed.splice(match, 1);
    return makeEnvironmentDraftRow(variable, previous?.id);
  });
}

function environmentValuesEqual(
  left: ProviderInstanceEnvironmentVariable["value"],
  right: ProviderInstanceEnvironmentVariable["value"],
): boolean {
  if (typeof left === "string" || typeof right === "string") return left === right;
  return left.provider === right.provider && left.reference === right.reference;
}

function environmentVariablesEqual(
  left: ProviderInstanceEnvironmentVariable,
  right: ProviderInstanceEnvironmentVariable,
): boolean {
  return (
    left.name === right.name &&
    environmentValuesEqual(left.value, right.value) &&
    left.sensitive === right.sensitive &&
    left.valueRedacted === right.valueRedacted
  );
}

function providerEnvironmentsEqual(left: Environment, right: Environment): boolean {
  return (
    left.length === right.length &&
    left.every((variable, index) => environmentVariablesEqual(variable, right[index]!))
  );
}

export type EnvironmentRowsDraft = RowsDraft<Environment, EnvironmentDraftRow>;

export const seedEnvironmentRowsDraft = (environment: Environment): EnvironmentRowsDraft =>
  seedRowsDraft(environment, toEnvironmentDraftRows);

/** For an editor that publishes each change: reseeds the rows when the saved environment changes. */
export function reconcileEnvironmentRowsDraft(
  stored: EnvironmentRowsDraft,
  environment: Environment,
): EnvironmentRowsDraft {
  const draft = reconcileRowsDraft(stored, environment, providerEnvironmentsEqual, (incoming) =>
    toEnvironmentDraftRows(incoming, stored.rows),
  );
  if (draft.rows === stored.rows) return draft;
  // Keep rows the server never acknowledged, even across an external reseed.
  const acknowledged = new Set(stored.seen.map((variable) => variable.name));
  const unpublished = stored.rows.filter(
    (row) =>
      row.id.startsWith(DRAFT_ROW_ID_PREFIX) &&
      !acknowledged.has(row.name) &&
      !draft.rows.some((incoming) => incoming.name === row.name),
  );
  return unpublished.length > 0 ? { ...draft, rows: [...draft.rows, ...unpublished] } : draft;
}

/** Older servers save an instance without the fields their schema lacks (e.g. `usageAccess`). */
export function providerInstanceFieldsDropped(
  sent: ProviderInstanceConfig,
  saved: ProviderInstanceConfig | undefined,
): boolean {
  if (saved === undefined) return false;
  return Object.entries(sent).some(
    ([key, value]) =>
      key !== "config" &&
      value !== undefined &&
      saved[key as keyof ProviderInstanceConfig] === undefined,
  );
}

/** `instance` with only its variables replaced. */
export function withProviderEnvironment(
  instance: ProviderInstanceConfig,
  environment: Environment,
): ProviderInstanceConfig {
  const cleaned = environment.filter((variable) => variable.name.trim().length > 0);
  const { environment: _omit, ...rest } = instance;
  return cleaned.length > 0 ? { ...rest, environment: cleaned } : rest;
}

interface ProviderEnvironmentEntry {
  readonly row: EnvironmentDraftRow;
  /** The variable as the server last sent it; absent on a row this editor added. */
  readonly saved?: ProviderInstanceEnvironmentVariable;
  readonly removed?: boolean;
}

/** The pending changes of an editor with an explicit save, kept apart from the saved variables. */
export interface ProviderEnvironmentEdit {
  /** The instance's driver when the edit began: a typed secret must not reach another provider. */
  readonly driver: ProviderDriverKind;
  /** The saved variables that `entries` were made from. */
  readonly seen: Environment;
  readonly entries: ReadonlyArray<ProviderEnvironmentEntry>;
  /** Variables changed both here and by another client. Nothing is saved while there are any. */
  readonly conflicts: ReadonlyArray<string>;
}

const savedEntry = (
  saved: ProviderInstanceEnvironmentVariable,
  id?: string,
): ProviderEnvironmentEntry => ({ row: makeEnvironmentDraftRow(saved, id), saved });

export const seedProviderEnvironmentEdit = (
  environment: Environment,
  driver: ProviderDriverKind,
): ProviderEnvironmentEdit => ({
  driver,
  seen: environment,
  entries: environment.map((variable) => savedEntry(variable)),
  conflicts: [],
});

const isEntryChanged = ({ row, saved, removed }: ProviderEnvironmentEntry) =>
  removed === true ||
  saved === undefined ||
  row.name !== saved.name ||
  row.sensitive !== saved.sensitive ||
  (row.valueRedacted === true) !== (saved.valueRedacted === true) ||
  !environmentValuesEqual(row.value, saved.value);

const isBlankRow = (row: EnvironmentDraftRow) =>
  row.name.trim() === "" && !environmentRowBlocksPublish(row);

export const hasProviderEnvironmentChanges = (edit: ProviderEnvironmentEdit): boolean =>
  edit.entries.some(
    (entry) => isEntryChanged(entry) && !(entry.saved === undefined && isBlankRow(entry.row)),
  );

export const addProviderEnvironmentEntry = (
  edit: ProviderEnvironmentEdit,
): ProviderEnvironmentEdit => ({
  ...edit,
  entries: [...edit.entries, { row: newEnvironmentDraftRow() }],
});

export const removeProviderEnvironmentEntry = (
  edit: ProviderEnvironmentEdit,
  id: string,
): ProviderEnvironmentEdit => ({
  ...edit,
  entries: edit.entries.flatMap((entry) => {
    if (entry.row.id !== id) return [entry];
    return entry.saved === undefined ? [] : [{ ...savedEntry(entry.saved, id), removed: true }];
  }),
});

function updateEntry(
  edit: ProviderEnvironmentEdit,
  id: string,
  update: (entry: ProviderEnvironmentEntry) => ProviderEnvironmentEntry,
): ProviderEnvironmentEdit {
  return {
    ...edit,
    entries: edit.entries.map((entry) => (entry.row.id === id ? update(entry) : entry)),
  };
}

/**
 * Applies typed text. The stored secret is keyed by name, so its row ignores a new name until a
 * value is typed, and clearing that value brings the saved secret back instead of erasing it.
 */
export const updateProviderEnvironmentEntry = (
  edit: ProviderEnvironmentEdit,
  id: string,
  patch: { readonly name?: string; readonly value?: string },
): ProviderEnvironmentEdit =>
  updateEntry(edit, id, (entry) => {
    const { saved, row } = entry;
    if (
      patch.value === "" &&
      saved !== undefined &&
      (saved.valueRedacted === true || typeof saved.value !== "string")
    ) {
      return savedEntry(saved, id);
    }
    if (row.valueRedacted === true && patch.value === undefined) return entry;
    return { ...entry, row: patchEnvironmentDraftRow(row, patch) };
  });

export const toggleProviderEnvironmentEntrySensitive = (
  edit: ProviderEnvironmentEdit,
  id: string,
): ProviderEnvironmentEdit =>
  updateEntry(edit, id, (entry) =>
    entry.row.valueRedacted === true || typeof entry.row.value !== "string"
      ? entry
      : {
          ...entry,
          row: patchEnvironmentDraftRow(entry.row, environmentRowSensitiveToggle(entry.row)),
        },
  );

/**
 * Puts the entries on the newest saved variables. An entry changed here stays only while the saved
 * variables of its name are the same as before, and then keeps its position among them. Nothing
 * combines two edits of one variable: that could show a typed secret, or save it on the wrong row.
 */
function mergeProviderEnvironmentEdit(
  edit: ProviderEnvironmentEdit,
  latest: Environment,
  sameName: ProviderEnvironmentRules["sameName"],
) {
  const groupOf = (environment: Environment, name: string) =>
    environment.filter((variable) => variable.name === name);
  const isUnchanged = (name: string) =>
    providerEnvironmentsEqual(groupOf(edit.seen, name), groupOf(latest, name));
  const isReplacedHere = (name: string) =>
    edit.entries.some(
      ({ row, saved, removed }) =>
        !removed && row.name !== saved?.name && sameName(row.name.trim(), name),
    );
  const saved = edit.entries.flatMap((entry) =>
    entry.saved === undefined ? [] : [{ entry, name: entry.saved.name }],
  );
  const lost = saved.filter(({ entry, name }) => isEntryChanged(entry) && !isUnchanged(name));
  const conflicts = lost.flatMap(({ entry, name }) =>
    // Both clients deleted it, and nothing here takes its place.
    entry.removed && groupOf(latest, name).length === 0 && !isReplacedHere(name) ? [] : [name],
  );
  const available = saved.filter((candidate) => !lost.includes(candidate));
  const merged = latest.map((variable) => {
    const match = available.findIndex((candidate) => candidate.name === variable.name);
    const [previous] = match < 0 ? [] : available.splice(match, 1);
    return previous !== undefined && isEntryChanged(previous.entry)
      ? previous.entry
      : savedEntry(variable, previous?.entry.row.id);
  });
  return {
    entries: [...merged, ...edit.entries.filter((entry) => entry.saved === undefined)],
    conflicts: [...new Set(conflicts)],
  };
}

/** Follows what another client saved meanwhile, or keeps the edit as it is and names the conflicts. */
export function reconcileProviderEnvironmentEdit(
  edit: ProviderEnvironmentEdit,
  latest: Environment,
  sameName: ProviderEnvironmentRules["sameName"],
): ProviderEnvironmentEdit {
  if (edit.seen === latest || providerEnvironmentsEqual(edit.seen, latest)) {
    return edit.conflicts.length === 0 ? edit : { ...edit, conflicts: [] };
  }
  const { entries, conflicts } = mergeProviderEnvironmentEdit(edit, latest, sameName);
  if (conflicts.length === 0) return { ...edit, seen: latest, entries, conflicts };
  return conflicts.join() === edit.conflicts.join() ? edit : { ...edit, conflicts };
}

/**
 * Resolves the conflicts: drops the changes made here to those variables and keeps the others. A row
 * that was added or renamed to one of those names goes too, or a save would undo the other client.
 */
export function loadLatestProviderEnvironment(
  edit: ProviderEnvironmentEdit,
  latest: Environment,
  sameName: ProviderEnvironmentRules["sameName"],
): ProviderEnvironmentEdit {
  const { entries, conflicts } = mergeProviderEnvironmentEdit(edit, latest, sameName);
  return {
    ...edit,
    seen: latest,
    entries: entries.flatMap((entry) => {
      const { row, saved, removed } = entry;
      const takesConflictingName =
        !removed &&
        row.name !== saved?.name &&
        conflicts.some((name) => sameName(row.name.trim(), name));
      if (!takesConflictingName) return [entry];
      return saved === undefined ? [] : [savedEntry(saved, row.id)];
    }),
    conflicts: [],
  };
}

export interface ProviderEnvironmentRules {
  readonly wholeEnvironment: boolean;
  readonly reason: string;
  /** Whether the policy pins the variable of this name. */
  readonly pins: (name: string) => boolean;
  readonly sameName: (left: string, right: string) => boolean;
}

/** What the policy and the operating system of the instance's machine decide about its variables. */
export function providerEnvironmentRules(
  policy: ManagedPolicySummary | undefined,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  os: ExecutionEnvironmentPlatform["os"],
  resolve?: Parameters<typeof managedInstanceLocks>[2],
): ProviderEnvironmentRules {
  // Windows reads variable names without case. Elsewhere `http_proxy` and `HTTP_PROXY` differ.
  const key = (name: string) => (os === "windows" ? name.toUpperCase() : name);
  const locks = managedInstanceLocks(policy, driver, resolve);
  const pinned = new Set([...(locks?.environmentNames ?? [])].map(key));
  return {
    wholeEnvironment:
      locks?.wholeEnvironment === true ||
      isManagedSettingPath(policy, `providerInstances.${instanceId}`),
    reason: policy === undefined ? "" : managedByOrganization(policy, resolve),
    pins: (name) => pinned.has(key(name)),
    sameName: (left, right) => key(left) === key(right),
  };
}

export type EnvironmentNameIssue = "missing" | "invalid" | "tooLong" | "managed" | "duplicate";

/**
 * What is wrong with each new or renamed row, by row id. The server accepts two variables of one
 * name but keeps one secret for both, so a new collision is an issue and an existing one is not.
 */
export function providerEnvironmentEditIssues(
  edit: ProviderEnvironmentEdit,
  rules: Pick<ProviderEnvironmentRules, "pins" | "sameName">,
): ReadonlyMap<string, EnvironmentNameIssue> {
  const kept = edit.entries.filter((entry) => !entry.removed);
  const issues = new Map<string, EnvironmentNameIssue>();
  for (const { row, saved } of kept) {
    const name = row.name.trim();
    if (saved?.name === name || (saved === undefined && isBlankRow(row))) continue;
    const issue: EnvironmentNameIssue | undefined =
      name === ""
        ? "missing"
        : !ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)
          ? "invalid"
          : name.length > ENVIRONMENT_VARIABLE_NAME_MAX_CHARS
            ? "tooLong"
            : rules.pins(name)
              ? "managed"
              : kept.some(
                    (other) =>
                      other.row.id !== row.id && rules.sameName(other.row.name.trim(), name),
                  )
                ? "duplicate"
                : undefined;
    if (issue !== undefined) issues.set(row.id, issue);
  }
  return issues;
}

/** An error can quote the request, so this hides the sensitive values that the request carried. */
export function maskEnvironmentSecrets(environment: Environment, message: string): string {
  const secrets = environment.flatMap(({ value, sensitive }) =>
    sensitive && typeof value === "string" && value !== ""
      ? [value, JSON.stringify(value).slice(1, -1)]
      : [],
  );
  // A secret can contain another one, which would leave the rest of the longer one readable.
  return [...secrets]
    .sort((left, right) => right.length - left.length)
    .reduce((text, secret) => text.replaceAll(secret, MASK), message);
}

export type ProviderEnvironmentSavePlan =
  | { readonly kind: "save"; readonly mutation: ProviderInstanceMutation }
  /** Another client changed the same variables; `edit` names them. */
  | { readonly kind: "conflict"; readonly edit: ProviderEnvironmentEdit }
  | { readonly kind: "invalid"; readonly edit: ProviderEnvironmentEdit }
  | { readonly kind: "managed"; readonly reason: string }
  /** The instance no longer exists, or another driver took its id. */
  | { readonly kind: "missing" };

/** An upsert replaces the whole instance, so this builds it from the newest saved settings. */
export function planProviderEnvironmentSave(input: {
  readonly providerInstances: ProviderInstanceConfigMap;
  readonly policy: ManagedPolicySummary | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly os: ExecutionEnvironmentPlatform["os"];
  readonly edit: ProviderEnvironmentEdit;
}): ProviderEnvironmentSavePlan {
  const { instanceId } = input;
  const { driver } = input.edit;
  const configured = Object.hasOwn(input.providerInstances, instanceId)
    ? input.providerInstances[instanceId]
    : undefined;
  if (configured === undefined && instanceId !== defaultInstanceIdForDriver(driver)) {
    return { kind: "missing" };
  }
  const instance = configured ?? { driver };
  if (instance.driver !== driver) return { kind: "missing" };
  const rules = providerEnvironmentRules(input.policy, instanceId, driver, input.os);
  if (rules.wholeEnvironment) return { kind: "managed", reason: rules.reason };
  const edit = reconcileProviderEnvironmentEdit(
    input.edit,
    instance.environment ?? [],
    rules.sameName,
  );
  if (edit.conflicts.length > 0) return { kind: "conflict", edit };
  if (providerEnvironmentEditIssues(edit, rules).size > 0) return { kind: "invalid", edit };
  const environment = edit.entries.flatMap((entry) => {
    if (entry.saved !== undefined && (rules.pins(entry.saved.name) || !isEntryChanged(entry))) {
      return [entry.saved];
    }
    return entry.removed ? [] : (publishedEnvironment([entry.row]) ?? []);
  });
  return {
    kind: "save",
    mutation: {
      operation: "upsert",
      instanceId,
      instance: withProviderEnvironment(instance, environment),
    },
  };
}
