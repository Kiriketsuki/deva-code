import { EnvironmentId, SourceControlProviderKind } from "@deva/contracts";
import type {
  RepositoryAccountFix,
  RepositoryReadError,
} from "@deva/client-runtime/repository-read-errors";
import { GTProvider } from "gt-react-native";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

/* oxlint-disable deva/no-mock-soup-in-tests -- Native views need DOM stand-ins in jsdom. The account-fix state and copy stay real. */
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: () => null,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
    loading,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    loading?: boolean;
  }) => (
    <button type="button" disabled={Boolean(disabled || loading)} onClick={onPress}>
      {label}
    </button>
  ),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { RepositoryReadErrors } from "./RepositoryReadErrors";

const office = EnvironmentId.make("office");
const labels = new Map<string, string>([["office", "Office"]]);
const unreadable = (repository: string): RepositoryReadError => ({
  environmentId: office,
  projectTitle: repository,
  message: `${repository} could not be read.`,
  provider: SourceControlProviderKind.make("github"),
  host: "github.com",
  repository,
  reason: "not-found",
  account: "personal",
});

let node: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
});

afterEach(async () => {
  await act(async () => root.unmount());
  node.remove();
  vi.unstubAllGlobals();
});

const buttonNamed = (label: string) =>
  [...node.querySelectorAll("button")].find((element) => element.textContent?.trim() === label);

it("finds the right account on the phone, keeps Undo after errors clear, and restores on Undo", async () => {
  const onChanged = vi.fn();
  const restoreAccountRule = vi.fn(async () => true);
  const findAccount = vi.fn(async () => ({
    status: "saved" as const,
    account: "work",
    undo: {
      owner: "sample-org",
      ownerRule: { previous: null, applied: "work" },
      removedRepositoryAccounts: {},
    },
  }));
  const accountFix: RepositoryAccountFix = {
    canFind: () => true,
    findAccount,
    restoreAccountRule,
    onChanged,
  };

  await act(async () => {
    root.render(
      <GTProvider>
        <RepositoryReadErrors
          errors={[unreadable("sample-org/app-1")]}
          environmentLabels={labels}
          accountFix={accountFix}
        />
      </GTProvider>,
    );
  });

  const findButton = buttonNamed("Find the right account");
  expect(findButton).toBeDefined();
  await act(async () => {
    findButton!.click();
  });

  expect(node.textContent).toContain("Using work for sample-org on Office.");
  expect(onChanged).toHaveBeenCalledWith(office);

  // List refreshes and clears the error; Undo stays visible.
  await act(async () => {
    root.render(
      <GTProvider>
        <RepositoryReadErrors errors={[]} environmentLabels={labels} accountFix={accountFix} />
      </GTProvider>,
    );
  });
  expect(node.textContent).toContain("Using work for sample-org on Office.");
  const undoButton = buttonNamed("Undo");
  expect(undoButton).toBeDefined();

  await act(async () => {
    undoButton!.click();
  });
  expect(restoreAccountRule).toHaveBeenCalledTimes(1);
});

it("asks before replacing an existing rule and hides the button on older servers", async () => {
  const findAccount = vi
    .fn<RepositoryAccountFix["findAccount"]>()
    .mockResolvedValueOnce({
      status: "existing-rule",
      account: "work",
      existingOwnerAccount: "personal",
      existingRepositoryAccounts: {},
    })
    .mockResolvedValueOnce({
      status: "not-found",
    });
  const older = EnvironmentId.make("older");
  const allLabels = new Map<string, string>([
    ["office", "Office"],
    ["older", "Laptop"],
  ]);
  const accountFix: RepositoryAccountFix = {
    canFind: (id) => id === office,
    findAccount,
    restoreAccountRule: async () => true,
  };

  await act(async () => {
    root.render(
      <GTProvider>
        <RepositoryReadErrors
          errors={[
            unreadable("sample-org/app-1"),
            { ...unreadable("other-org/app-1"), environmentId: older },
          ]}
          environmentLabels={allLabels}
          accountFix={accountFix}
        />
      </GTProvider>,
    );
  });

  const buttons = [...node.querySelectorAll("button")].filter(
    (element) => element.textContent?.trim() === "Find the right account",
  );
  expect(buttons).toHaveLength(1);

  await act(async () => {
    buttons[0]!.click();
  });
  expect(node.textContent).toContain("Use work instead of personal for sample-org?");
  expect(buttonNamed("Use work")).toBeDefined();
});

it("shows remaining unreadable repos after refresh finishes without offering a second Find while Undo is active", async () => {
  const accountFix: RepositoryAccountFix = {
    canFind: () => true,
    findAccount: vi.fn(async () => ({
      status: "saved" as const,
      account: "work",
      undo: {
        owner: "sample-org",
        ownerRule: { previous: null, applied: "work" },
        removedRepositoryAccounts: {},
      },
    })),
    restoreAccountRule: vi.fn(async () => true),
  };

  await act(async () => {
    root.render(
      <GTProvider>
        <RepositoryReadErrors
          errors={[unreadable("sample-org/app-1")]}
          environmentLabels={labels}
          accountFix={accountFix}
          refreshing={false}
        />
      </GTProvider>,
    );
  });
  await act(async () => {
    buttonNamed("Find the right account")!.click();
  });
  expect(node.textContent).toContain("Using work for sample-org on Office.");

  await act(async () => {
    root.render(
      <GTProvider>
        <RepositoryReadErrors
          errors={[unreadable("sample-org/app-1")]}
          environmentLabels={labels}
          accountFix={accountFix}
          refreshing={true}
        />
      </GTProvider>,
    );
  });
  expect(node.textContent).not.toContain("1 repository of sample-org is not readable on Office");

  await act(async () => {
    root.render(
      <GTProvider>
        <RepositoryReadErrors
          errors={[unreadable("sample-org/app-1")]}
          environmentLabels={labels}
          accountFix={accountFix}
          refreshing={false}
        />
      </GTProvider>,
    );
  });
  expect(node.textContent).toContain("1 repository of sample-org is not readable on Office");
  expect(buttonNamed("Undo")).toBeDefined();
  expect(buttonNamed("Find the right account")).toBeUndefined();
});
