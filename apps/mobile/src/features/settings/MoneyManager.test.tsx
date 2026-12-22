import {
  AuthSettingsWriteScope,
  EnvironmentId,
  type MoneyMutation,
  type MoneySummary,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, type Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => {
  const mocks = {
    summaries: new Map<string, unknown>(),
    machines: [] as { environmentId: string; environmentLabel: string; connectionState: string }[],
    writable: true,
    writeDenied: false,
    readable: true,
    version: 0,
    listeners: new Set<() => void>(),
    subscribe: (listener: () => void) => {
      mocks.listeners.add(listener);
      return () => mocks.listeners.delete(listener);
    },
    navigate: vi.fn(),
    update: vi.fn(),
  };
  return { Children: ({ children }: { children?: ReactNode }) => children, mocks };
});

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. The Money Manager parts and the shared budget rules stay real. */
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, View: Children, ScrollView: Children }));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardAvoidingView: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mocks.navigate }),
}));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    // The mocked server state is a function. The in-flight store stays the real atom.
    useAtomValue: (
      source: (() => unknown) | Atom.Atom<unknown>,
      select?: (value: unknown) => unknown,
    ) => {
      if (typeof source !== "function") return actual.useAtomValue(source, select!);
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return source();
    },
  };
});
vi.mock("../../state/workspace", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useWorkspaceEnvironments: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return mocks.machines;
    },
  };
});
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    configValueAtom: () => () => ({
      environment: { capabilities: { moneyManager: true } },
      providers: [{ instanceId: "codex", displayName: "Codex" }],
    }),
    moneySummary:
      ({ environmentId }: { environmentId: string }) =>
      () =>
        mocks.summaries.get(environmentId),
    moneyUpdate: { permissionAtom: () => () => mocks.writable },
  },
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => mocks.readable,
  useEnvironmentScopeDenied: (_id: string, scope: string) =>
    scope === AuthSettingsWriteScope ? mocks.writeDenied : !mocks.readable,
  useEnvironmentsWithScope: (targets: { environmentId: string }[]) =>
    new Set(mocks.readable ? targets.map((target) => target.environmentId) : []),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.update }));
vi.mock("../../state/entities", () => ({
  useProjects: () => [{ environmentId: "a", id: "project-1", title: "Website" }],
  useDestinationThreadShells: () => [
    { environmentId: "a", id: "owner-1", title: "Owner: Web" },
    { environmentId: "a", id: "twin-1", title: "Twin" },
    { environmentId: "a", id: "twin-2", title: "Twin" },
  ],
}));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => message,
}));

interface RowStub {
  readonly label: string;
  readonly description?: string;
  readonly detail?: string;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly onPress: () => void;
}
const { Row } = vi.hoisted(() => ({
  Row: ({ label, description, detail, selected, disabled, loading, onPress }: RowStub) => (
    <button
      aria-label={label}
      aria-checked={selected}
      disabled={disabled || loading}
      onClick={onPress}
    >
      {[label, description, detail].filter(Boolean).join(" | ")}
    </button>
  ),
}));
vi.mock("../../components/ui/Button", () => ({ Button: Row }));
vi.mock("../../components/ui/ListRow", () => ({ ListRow: Row }));
vi.mock("../../components/ui/ListChoiceRow", () => ({ ListChoiceRow: Row }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: Row }));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({ label, description, detail }: RowStub) => (
    <p>{[label, description, detail].filter(Boolean).join(" | ")}</p>
  ),
}));
vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: (props: {
    label: string;
    value: boolean;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      aria-label={props.label}
      aria-checked={props.value}
      disabled={props.disabled}
      onClick={() => props.onValueChange(!props.value)}
    />
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    accessibilityLabel: string;
    keyboardType?: string;
    value: string;
    editable?: boolean;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      data-keyboard={props.keyboardType}
      disabled={props.editable === false}
      value={props.value}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
}));

