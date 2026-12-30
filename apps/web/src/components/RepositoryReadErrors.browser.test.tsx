import { EnvironmentId, SourceControlProviderKind } from "@deva/contracts";
import type {
  RepositoryAccountFix,
  RepositoryReadError,
} from "@deva/client-runtime/repository-read-errors";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

import { RepositoryReadErrors } from "./RepositoryReadErrors";

const office = EnvironmentId.make("office");
const labels = new Map([["office", "Office"]]);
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

/** The link to Settings needs a router that knows the page. */
const renderErrors = (
  errors: ReadonlyArray<RepositoryReadError>,
  accountFix?: RepositoryAccountFix,
) => {
  const root = createRootRoute({
    component: () => (
      <RepositoryReadErrors
        errors={errors}
        environmentLabels={labels}
        {...(accountFix === undefined ? {} : { accountFix })}
      />
    ),
  });
  const settings = createRoute({ getParentRoute: () => root, path: "/settings/source-control" });
  const router = createRouter({
    routeTree: root.addChildren([settings]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router as never} />);
};

it("shows one line, then the names, the reason and the way to the owner rule", async () => {
  const errors = Array.from({ length: 13 }, (_, index) =>
    unreadable(`sample-org/app-${index + 1}`),
  );
  await using screen = await renderErrors(errors);
  const line = screen.getByRole("button", {
    name: "13 repositories of sample-org are not readable on Office",
  });
  await expect.element(line).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button").elements()).toHaveLength(1);
  await line.click();
  await expect.element(screen.getByText("sample-org/app-13")).toBeVisible();
  await expect
    .element(screen.getByText("github.com does not show them to the account personal."))
    .toBeVisible();
  await expect
    .element(screen.getByText("Choose account"))
    .toHaveAttribute("href", "/settings/source-control?machine=office");
});

it("shows three lines before Show all", async () => {
  const errors = ["a", "b", "c", "d", "e"].map((owner) => unreadable(`${owner}/app`));
  await using screen = await renderErrors(errors);
  expect(screen.getByText(/is not readable on Office/).elements()).toHaveLength(3);
  await screen.getByRole("button", { name: "Show all (5)" }).click();
  await expect.poll(() => screen.getByText(/is not readable on Office/).elements().length).toBe(5);
});

it("finds the right account in one tap, keeps Undo visible, and restores on Undo", async () => {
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
  await using screen = await renderErrors([unreadable("sample-org/app-1")], accountFix);

  await screen.getByRole("button", { name: "Find the right account" }).click();
  await expect.element(screen.getByText("Using work for sample-org on Office.")).toBeVisible();
  expect(findAccount).toHaveBeenCalledTimes(1);
  expect(onChanged).toHaveBeenCalledWith(office);

  await screen.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => restoreAccountRule.mock.calls.length).toBe(1);
  await expect
    .element(screen.getByRole("button", { name: "Find the right account" }))
    .toBeVisible();
});

it("asks before replacing an existing rule and names the computer when no login can read", async () => {
  const findAccount = vi
    .fn<RepositoryAccountFix["findAccount"]>()
    .mockResolvedValueOnce({
      status: "existing-rule",
      account: "work",
      existingOwnerAccount: "personal",
      existingRepositoryAccounts: {},
    })
    .mockResolvedValueOnce({
      status: "saved",
      account: "work",
      undo: {
        owner: "sample-org",
        ownerRule: { previous: "personal", applied: "work" },
        removedRepositoryAccounts: {},
      },
    })
    .mockResolvedValueOnce({
      status: "not-found",
    });
  const accountFix: RepositoryAccountFix = {
    canFind: () => true,
    findAccount,
    restoreAccountRule: async () => true,
  };
  await using screen = await renderErrors(
    [unreadable("sample-org/app-1"), unreadable("other-org/app-1")],
    accountFix,
  );

  const buttons = screen.getByRole("button", { name: "Find the right account" }).elements();
  expect(buttons).toHaveLength(2);
  await screen.getByRole("button", { name: "Find the right account" }).nth(0).click();
  await expect
    .element(screen.getByText("Use work instead of personal for sample-org?"))
    .toBeVisible();

  await screen.getByRole("button", { name: "Use work" }).click();
  await expect.element(screen.getByText("Using work for sample-org on Office.")).toBeVisible();

  await screen.getByRole("button", { name: "Find the right account" }).click();
  await expect
    .element(
      screen.getByText("No signed-in account on Office can read other-org. Sign in on Office."),
    )
    .toBeVisible();
});

it("hides Find the right account on older servers", async () => {
  const accountFix: RepositoryAccountFix = {
    canFind: () => false,
    findAccount: vi.fn(async () => null),
    restoreAccountRule: vi.fn(async () => false),
  };
  await using screen = await renderErrors([unreadable("sample-org/app-1")], accountFix);
  expect(screen.getByRole("button", { name: "Find the right account" }).elements()).toHaveLength(0);
});

it("keeps a fresh rate-limit failure visible beside Undo after saving", async () => {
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
  await using screen = await renderErrors(
    [
      unreadable("sample-org/app-1"),
      { ...unreadable("sample-org/app-2"), reason: "rate-limited", account: undefined },
    ],
    accountFix,
  );
  await screen.getByRole("button", { name: "Find the right account" }).click();
  await expect.element(screen.getByText("Using work for sample-org on Office.")).toBeVisible();
  await expect
    .element(screen.getByText("1 repository of sample-org is not readable on Office"))
    .toBeVisible();
  expect(screen.getByRole("button", { name: "Find the right account" }).elements()).toHaveLength(0);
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
  let setView:
    | ((next: { errors: ReadonlyArray<RepositoryReadError>; refreshing: boolean }) => void)
    | null = null;
  const { act, useState } = await import("react");
  const Harness = () => {
    const [view, update] = useState<{
      errors: ReadonlyArray<RepositoryReadError>;
      refreshing: boolean;
    }>({ errors: [unreadable("sample-org/app-1")], refreshing: false });
    setView = update;
    return (
      <RepositoryReadErrors
        errors={view.errors}
        environmentLabels={labels}
        accountFix={accountFix}
        refreshing={view.refreshing}
      />
    );
  };
  const root = createRootRoute({ component: Harness });
  const settings = createRoute({ getParentRoute: () => root, path: "/settings/source-control" });
  const router = createRouter({
    routeTree: root.addChildren([settings]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await using screen = await render(<RouterProvider router={router as never} />);

  await screen.getByRole("button", { name: "Find the right account" }).click();
  await expect.element(screen.getByText("Using work for sample-org on Office.")).toBeVisible();

  // Refresh starts then finishes with app-1 still failing: the error must reappear without a second Find.
  await act(async () => {
    setView!({ errors: [unreadable("sample-org/app-1")], refreshing: true });
  });
  await expect
    .element(screen.getByText("1 repository of sample-org is not readable on Office"))
    .not.toBeInTheDocument();
  await act(async () => {
    setView!({ errors: [unreadable("sample-org/app-1")], refreshing: false });
  });
  await expect
    .element(screen.getByText("1 repository of sample-org is not readable on Office"))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Find the right account" }).elements()).toHaveLength(0);
});
