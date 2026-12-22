import {
  type ManagedPolicySummary,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  ProviderInstanceId,
} from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  addProviderEnvironmentEntry,
  type EnvironmentDraftRow,
  loadLatestProviderEnvironment as loadLatest,
  maskEnvironmentSecrets,
  planProviderEnvironmentSave,
  type ProviderEnvironmentEdit,
  providerEnvironmentEditIssues,
  providerEnvironmentRules,
  reconcileProviderEnvironmentEdit as reconcile,
  removeProviderEnvironmentEntry,
  seedProviderEnvironmentEdit as seedEdit,
  toggleProviderEnvironmentEntrySensitive,
  updateProviderEnvironmentEntry,
} from "./providerEnvironment.ts";

const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("claude_proxy");
const sameNameOn = (os: "linux" | "windows") =>
  providerEnvironmentRules(undefined, instanceId, claude, os).sameName;
const reconcileProviderEnvironmentEdit = (
  edit: ProviderEnvironmentEdit,
  latest: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
) => reconcile(edit, latest, sameNameOn("linux"));
const loadLatestProviderEnvironment = (
  edit: ProviderEnvironmentEdit,
  latest: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
) => loadLatest(edit, latest, sameNameOn("linux"));
const seedProviderEnvironmentEdit = (
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
) => seedEdit(environment, claude);
const secret = (name: string): ProviderInstanceEnvironmentVariable => ({
  name,
  value: "",
  sensitive: true,
  valueRedacted: true,
});
const plain = (name: string, value: string): ProviderInstanceEnvironmentVariable => ({
  name,
  value,
  sensitive: false,
});
const reference = {
  name: "REFERENCED",
  value: { provider: "vault", reference: "op://fake/item" },
  sensitive: true,
} as ProviderInstanceEnvironmentVariable;

const rowNamed = (edit: ProviderEnvironmentEdit, name: string): EnvironmentDraftRow =>
  edit.entries.find((entry) => !entry.removed && entry.row.name === name)!.row;

const change = (
  edit: ProviderEnvironmentEdit,
  name: string,
  patch: { readonly name?: string; readonly value?: string },
) => updateProviderEnvironmentEntry(edit, rowNamed(edit, name).id, patch);

const remove = (edit: ProviderEnvironmentEdit, name: string) =>
  removeProviderEnvironmentEntry(edit, rowNamed(edit, name).id);

function add(edit: ProviderEnvironmentEdit, name: string, value: string) {
  const added = addProviderEnvironmentEntry(edit);
  return updateProviderEnvironmentEntry(added, added.entries.at(-1)!.row.id, { name, value });
}

function plan(
  edit: ProviderEnvironmentEdit,
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  instance: Partial<ProviderInstanceConfig> = {},
) {
  return planProviderEnvironmentSave({
    providerInstances: { [instanceId]: { driver: claude, ...instance, environment } },
    policy: undefined,
    instanceId,
    os: "linux",
    edit,
  });
}

const pinning = (name: string) =>
  ({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { providers: { lockedInstanceFields: { [claude]: [`environment.${name}`] } } },
  }) as ManagedPolicySummary;

function save(
  edit: ProviderEnvironmentEdit,
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  instance: Partial<ProviderInstanceConfig> = {},
) {
  const result = plan(edit, environment, instance);
  if (result.kind !== "save" || result.mutation.operation !== "upsert") {
    throw new Error(`expected a save, got ${result.kind}`);
  }
  return result.mutation.instance;
}