import { MoneyManagerSection } from "./MoneyManagerSection";
import type { SettingsTarget } from "./settings-environment-filter";
import { SettingsMoneyManagerRouteScreen } from "./SettingsMoneyManagerRouteScreen";
import { ThreadMoney } from "./ThreadMoney";
import { useSpendDisclosure } from "./useSpendDisclosure";

const data: MoneySummary = {
  total: 5,
  hour: 1,
  metered: true,
  unpriced: 0,
  polling: false,
  balances: [],
  rows: [{ group: "model", name: "example-model", usd: 5 }],
  statuses: [
    {
      scope: "global",
      id: "g",
      target: "global",
      period: "daily",
      limit: 5,
      spent: 5,
      thresholds: [75, 90],
      warning: 90,
      hard: true,
      blocked: true,
      override: false,
    },
  ],
};

function ThreadSpend({ metered }: { metered: boolean }) {
  const { cue, expanded, toggle } = useSpendDisclosure({ ...data, metered }, "thread");
  return (
    <button onClick={toggle}>
      {cue}
      {expanded ? data.rows[0]?.name : null}
    </button>
  );
}
it("closes a thread breakdown on subscriptions and keeps the cap warning", async () => {
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () => root.render(<ThreadSpend metered />));
    expect(element.textContent).not.toContain("example-model");
    await act(async () => element.querySelector("button")?.click());
    expect(element.textContent).toContain("example-model");
    await act(async () => root.render(<ThreadSpend metered={false} />));
    expect(element.textContent).toBe("blocked");
  } finally {
    await act(async () => root.unmount());
  }
});

const environmentId = EnvironmentId.make("a");
const calm: MoneySummary = {
  ...data,
  statuses: [],
  rows: [
    { group: "provider", name: "codex", usd: 4 },
    { group: "project", name: "project-1", usd: 3 },
    { group: "owner", name: "owner-1", usd: 2 },
    { group: "thread", name: "thread-unknown", usd: 1 },
  ],
};
const success = (value: MoneySummary) => AsyncResult.success(value);
const machine = (id: string, connectionState = "connected") => ({
  environmentId: id,
  environmentLabel: `Machine ${id.toUpperCase()}`,
  connectionState,
});
const target = (id: string, label: string) =>
  ({
    environmentId: EnvironmentId.make(id),
    label,
    serverConfig: { environment: { capabilities: { moneyManager: true } } },
  }) as SettingsTarget;

let root: Root;
let container: HTMLDivElement;
let registry: AtomRegistry.AtomRegistry;
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const press = (label: string) => act(async () => button(label)!.click());
const type = (label: string, value: string) =>
  act(async () => {
    const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const render = (node: ReactNode) =>
  act(async () => root.render(<RegistryContext value={registry}>{node}</RegistryContext>));
const renderMachine = (id = "a") =>
  render(
    <SettingsMoneyManagerRouteScreen
      route={{ params: { environmentId: EnvironmentId.make(id) } }}
    />,
  );
/** A live update from the server or the connection, without a new render from above. */
const live = (change: () => void) =>
  act(async () => {
    change();
    mocks.version += 1;
    for (const listener of mocks.listeners) listener();
  });
const field = (label: string) =>
  container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  registry = AtomRegistry.make();
  mocks.summaries = new Map([["a", success(calm)]]);
  mocks.machines = [machine("a"), machine("b")];
  mocks.writable = true;
  mocks.writeDenied = false;
  mocks.readable = true;
  mocks.navigate.mockReset();
  mocks.update.mockReset();
  mocks.update.mockResolvedValue({ _tag: "Success" });
});
afterEach(() => {
  act(() => root.unmount());
  registry.dispose();
  container.remove();
});

