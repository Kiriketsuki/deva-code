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
  readonly seen: Environment;
  readonly entries: ReadonlyArray<ProviderEnvironmentEntry>;
  /** Variables changed here that another client deleted meanwhile. */
  readonly dropped: ReadonlyArray<string>;
}

const savedEntry = (
  saved: ProviderInstanceEnvironmentVariable,
  id?: string,
): ProviderEnvironmentEntry => ({ row: makeEnvironmentDraftRow(saved, id), saved });

export const seedProviderEnvironmentEdit = (environment: Environment): ProviderEnvironmentEdit => ({
  seen: environment,
  entries: environment.map((variable) => savedEntry(variable)),
  dropped: [],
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

/** Moves an entry's changes onto the variable's newest saved state. */
function rebaseEntry(
  { row, saved, removed }: ProviderEnvironmentEntry,
  latest: ProviderInstanceEnvironmentVariable,
): ProviderEnvironmentEntry {
  const next = savedEntry(latest, row.id);
  if (removed) return { ...next, removed };
  if (saved === undefined) return next;
  const typed =
    !environmentValuesEqual(row.value, saved.value) ||
    (saved.valueRedacted === true && row.valueRedacted !== true);
  // Without a typed value there is nothing to store under a new name or in plain text.
  if (!typed && (latest.valueRedacted === true || typeof latest.value !== "string")) return next;
  const patch = {
    ...(row.name !== saved.name ? { name: row.name } : {}),
    ...(row.sensitive !== saved.sensitive ? { sensitive: row.sensitive } : {}),
    ...(typed ? { value: row.value } : {}),
  };
  return Object.keys(patch).length === 0
    ? next
    : { ...next, row: patchEnvironmentDraftRow(next.row, patch) };
}

/** Carries the pending changes over to the environment another client saved meanwhile. */
export function reconcileProviderEnvironmentEdit(
  edit: ProviderEnvironmentEdit,
  environment: Environment,
): ProviderEnvironmentEdit {
  if (edit.seen === environment || providerEnvironmentsEqual(edit.seen, environment)) return edit;
  const unclaimed = edit.entries.filter((entry) => entry.saved !== undefined);
  const merged = environment.map((variable) => {
    const sameName = (entry: ProviderEnvironmentEntry) => entry.saved?.name === variable.name;
    const exact = unclaimed.findIndex(
      (entry) => sameName(entry) && environmentVariablesEqual(entry.saved!, variable),
    );
    const match = exact < 0 ? unclaimed.findIndex(sameName) : exact;
    const [entry] = match < 0 ? [] : unclaimed.splice(match, 1);
    return entry === undefined ? savedEntry(variable) : rebaseEntry(entry, variable);
  });
  const lost = unclaimed.filter((entry) => !entry.removed && isEntryChanged(entry));
  return {
    seen: environment,
    entries: [...merged, ...edit.entries.filter((entry) => entry.saved === undefined)],
    dropped: [...new Set([...edit.dropped, ...lost.map((entry) => entry.saved!.name)])],
  };
}

export type EnvironmentNameIssue = "missing" | "invalid" | "tooLong" | "managed" | "duplicate";

/**
 * What is wrong with each new or renamed row, by row id. The server accepts two variables of one
 * name but keeps one secret for both, so a new collision is an issue and an existing one is not.
 */
export function providerEnvironmentEditIssues(
  edit: ProviderEnvironmentEdit,
  managedNames: ReadonlySet<string>,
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
            : managedNames.has(name)
              ? "managed"
              : kept.some((other) => other.row.id !== row.id && other.row.name.trim() === name)
                ? "duplicate"
                : undefined;
    if (issue !== undefined) issues.set(row.id, issue);
  }
  return issues;
}

/** Sensitive text typed here must not come back in an error, such as one quoting the request. */
export const maskEnvironmentDraftSecrets = (
  edit: ProviderEnvironmentEdit,
  message: string,
): string =>
  edit.entries.reduce(
    (text, { row }) =>
      row.sensitive && typeof row.value === "string" && row.value !== ""
        ? text.replaceAll(row.value, MASK)
        : text,
    message,
  );

export type ProviderEnvironmentSavePlan =
  | { readonly kind: "save"; readonly mutation: ProviderInstanceMutation }
  /** Another client deleted a variable changed here; `edit` shows it before anything is saved. */
  | { readonly kind: "changed"; readonly edit: ProviderEnvironmentEdit }
  | { readonly kind: "invalid"; readonly edit: ProviderEnvironmentEdit }
  | { readonly kind: "managed"; readonly reason: string }
  /** The instance no longer exists. */
  | { readonly kind: "missing" };

/** An upsert replaces the whole instance, so this builds it from the newest saved settings. */
export function planProviderEnvironmentSave(input: {
  readonly providerInstances: ProviderInstanceConfigMap;
  readonly policy: ManagedPolicySummary | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly edit: ProviderEnvironmentEdit;
}): ProviderEnvironmentSavePlan {
  const { instanceId, driver, policy } = input;
  const configured = Object.hasOwn(input.providerInstances, instanceId)
    ? input.providerInstances[instanceId]
    : undefined;
  if (configured === undefined && instanceId !== defaultInstanceIdForDriver(driver)) {
    return { kind: "missing" };
  }
  const instance = configured ?? { driver };
  if (instance.driver !== driver) return { kind: "missing" };
  const locks = providerEnvironmentLocks(policy, instanceId, driver);
  if (locks?.wholeEnvironment) return { kind: "managed", reason: locks.reason };
  const edit = reconcileProviderEnvironmentEdit(input.edit, instance.environment ?? []);
  if (edit.dropped.length > input.edit.dropped.length) return { kind: "changed", edit };
  const pinned = locks?.environmentNames ?? new Set<string>();
  if (providerEnvironmentEditIssues(edit, pinned).size > 0) return { kind: "invalid", edit };
  const environment = edit.entries.flatMap((entry) => {
    if (entry.saved !== undefined && (pinned.has(entry.saved.name) || !isEntryChanged(entry))) {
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

/** What the policy pins of an instance's variables, counting a policy that locks the instance itself. */
export function providerEnvironmentLocks(
  policy: ManagedPolicySummary | undefined,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  resolve?: Parameters<typeof managedInstanceLocks>[2],
) {
  const locks = managedInstanceLocks(policy, driver, resolve);
  const path = `providerInstances.${instanceId}`;
  if (policy === undefined || !isManagedSettingPath(policy, path)) return locks;
  return {
    environmentNames: locks?.environmentNames ?? new Set<string>(),
    wholeEnvironment: true,
    reason: managedByOrganization(policy, resolve),
  };
}