describe("provider environment edit", () => {
  it("keeps an untouched secret and reference while it adds, replaces and deletes others", () => {
    const environment = [secret("KEPT"), reference, secret("REPLACED"), plain("GONE", "1")];
    let edit = seedProviderEnvironmentEdit(environment);
    edit = change(edit, "REPLACED", { value: "fake-new" });
    edit = remove(edit, "GONE");
    edit = add(edit, " ADDED ", "fake-added");
    edit = addProviderEnvironmentEntry(edit);

    expect(save(edit, environment).environment).toEqual([
      secret("KEPT"),
      reference,
      { name: "REPLACED", value: "fake-new", sensitive: true, valueRedacted: false },
      { name: "ADDED", value: "fake-added", sensitive: true, valueRedacted: false },
    ]);
  });

  it("restores the saved secret when the typed replacement is cleared", () => {
    for (const saved of [secret("TOKEN"), { ...reference, name: "TOKEN" }]) {
      let edit = seedProviderEnvironmentEdit([saved]);
      edit = change(edit, "TOKEN", { value: "f" });
      edit = change(edit, "TOKEN", { name: "RENAMED" });
      edit = change(edit, "RENAMED", { value: "" });
      expect(save(edit, [saved]).environment).toEqual([saved]);
    }
  });

  it("locks the name and the sensitive switch of a saved secret until a value is typed", () => {
    const seeded = seedProviderEnvironmentEdit([secret("TOKEN")]);
    const id = rowNamed(seeded, "TOKEN").id;
    let edit = change(seeded, "TOKEN", { name: "RENAMED" });
    edit = toggleProviderEnvironmentEntrySensitive(edit, id);
    expect(save(edit, [secret("TOKEN")]).environment).toEqual([secret("TOKEN")]);

    edit = change(edit, "TOKEN", { value: "fake-new" });
    edit = change(edit, "TOKEN", { name: "RENAMED" });
    edit = toggleProviderEnvironmentEntrySensitive(edit, id);
    expect(save(edit, [secret("TOKEN")]).environment).toEqual([
      { name: "RENAMED", value: "fake-new", sensitive: false, valueRedacted: false },
    ]);
  });

  it("reports a bad, long, managed or colliding name and accepts a blank new row", () => {
    const environment = [plain("DUP", "1"), plain("DUP", "2"), secret("TAKEN")];
    const policy = pinning("PINNED");
    const issues = (name: string, value = "fake", os: "linux" | "windows" = "linux") =>
      [
        ...providerEnvironmentEditIssues(
          add(seedProviderEnvironmentEdit(environment), name, value),
          providerEnvironmentRules(policy, instanceId, claude, os),
        ).values(),
      ].join();
    expect(issues("", "")).toBe("");
    expect(issues("")).toBe("missing");
    expect(issues("1BAD")).toBe("invalid");
    expect(issues("BAD-NAME")).toBe("invalid");
    expect(issues("A".repeat(129))).toBe("tooLong");
    expect(issues("PINNED")).toBe("managed");
    expect(issues("TAKEN")).toBe("duplicate");
    expect(issues("FINE")).toBe("");
    // Windows reads variable names without case, so the last of two variants would win there.
    expect(issues(" taken ")).toBe("");
    expect(issues("pinned")).toBe("");
    expect(issues(" taken ", "fake", "windows")).toBe("duplicate");
    expect(issues("pinned", "fake", "windows")).toBe("managed");
  });

  it("merges the edit with changes that another client made to other variables", () => {
    let edit = seedProviderEnvironmentEdit([
      plain("A", "1"),
      plain("EDITED", "1"),
      plain("MINE", "1"),
    ]);
    edit = change(edit, "EDITED", { value: "2" });
    edit = remove(edit, "MINE");
    const editedId = rowNamed(edit, "EDITED").id;
    const after = [secret("THEIRS"), plain("EDITED", "1"), plain("MINE", "1"), plain("A", "9")];

    const next = reconcileProviderEnvironmentEdit(edit, after);
    expect(next.conflicts).toEqual([]);
    expect(rowNamed(next, "EDITED")).toMatchObject({ id: editedId, value: "2" });
    expect(rowNamed(next, "A").id).toBe(rowNamed(edit, "A").id);
    expect(save(edit, after).environment).toEqual([
      secret("THEIRS"),
      { name: "EDITED", value: "2", sensitive: false, valueRedacted: false },
      plain("A", "9"),
    ]);
  });

  it.each([
    ["typed over a secret that became plain", secret("TOKEN"), [plain("TOKEN", "theirs")]],
    ["cleared a value that became secret", plain("TOKEN", "1"), [secret("TOKEN")]],
    ["changed a variable that was deleted", plain("TOKEN", "1"), []],
  ])("blocks the save after the user %s", (_case, before, after) => {
    const value = before.valueRedacted ? "fake-typed" : "";
    const edit = add(
      change(seedProviderEnvironmentEdit([before]), "TOKEN", { value }),
      "ADDED",
      "fake-added",
    );
    const next = reconcileProviderEnvironmentEdit(edit, after);
    expect(next.conflicts).toEqual(["TOKEN"]);
    expect(next.entries).toBe(edit.entries);
    expect(reconcileProviderEnvironmentEdit(next, after)).toBe(next);
    expect(plan(edit, after)).toEqual({ kind: "conflict", edit: next });

    const loaded = loadLatestProviderEnvironment(next, after);
    expect(loaded.conflicts).toEqual([]);
    expect(save(loaded, after).environment).toEqual([
      ...after,
      { name: "ADDED", value: "fake-added", sensitive: true, valueRedacted: false },
    ]);
  });

  it("clears the conflict when the other client restores the variable", () => {
    const before = [plain("TOKEN", "1")];
    const edit = change(seedProviderEnvironmentEdit(before), "TOKEN", { value: "2" });
    const next = reconcileProviderEnvironmentEdit(edit, []);
    expect(reconcileProviderEnvironmentEdit(next, before).conflicts).toEqual([]);
  });

  it("never moves a typed value to another variable of the same name", () => {
    const seeded = seedProviderEnvironmentEdit([plain("DUP", "1"), plain("DUP", "2")]);
    const second = seeded.entries[1]!.row.id;
    const edit = updateProviderEnvironmentEntry(
      toggleProviderEnvironmentEntrySensitive(seeded, second),
      second,
      { value: "fake-typed" },
    );
    const after = [plain("DUP", "2"), plain("DUP", "2")];
    expect(plan(edit, after)).toMatchObject({ kind: "conflict", edit: { conflicts: ["DUP"] } });
    expect(save(loadLatestProviderEnvironment(edit, after), after).environment).toEqual(after);
  });

  it("keeps each edit of a duplicate name by position while that name is unchanged", () => {
    const seeded = seedProviderEnvironmentEdit([
      plain("DUP", "1"),
      plain("DUP", "2"),
      plain("FREE", "1"),
    ]);
    const second = seeded.entries[1]!.row.id;
    const edit = updateProviderEnvironmentEntry(seeded, second, { value: "2x" });
    const after = [plain("FREE", "9"), plain("DUP", "1"), plain("DUP", "2")];
    const next = reconcileProviderEnvironmentEdit(edit, after);
    expect(next.conflicts).toEqual([]);
    expect(next.entries[2]!.row).toMatchObject({ id: second, value: "2x" });
    expect(save(edit, after).environment).toEqual([
      plain("FREE", "9"),
      plain("DUP", "1"),
      { ...plain("DUP", "2x"), valueRedacted: false },
    ]);
  });

  it.each([
    ["deleted", []],
    ["changed to plain text", [plain("TOKEN", "theirs")]],
  ])("drops a re-added variable on load when another client %s it", (_case, theirs) => {
    const before = [secret("TOKEN"), plain("MOVED", "1")];
    const after = [...theirs, plain("MOVED", "1")];
    const removed = remove(seedProviderEnvironmentEdit(before), "TOKEN");
    const added = { name: "OTHER", value: "fake-other", sensitive: true, valueRedacted: false };

    const readded = add(add(removed, " TOKEN ", "fake-new"), "OTHER", "fake-other");
    expect(reconcileProviderEnvironmentEdit(readded, after).conflicts).toEqual(["TOKEN"]);
    expect(save(loadLatestProviderEnvironment(readded, after), after).environment).toEqual([
      ...after,
      added,
    ]);

    const renamed = change(removed, "MOVED", { name: "TOKEN" });
    expect(reconcileProviderEnvironmentEdit(renamed, after).conflicts).toEqual(["TOKEN"]);
    expect(save(loadLatestProviderEnvironment(renamed, after), after).environment).toEqual(after);

    const lowercase = add(removed, "token", "fake-new");
    expect(reconcile(lowercase, after, sameNameOn("windows")).conflicts).toEqual(["TOKEN"]);
    expect(save(loadLatest(lowercase, after, sameNameOn("windows")), after).environment).toEqual(
      after,
    );
    expect(save(loadLatestProviderEnvironment(lowercase, after), after).environment).toEqual([
      ...after,
      { ...added, name: "token", value: "fake-new" },
    ]);
  });

  it("accepts a deletion that both clients made", () => {
    const edit = remove(
      seedProviderEnvironmentEdit([secret("TOKEN"), plain("FREE", "1")]),
      "TOKEN",
    );
    const after = [plain("FREE", "2")];
    expect(reconcileProviderEnvironmentEdit(edit, after).conflicts).toEqual([]);
    expect(save(edit, after).environment).toEqual(after);
  });

  it("keeps the rename of a reference when an unrelated variable changes", () => {
    const edit = change(seedProviderEnvironmentEdit([reference, plain("A", "1")]), "REFERENCED", {
      name: "RENAMED",
    });
    const copy = { ...reference, value: { ...(reference.value as object) } } as typeof reference;
    expect(save(edit, [copy, plain("A", "2")]).environment).toEqual([
      { ...reference, name: "RENAMED" },
      plain("A", "2"),
    ]);
  });

  it("deletes a secret and adds the same name again as one new value", () => {
    const edit = add(
      remove(seedProviderEnvironmentEdit([secret("TOKEN")]), "TOKEN"),
      "TOKEN",
      "fake",
    );
    expect(save(edit, [secret("TOKEN")]).environment).toEqual([
      { name: "TOKEN", value: "fake", sensitive: true, valueRedacted: false },
    ]);
  });
});

