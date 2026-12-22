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
  maskEnvironmentDraftSecrets,
  planProviderEnvironmentSave,
  type ProviderEnvironmentEdit,
  providerEnvironmentEditIssues,
  reconcileProviderEnvironmentEdit,
  removeProviderEnvironmentEntry,
  seedProviderEnvironmentEdit,
  toggleProviderEnvironmentEntrySensitive,
  updateProviderEnvironmentEntry,
} from "./providerEnvironment.ts";

const claude = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claude_proxy");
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

function save(
  edit: ProviderEnvironmentEdit,
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  instance: Partial<ProviderInstanceConfig> = {},
) {
  const plan = planProviderEnvironmentSave({
    providerInstances: { [instanceId]: { driver: claude, ...instance, environment } },
    policy: undefined,
    instanceId,
    driver: claude,
    edit,
  });
  if (plan.kind !== "save" || plan.mutation.operation !== "upsert") {
    throw new Error(`expected a save, got ${plan.kind}`);
  }
  return plan.mutation.instance;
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
    const issues = (name: string, value = "fake") =>
      [
        ...providerEnvironmentEditIssues(
          add(seedProviderEnvironmentEdit(environment), name, value),
          new Set(["PINNED"]),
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
  });

  it("merges the edit into what another client saved meanwhile", () => {
    const before = [plain("EDITED", "1"), plain("DROPPED", "1"), plain("MINE", "1")];
    let edit = seedProviderEnvironmentEdit(before);
    edit = change(edit, "EDITED", { value: "2" });
    edit = remove(edit, "MINE");
    const after = [secret("THEIRS"), plain("EDITED", "9"), plain("MINE", "3")];

    expect(save(edit, after).environment).toEqual([
      secret("THEIRS"),
      { name: "EDITED", value: "2", sensitive: false, valueRedacted: false },
    ]);
  });

  it("does not carry a rename or a plain switch onto a value that became secret", () => {
    let edit = seedProviderEnvironmentEdit([plain("TOKEN", "1")]);
    const id = rowNamed(edit, "TOKEN").id;
    edit = change(edit, "TOKEN", { name: "RENAMED" });
    expect(save(edit, [secret("TOKEN")]).environment).toEqual([secret("TOKEN")]);

    edit = seedProviderEnvironmentEdit([{ ...plain("TOKEN", ""), sensitive: true }]);
    edit = toggleProviderEnvironmentEntrySensitive(edit, rowNamed(edit, "TOKEN").id);
    expect(save(edit, [secret("TOKEN")]).environment).toEqual([secret("TOKEN")]);
    expect(id).not.toBe("");
  });

  it("stops the save and names a changed variable that another client deleted", () => {
    const edit = change(seedProviderEnvironmentEdit([plain("GONE", "1")]), "GONE", { value: "2" });
    const plan = planProviderEnvironmentSave({
      providerInstances: { [instanceId]: { driver: claude } },
      policy: undefined,
      instanceId,
      driver: claude,
      edit,
    });
    expect(plan.kind).toBe("changed");
    if (plan.kind !== "changed") return;
    expect(plan.edit.dropped).toEqual(["GONE"]);
    expect(save(plan.edit, []).environment).toBeUndefined();
  });

  it("keeps the row ids and typed text when settings change under the editor", () => {
    const seeded = seedProviderEnvironmentEdit([plain("A", "1"), plain("B", "2")]);
    const edit = change(seeded, "B", { value: "2x" });
    const next = reconcileProviderEnvironmentEdit(edit, [plain("NEW", "0"), plain("B", "2")]);
    expect(rowNamed(next, "B")).toEqual(rowNamed(edit, "B"));
    expect(next.dropped).toEqual([]);
    expect(reconcileProviderEnvironmentEdit(edit, [plain("A", "1"), plain("B", "2")])).toBe(edit);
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

  it("creates the entry of a default instance and refuses to recreate a removed one", () => {
    const edit = add(seedProviderEnvironmentEdit([]), "ADDED", "fake");
    const plan = (id: ProviderInstanceId) =>
      planProviderEnvironmentSave({
        providerInstances: {},
        policy: undefined,
        instanceId: id,
        driver: claude,
        edit,
      });
    expect(plan(ProviderInstanceId.make("claudeAgent"))).toMatchObject({
      kind: "save",
      mutation: { operation: "upsert", instance: { driver: claude } },
    });
    expect(plan(instanceId).kind).toBe("missing");
  });

  it("never removes or changes a variable the policy pins", () => {
    const environment = [plain("PINNED", "1"), plain("FREE", "1")];
    const policy = {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { providers: { lockedInstanceFields: { [claude]: ["environment.PINNED"] } } },
    } as ManagedPolicySummary;
    const edit = remove(remove(seedProviderEnvironmentEdit(environment), "PINNED"), "FREE");
    const plan = planProviderEnvironmentSave({
      providerInstances: { [instanceId]: { driver: claude, environment } },
      policy,
      instanceId,
      driver: claude,
      edit,
    });
    expect(plan).toMatchObject({
      kind: "save",
      mutation: { instance: { environment: [plain("PINNED", "1")] } },
    });
  });
});

it("masks typed secrets in an error text", () => {
  const edit = add(seedProviderEnvironmentEdit([plain("OPEN", "shown")]), "TOKEN", "fake-typed");
  expect(maskEnvironmentDraftSecrets(edit, "Expected shown, got fake-typed")).toBe(
    "Expected shown, got \u2022\u2022\u2022\u2022\u2022\u2022",
  );
});