describe("settings rows", () => {
  it("shows one row per machine with its budget state and opens that machine", async () => {
    const [budget] = data.statuses;
    mocks.summaries = new Map<string, unknown>([
      ["a", success(calm)],
      ["b", success({ ...calm, statuses: [{ ...budget!, blocked: false }] })],
      ["c", success({ ...calm, statuses: [budget!] })],
      ["d", AsyncResult.fail("down")],
    ]);
    await render(
      <MoneyManagerSection
        targets={[target("a", "A"), target("b", "B"), target("c", "C"), target("d", "D")]}
      />,
    );
    expect([...container.querySelectorAll("button")].map((row) => row.textContent)).toEqual([
      "A | Total $5.00 · Last hour $1.00",
      "B | Budget near its limit\nTotal $5.00 · Last hour $1.00",
      "C | Budget exhausted\nTotal $5.00 · Last hour $1.00",
      "D | Spend unavailable",
    ]);
    await press("B");
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("SettingsMoneyManager", {
      environmentId: "b",
    });
  });

  it("hides the section from a session that cannot read spend", async () => {
    mocks.readable = false;
    await render(<MoneyManagerSection targets={[target("a", "A")]} />);
    expect(container.textContent).toBe("");
  });
});

describe("machine screen", () => {
  it.each([
    ["Global", null, "global", "global"],
    ["Provider", "Codex", "provider", "codex"],
    ["Project", "Website", "project", "project-1"],
    ["Owner", "Owner: Web", "owner", "owner-1"],
    ["Thread", "thread-unknown", "thread", "thread-unknown"],
  ])("saves a %s budget for the picked target", async (label, name, scope, id) => {
    await renderMachine();
    expect(button("Save budget")).toBeNull();
    await press("Add budget");
    await press(label);
    if (name) await press(name);
    await press("Hard cap");
    await type("Limit in USD", "7.5");
    await press("Save budget");
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
      environmentId: "a",
      input: {
        type: "save",
        budget: expect.objectContaining({
          scope,
          target: id,
          period: "monthly",
          limit: 7.5,
          thresholds: [75, 90],
          hard: true,
        }),
      } satisfies MoneyMutation,
    });
    expect(button("Save budget")).toBeNull();
  });

  it("takes a typed ID and drops a target when the scope changes", async () => {
    await renderMachine();
    await press("Add budget");
    await press("Provider");
    await press("Codex");
    await press("Project");
    await type("Limit in USD", "5");
    await press("Save budget");
    expect(container.textContent).toContain("Select a target.");
    // The marked field can be off screen, so the reason is also beside Save.
    expect(container.textContent).toContain("Complete the marked fields to save.");
    await press("Enter an ID");
    await type("Target ID", "project-9");
    await press("Save budget");
    expect(mocks.update).toHaveBeenCalledOnce();
    expect(mocks.update.mock.calls[0]![0].input.budget.target).toBe("project-9");
  });

  it("explains invalid values and keeps the form after a failed save", async () => {
    await renderMachine();
    await press("Add budget");
    expect(container.querySelector('input[aria-label="Limit in USD"]')).toHaveProperty(
      "dataset.keyboard",
      "decimal-pad",
    );
    await type("Warning percentages", "75,900");
    await press("Save budget");
    expect(container.textContent).toContain("Enter an amount above 0");
    expect(container.textContent).toContain("Enter percentages from 1 to 100");
    expect(mocks.update).not.toHaveBeenCalled();

    mocks.update.mockResolvedValue({ _tag: "Failure" });
    await type("Warning percentages", "75");
    await type("Limit in USD", "5");
    await press("Save budget");
    expect(container.textContent).toContain("Could not update money settings.");
    expect(button("Save budget")).not.toBeNull();
  });

  it("keeps the budget and balance actions, and hides them from a read-only session", async () => {
    mocks.summaries.set(
      "a",
      success({ ...data, unpriced: 2, balances: [{ name: "deepseek", usd: null }] }),
    );
    await renderMachine();
    await press("Check balances");
    await press("Add $5 this period");
    await press("Remove budget");
    expect(mocks.update.mock.calls.map(([call]) => call.input)).toEqual([
      { type: "poll", enabled: true },
      { type: "topUp", id: "g", amount: 5 },
      { type: "remove", id: "g" },
    ]);

    mocks.writable = false;
    await render(null);
    await renderMachine();
    expect(container.textContent).toContain("Global · Daily");
    expect(container.textContent).toContain("deepseek | Unavailable");
    expect([...container.querySelectorAll("button")].map((row) => row.textContent)).toEqual([
      "Show breakdown",
    ]);
  });
});

