import type { ProviderImportApplyResult, ProviderImportPreview } from "@deva/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProviderImportPanel, type ProviderImportPanelProps } from "./ProviderImportPanel";

// Fixtures name secrets only. A candidate never carries a secret value.
const preview: ProviderImportPreview = {
  directory: "/home/example/.t3/userdata",
  candidates: [
    {
      kind: "providerInstance",
      id: "claude_proxy",
      label: "Claude (Proxy)",
      driver: "claudeAgent",
      status: "new",
      secretsFound: ["ANTHROPIC_BASE_URL"],
      secretsMissing: [],
    },
    {
      kind: "providerInstance",
      id: "codex_work",
      label: "Codex work",
      driver: "codex",
      status: "secretMissing",
      secretsFound: [],
      secretsMissing: ["OPENAI_API_KEY"],
    },
    {
      kind: "providerInstance",
      id: "codex",
      label: "Codex",
      driver: "codex",
      status: "exists",
      secretsFound: [],
      secretsMissing: [],
    },
    {
      kind: "providerInstance",
      id: "cursor_main",
      label: "Cursor",
      driver: "cursor",
      status: "driverNotKept",
      secretsFound: [],
      secretsMissing: [],
    },
    {
      kind: "usageLimitSource",
      id: "hub",
      label: "Hub",
      driver: "cliproxy",
      status: "new",
      secretsFound: ["managementKey"],
      secretsMissing: [],
    },
    {
      kind: "usageLimitSource",
      id: "broken",
      label: "Broken source",
      driver: "http",
      status: "invalid",
      secretsFound: [],
      secretsMissing: [],
    },
  ],
};

const applied: ProviderImportApplyResult = {
  directory: preview.directory,
  results: [
    {
      kind: "providerInstance",
      id: "claude_proxy",
      label: "Claude (Proxy)",
      outcome: "imported",
      status: "new",
      secretsMissing: [],
    },
    {
      kind: "usageLimitSource",
      id: "hub",
      label: "Hub",
      outcome: "skipped",
      status: "exists",
      secretsMissing: [],
    },
    {
      kind: "providerInstance",
      id: "codex_work",
      label: "Codex work",
      outcome: "failed",
      status: "secretMissing",
      failure: "policy",
      secretsMissing: ["OPENAI_API_KEY"],
    },
  ],
};

const props = (overrides: Partial<ProviderImportPanelProps> = {}): ProviderImportPanelProps => ({
  preview,
  result: null,
  error: null,
  pending: null,
  canManage: true,
  onScan: vi.fn(),
  onApply: vi.fn(),
  ...overrides,
});

it("selects only importable candidates and shows each apply result", async () => {
  const onApply = vi.fn();
  await using screen = await render(<ProviderImportPanel {...props({ onApply })} />);

  await expect.element(screen.getByText("Provider instances")).toBeVisible();
  await expect.element(screen.getByText("Usage limit sources")).toBeVisible();
  await expect.element(screen.getByText("Secrets missing: OPENAI_API_KEY")).toBeVisible();
  await expect.element(screen.getByText("Driver not kept")).toBeVisible();
  // The server picks the directory, so the panel shows it and offers no input to change it.
  await expect.element(screen.getByText("Read from /home/example/.t3/userdata")).toBeVisible();
  await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();

  const box = (label: string) => screen.getByRole("checkbox", { name: `Import ${label}` });
  for (const label of ["Claude (Proxy)", "Codex work", "Hub"]) {
    await expect.element(box(label)).toBeChecked();
    await expect.element(box(label)).toBeEnabled();
  }
  for (const label of ["Codex", "Cursor", "Broken source"]) {
    await expect.element(box(label)).not.toBeChecked();
    await expect.element(box(label)).toBeDisabled();
  }

  await box("Codex work").click();
  await expect.element(box("Codex work")).not.toBeChecked();
  await screen.getByRole("button", { name: "Import 2" }).click();
  expect(onApply).toHaveBeenCalledWith({
    providerInstanceIds: ["claude_proxy"],
    usageLimitSourceIds: ["hub"],
  });

  await screen.rerender(<ProviderImportPanel {...props({ onApply, result: applied })} />);
  const rows = screen.container.textContent ?? "";
  expect(rows).toContain("Imported");
  expect(rows).toContain("Skipped");
  expect(rows).toContain("Exists");
  expect(rows).toContain("Failed");
  expect(rows).toContain("Blocked by a managed policy");
  expect(rows).toContain("Secrets missing: OPENAI_API_KEY");
  await expect.element(screen.getByRole("button", { name: /^Import \d/ })).not.toBeInTheDocument();
});

it("shows a failed call and blocks import without the manage permission", async () => {
  await using screen = await render(
    <ProviderImportPanel
      {...props({ canManage: false, error: "No settings.json in /home/example/.t3/userdata." })}
    />,
  );
  await expect
    .element(screen.getByText("No settings.json in /home/example/.t3/userdata."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Scan" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Import 3" })).toBeDisabled();
});
