import { EnvironmentId, type MoneyMutation, type MoneySummary } from "@deva/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    summaries: new Map<string, unknown>(),
    writable: true,
    readable: true,
    navigate: vi.fn(),
    update: vi.fn(),
  },
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. The Money Manager parts and the shared budget rules stay real. */
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, View: Children, ScrollView: Children }));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardAvoidingView: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mocks.navigate }),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: (read: () => unknown) => read() }));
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
  useEnvironmentsWithScope: (targets: { environmentId: string }[]) =>
    new Set(mocks.readable ? targets.map((target) => target.environmentId) : []),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.update }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: [{ environmentId: "a", label: "Machine A" }] }),
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [{ environmentId: "a", id: "project-1", title: "Website" }],
  useDestinationThreadShells: () => [{ environmentId: "a", id: "owner-1", title: "Owner: Web" }],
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
  readonly onPress: () => void;
}
const { Row } = vi.hoisted(() => ({
  Row: ({ label, description, detail, selected, disabled, onPress }: RowStub) => (
    <button aria-label={label} aria-checked={selected} disabled={disabled} onClick={onPress}>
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
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      aria-label={props.label}
      aria-checked={props.value}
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
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      data-keyboard={props.keyboardType}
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
const success = (value: MoneySummary) => ({ _tag: "Success", value });
const target = (id: string, label: string) =>
  ({
    environmentId: EnvironmentId.make(id),
    label,
    serverConfig: { environment: { capabilities: { moneyManager: true } } },
  }) as SettingsTarget;

let root: Root;
let container: HTMLDivElement;
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const press = (label: string) => act(async () => button(label)!.click());
const type = (label: string, value: string) =>
  act(async () => {
    const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const render = (node: ReactNode) => act(async () => root.render(node));
const renderMachine = () =>
  render(<SettingsMoneyManagerRouteScreen route={{ params: { environmentId } }} />);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.summaries = new Map([["a", success(calm)]]);
  mocks.writable = true;
  mocks.readable = true;
  mocks.navigate.mockReset();
  mocks.update.mockReset();
  mocks.update.mockResolvedValue({ _tag: "Success" });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("settings rows", () => {
  it("shows one row per machine with its budget state and opens that machine", async () => {
    const [budget] = data.statuses;
    mocks.summaries = new Map<string, unknown>([
      ["a", success(calm)],
      ["b", success({ ...calm, statuses: [{ ...budget!, blocked: false }] })],
      ["c", success({ ...calm, statuses: [budget!] })],
      ["d", { _tag: "Failure" }],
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