describe("machine screen reviews", () => {
  it("tells two targets with the same title apart on the budget cards and in the breakdown", async () => {
    const [budget] = data.statuses;
    mocks.summaries.set(
      "a",
      success({
        ...calm,
        rows: [
          { group: "thread", name: "twin-1", usd: 1 },
          { group: "thread", name: "twin-2", usd: 1 },
        ],
        statuses: ["twin-1", "twin-2"].map((id) => ({
          ...budget!,
          id,
          scope: "thread" as const,
          target: id,
        })),
      }),
    );
    await renderMachine();
    await press("Show breakdown");
    const rows = [...container.querySelectorAll("p")].map((row) => row.textContent);
    for (const id of ["twin-1", "twin-2"]) {
      expect(rows.filter((row) => row.includes(`Twin\n${id}`))).toHaveLength(1);
      expect(rows.filter((row) => row.startsWith(`Twin | Thread\n${id}`))).toHaveLength(1);
    }
  });

  it("keeps a typed ID in view when the first matching row arrives", async () => {
    mocks.summaries.set("a", success({ ...calm, rows: [] }));
    await renderMachine();
    await press("Add budget");
    await press("Project");
    await type("Target ID", "proj");
    await live(() => mocks.summaries.set("a", success(calm)));
    expect(field("Target ID")?.value).toBe("proj");
    expect(button("Website")?.getAttribute("aria-checked")).toBe("false");
    expect(button("Enter an ID")?.getAttribute("aria-checked")).toBe("true");
  });

  it("shows a picked target as an ID when its row disappears", async () => {
    await renderMachine();
    await press("Add budget");
    await press("Project");
    expect(field("Target ID")).toBeNull();
    await live(() => mocks.summaries.set("a", success({ ...calm, rows: [] })));
    expect(field("Target ID")).toBeNull();
    await live(() => mocks.summaries.set("a", success(calm)));
    await press("Website");
    await live(() => mocks.summaries.set("a", success({ ...calm, rows: [] })));
    expect(field("Target ID")?.value).toBe("project-1");
    await type("Limit in USD", "5");
    await press("Save budget");
    expect(mocks.update.mock.calls[0]![0].input.budget.target).toBe("project-1");
  });

  it("locks the whole form during a save and sends one command", async () => {
    const reply = Promise.withResolvers<{ _tag: string }>();
    mocks.update.mockReturnValue(reply.promise);
    await renderMachine();
    await press("Add budget");
    await press("Project");
    await press("Enter an ID");
    await type("Target ID", "project-9");
    await type("Limit in USD", "5");
    const save = button("Save budget")!;
    await act(async () => {
      save.click();
      save.click();
    });
    const controls = [
      "Global",
      "Website",
      "Enter an ID",
      "Monthly",
      "Hard cap",
      "Save budget",
      "Cancel",
    ];
    for (const label of controls) expect(button(label)?.disabled, label).toBe(true);
    for (const label of ["Target ID", "Limit in USD", "Warning percentages"])
      expect(field(label)?.disabled, label).toBe(true);
    expect(mocks.update).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain("Could not update money settings.");

    await act(async () => reply.resolve({ _tag: "Failure" }));
    for (const label of controls) expect(button(label)?.disabled, label).toBe(false);
    expect(field("Target ID")?.value).toBe("project-9");
    expect(field("Limit in USD")?.value).toBe("5");
    expect(container.textContent).toContain("Could not update money settings.");

    await press("Cancel");
    expect(container.textContent).not.toContain("Could not update money settings.");
    await press("Add budget");
    expect(container.textContent).not.toContain("Could not update money settings.");
  });

  it("marks the last data as stale offline, stops writes and keeps the draft", async () => {
    mocks.summaries.set("a", success(data));
    await renderMachine();
    await press("Add budget");
    await type("Limit in USD", "5");
    await live(() => {
      mocks.machines = [machine("a", "reconnecting")];
      mocks.writable = false;
    });
    expect(container.textContent).toContain("Not connected to Machine A.");
    expect(container.textContent).toContain("Total | $5.00");
    expect(button("Save budget")?.disabled).toBe(true);
    expect(container.textContent).toContain("Reconnect to save this budget.");
    await live(() => {
      mocks.writable = true;
    });
    for (const label of ["Check balances", "Add $5 this period", "Remove budget"])
      expect(button(label)?.disabled, label).toBe(true);

    await live(() => {
      mocks.machines = [machine("a")];
    });
    expect(container.textContent).not.toContain("Not connected");
    expect(field("Limit in USD")?.value).toBe("5");
    await press("Save budget");
    expect(mocks.update).toHaveBeenCalledOnce();
  });

  it("shows no spend for a machine that this device no longer has", async () => {
    await renderMachine();
    await live(() => {
      mocks.machines = [];
    });
    expect(container.textContent).toBe("Spend unavailable");
  });

  it("sends a shared budget ID to the machine on screen only", async () => {
    mocks.summaries = new Map([
      ["a", success(data)],
      ["b", success(data)],
    ]);
    mocks.update.mockResolvedValue({ _tag: "Failure" });
    await renderMachine("a");
    await press("Remove budget");
    expect(container.textContent).toContain("Could not update money settings.");
    await renderMachine("b");
    expect(container.textContent).not.toContain("Could not update money settings.");
    await press("Remove budget");
    expect(mocks.update.mock.calls.map(([call]) => call)).toEqual([
      { environmentId: "a", input: { type: "remove", id: "g" } },
      { environmentId: "b", input: { type: "remove", id: "g" } },
    ]);
  });
});