describe("planProviderEnvironmentSave", () => {
  it("changes only the environment and keeps the config, dots included", () => {
    const config = { homePath: "~/.fake", apiKey: "\u2022\u2022\u2022\u2022\u2022\u2022" };
    const instance = {
      displayName: "Proxy",
      enabled: false,
      usageAccess: "denied",
      config,
    } as const;
    const edit = add(seedProviderEnvironmentEdit([]), "ADDED", "fake");
    const saved = save(edit, [], instance);
    expect(saved).toEqual({
      driver: claude,
      ...instance,
      environment: [{ name: "ADDED", value: "fake", sensitive: true, valueRedacted: false }],
    });
    expect(saved.config).toBe(config);
  });

  it("creates the entry of a default instance and refuses a removed or replaced one", () => {
    const edit = add(seedProviderEnvironmentEdit([]), "ADDED", "fake");
    const planFor = (id: string, providerInstances: Record<string, ProviderInstanceConfig> = {}) =>
      planProviderEnvironmentSave({
        providerInstances,
        policy: undefined,
        instanceId: ProviderInstanceId.make(id),
        os: "linux",
        edit,
      });
    expect(planFor("claudeAgent")).toMatchObject({
      kind: "save",
      mutation: { operation: "upsert", instance: { driver: claude } },
    });
    expect(planFor(instanceId).kind).toBe("missing");
    expect(planFor(instanceId, { [instanceId]: { driver: codex } }).kind).toBe("missing");
  });

  it("never removes or changes a variable the policy pins", () => {
    const environment = [plain("PINNED", "1"), plain("FREE", "1")];
    const edit = remove(remove(seedProviderEnvironmentEdit(environment), "PINNED"), "FREE");
    const pinned = planProviderEnvironmentSave({
      providerInstances: { [instanceId]: { driver: claude, environment } },
      policy: pinning("PINNED"),
      instanceId,
      os: "linux",
      edit,
    });
    expect(pinned).toMatchObject({
      kind: "save",
      mutation: { instance: { environment: [plain("PINNED", "1")] } },
    });
  });
});

it("masks the sensitive values of a request, the longest first and as JSON", () => {
  const variable = (value: string) => ({ name: "TOKEN", value, sensitive: true });
  const mask = "\u2022\u2022\u2022\u2022\u2022\u2022";
  const environment = [variable("fake"), variable('fake-"quoted"'), plain("OPEN", "shown")];
  expect(
    maskEnvironmentSecrets(environment, 'shown fake {"value":"fake-\\"quoted\\""} fake-"quoted"'),
  ).toBe(`shown ${mask} {"value":"${mask}"} ${mask}`);
});
