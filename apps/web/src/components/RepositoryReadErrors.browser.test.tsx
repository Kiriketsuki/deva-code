import { EnvironmentId, SourceControlProviderKind } from "@deva/contracts";
import type { RepositoryReadError } from "@deva/client-runtime/repository-read-errors";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  Link: (({ to, search, children, ...props }: Record<string, unknown>) => (
    <a {...props} href={`${String(to)}?machine=${(search as { machine: string }).machine}`}>
      {children as string}
    </a>
  )) as never,
}));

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
  triedAccounts: ["personal", "work"],
});

it("shows one line, then the names, the reason and the way to the owner rule", async () => {
  const errors = Array.from({ length: 13 }, (_, index) =>
    unreadable(`sample-org/app-${index + 1}`),
  );
  await using screen = await render(
    <RepositoryReadErrors errors={errors} environmentLabels={labels} />,
  );
  const line = screen.getByRole("button", {
    name: "13 repositories of sample-org are not readable on Office",
  });
  await expect.element(line).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button").elements()).toHaveLength(1);
  await line.click();
  await expect.element(screen.getByText("sample-org/app-13")).toBeVisible();
  await expect.element(screen.getByText(/none of the accounts there: personal, work/)).toBeVisible();
  await expect
    .element(screen.getByText("Choose account"))
    .toHaveAttribute("href", "/settings/source-control?machine=office");
});

it("shows three lines before Show all", async () => {
  const errors = ["a", "b", "c", "d", "e"].map((owner) => unreadable(`${owner}/app`));
  await using screen = await render(
    <RepositoryReadErrors errors={errors} environmentLabels={labels} />,
  );
  expect(screen.getByText(/is not readable on Office/).elements()).toHaveLength(3);
  await screen.getByRole("button", { name: "Show all (5)" }).click();
  await expect.poll(() => screen.getByText(/is not readable on Office/).elements().length).toBe(5);
});