const Machine = ({ id = "a" }: { id?: string }) => (
  <SettingsMoneyManagerRouteScreen route={{ params: { environmentId: EnvironmentId.make(id) } }} />
);
const BUSY = "Another change is still running on this machine.";
const FAILED = "Could not update money settings.";

describe("overlapping views", () => {
  const hold = () => {
    const reply = Promise.withResolvers<unknown>();
    mocks.update.mockReturnValueOnce(reply.promise);
    return (result: unknown) => act(async () => reply.resolve(result));
  };
  const sent = () => mocks.update.mock.calls.map(([call]) => call.input.type);
  const draft = async (limit: string) => {
    await press("Add budget");
    await type("Limit in USD", limit);
  };

  it("sends no second command from a later mount until the first one ends", async () => {
    mocks.summaries.set("a", success(data));
    const reply = hold();
    await renderMachine();
    await draft("8");
    await press("Save budget");

    await render(null);
    await renderMachine();
    expect(button("Remove budget")?.disabled).toBe(true);
    await press("Remove budget");

    await render(null);
    await renderMachine();
    await draft("8");
    expect(container.textContent).toContain(BUSY);
    expect(button("Save budget")?.disabled).toBe(true);
    await press("Save budget");
    expect(sent()).toEqual(["save"]);

    await reply({ _tag: "Success" });
    expect(field("Limit in USD")?.value).toBe("8");
    expect(container.textContent).not.toContain(BUSY);
    await press("Save budget");
    expect(sent()).toEqual(["save", "save"]);
    expect(field("Limit in USD")).toBeNull();
  });

  it("shows a failure only in the mount that sent the command", async () => {
    mocks.summaries.set("a", success(data));
    const reply = hold();
    await renderMachine();
    await press("Remove budget");
    await render(null);
    await renderMachine();
    await draft("8");
    await reply({ _tag: "Failure" });
    expect(container.textContent).not.toContain(FAILED);
    expect(field("Limit in USD")?.value).toBe("8");
    expect(button("Save budget")?.disabled).toBe(false);
  });

  it("sends one top-up for the same tap on two mounts", async () => {
    mocks.summaries.set("a", success(data));
    const reply = hold();
    await render([<Machine key="1" />, <Machine key="2" />]);
    const topUps = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Add $5 this period"]',
    );
    expect(topUps).toHaveLength(2);
    await act(async () => topUps.forEach((topUp) => topUp.click()));
    expect(sent()).toEqual(["topUp"]);
    expect([...topUps].map((topUp) => topUp.disabled)).toEqual([true, true]);
    await reply({ _tag: "Success" });
    expect([...topUps].map((topUp) => topUp.disabled)).toEqual([false, false]);
  });

  it.each([
    ["Remove budget", "Allow one human turn"],
    ["Allow one human turn", "Remove budget"],
  ])("lets %s block %s on one machine, but not on another", async (first, second) => {
    mocks.summaries = new Map([
      ["a", success(data)],
      ["b", success(data)],
    ]);
    const reply = hold();
    const views = (machineId: string) => (
      <>
        <Machine id={machineId} />
        <ThreadMoney environmentId={environmentId} threadId="thread-1" />
      </>
    );
    await render(views("a"));
    await press(first);
    expect(button(second)?.disabled).toBe(true);
    await press(second);
    expect(mocks.update).toHaveBeenCalledOnce();
    await reply({ _tag: "Success" });
    expect(button(second)?.disabled).toBe(false);

    const other = hold();
    await render(views("b"));
    await press(first);
    expect(button(second)?.disabled).toBe(false);
    await press(second);
    expect(mocks.update).toHaveBeenCalledTimes(3);
    await other({ _tag: "Success" });
  });

  it.each([
    ["a success", { _tag: "Success" }],
    ["a failure", AsyncResult.fail("refused")],
    ["an interrupt", AsyncResult.failure(Cause.interrupt())],
    ["a lost connection", AsyncResult.fail(new Error("SocketCloseError"))],
  ])("frees the machine after %s", async (_name, result) => {
    mocks.summaries.set("a", success(data));
    const reply = hold();
    await renderMachine();
    await press("Remove budget");
    await render(null);
    await reply(result);
    await renderMachine();
    expect(button("Remove budget")?.disabled).toBe(false);
    await press("Remove budget");
    expect(sent()).toEqual(["remove", "remove"]);
  });

  it("names the reason why the form cannot save", async () => {
    await renderMachine();
    await press("Add budget");
    const reasons = {
      offline: "Reconnect to save this budget.",
      readOnly: "This session cannot change budgets.",
      unknown: "The app cannot check your access now.",
      unavailable: "Spend is not available, so you cannot save this budget now.",
    };
    const shown = () =>
      Object.entries(reasons)
        .filter(([, text]) => container.textContent!.includes(text))
        .map(([reason]) => reason);
    expect(shown()).toEqual([]);
    await live(() => {
      mocks.writable = false;
    });
    expect(shown()).toEqual(["unknown"]);
    await live(() => {
      mocks.writeDenied = true;
    });
    expect(shown()).toEqual(["readOnly"]);
    await live(() => {
      mocks.machines = [machine("a", "offline")];
    });
    expect(shown()).toEqual(["offline"]);
    await live(() => {
      mocks.machines = [machine("a")];
      mocks.writable = true;
      mocks.writeDenied = false;
      mocks.summaries.set(
        "a",
        AsyncResult.fail("down", { previousSuccess: Option.some(success(calm)) }),
      );
    });
    expect(shown()).toEqual(["unavailable"]);
    expect(button("Save budget")?.disabled).toBe(true);
  });
});

describe("thread view", () => {
  it("stays hidden without a cue and offers the override when a budget blocks", async () => {
    mocks.summaries.set("a", success({ ...calm, metered: false }));
    const view = () => render(<ThreadMoney environmentId={environmentId} threadId="thread-1" />);
    await view();
    expect(container.textContent).toBe("");

    mocks.summaries.set("a", success({ ...data, waitingForBudget: true }));
    await render(null);
    await view();
    expect(container.textContent).toContain("Budget exhausted");
    expect(container.textContent).toContain("Waiting for budget");
    await press("Allow one human turn");
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
      environmentId: "a",
      input: { type: "override", threadId: "thread-1", id: "g", enabled: true },
    });
    expect(container.textContent).not.toContain("example-model");
    await press("$5.00");
    expect(container.textContent).toContain("example-model");
  });
});
