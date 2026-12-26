import { render } from "../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type SkillsReadResult,
  type SkillsRegistryListResult,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { serverEnvironment } from "../../state/server";
import { SkillsSettingsSections } from "./SkillsSettingsPanel";

const ENV_ID = EnvironmentId.make("env-1");

function makeFixture() {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    centralSkillRoots: [{ path: "/team/skills", enabled: true, label: "Team" }],
    disabledSkills: [],
  };
  const catalog: SkillsRegistryListResult = {
    catalogHash: "hash-1",
    roots: [
      {
        path: "/home/dev/.deva-code/skills",
        label: "Built-in central skills",
        builtIn: true,
        enabled: true,
        exists: true,
        skillCount: 2,
      },
      {
        path: "/team/skills",
        label: "Team",
        builtIn: false,
        enabled: true,
        exists: true,
        skillCount: 1,
      },
    ],
    skills: [
      {
        id: "project:deploy",
        name: "deploy",
        description: "Project deployment guide",
        tags: ["ops"],
        triggers: ["$deploy"],
        version: "1.2.0",
        source: "project",
        rootPath: "/repo/.agents/skills",
        skillPath: "/repo/.agents/skills/deploy/SKILL.md",
        companionFiles: ["scripts/run.sh"],
        shadowedSources: ["central", "native"],
        settingsEnabled: true,
        enabled: true,
        providers: [],
      },
      {
        id: "central:triage",
        name: "triage",
        description: "Central issue triage",
        tags: [],
        triggers: [],
        source: "central",
        rootPath: "/team/skills",
        skillPath: "/team/skills/triage/SKILL.md",
        companionFiles: [],
        shadowedSources: [],
        settingsEnabled: true,
        enabled: true,
        providers: [],
      },
    ],
  };
  const readResult: SkillsReadResult = {
    skill: catalog.skills[0]!,
    content: "# Deploy\nRun the release checklist.",
    sizeBytes: 36,
    truncated: false,
    companionFilesReadOnly: true,
  };
  return { settings, catalog, readResult };
}

function spySkillsEnvironment(options?: {
  readonly canListSkills?: boolean;
  readonly canUpdateRoots?: boolean;
  readonly canReadSkill?: boolean;
  readonly canWriteSettings?: boolean;
  readonly roots?: SkillsRegistryListResult["roots"];
}) {
  const baseFixture = makeFixture();
  const fixture = options?.roots
    ? { ...baseFixture, catalog: { ...baseFixture.catalog, roots: options.roots } }
    : baseFixture;
  const stack = new DisposableStack();
  const canListSkills = options?.canListSkills ?? true;
  const canUpdateRoots = options?.canUpdateRoots ?? true;
  const canReadSkill = options?.canReadSkill ?? true;
  const canWriteSettings = options?.canWriteSettings ?? true;

  const settingsAtom = Atom.make<typeof DEFAULT_SERVER_SETTINGS | null>(fixture.settings);
  const catalogAtom: Atom.Atom<AsyncResult.AsyncResult<SkillsRegistryListResult, never>> =
    Atom.make(AsyncResult.success(fixture.catalog));

  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(settingsAtom));
  stack.use(vi.spyOn(serverEnvironment, "skillsRegistryCatalog").mockReturnValue(catalogAtom));
  stack.use(
    vi
      .spyOn(serverEnvironment.skillsRegistryList, "permissionAtom")
      .mockReturnValue(Atom.make(canListSkills)),
  );
  stack.use(
    vi
      .spyOn(serverEnvironment.skillsRootsUpdate, "permissionAtom")
      .mockReturnValue(Atom.make(canUpdateRoots)),
  );
  stack.use(
    vi
      .spyOn(serverEnvironment.skillsRead, "permissionAtom")
      .mockReturnValue(Atom.make(canReadSkill)),
  );
  stack.use(
    vi
      .spyOn(serverEnvironment.updateSettings, "permissionAtom")
      .mockReturnValue(Atom.make(canWriteSettings)),
  );
  const reloadSpy = stack.use(
    vi
      .spyOn(serverEnvironment.skillsRegistryList, "run")
      .mockReturnValue(Effect.succeed(fixture.catalog)),
  );
  const readSpy = stack.use(
    vi
      .spyOn(serverEnvironment.skillsRead, "run")
      .mockReturnValue(Effect.succeed(fixture.readResult)),
  );

  return { fixture, reloadSpy, readSpy, [Symbol.dispose]: () => stack.dispose() };
}

const renderPanel = () =>
  render(
    <RegistryProvider>
      <SkillsSettingsSections environmentId={ENV_ID} />
    </RegistryProvider>,
    { router: "/settings/skills" },
  );

it("renders central roots, loaded skills with source and override badges, and reloads on demand", async () => {
  using env = spySkillsEnvironment();
  await using screen = await renderPanel();

  await expect.element(screen.getByText("Built-in central skills")).toBeVisible();
  await expect.element(screen.getByText("Team")).toBeVisible();
  await expect.element(screen.getByText("Overrides Central, Native")).toBeVisible();
  await expect.element(screen.getByText("Project deployment guide")).toBeVisible();
  await expect.element(screen.getByText("Central issue triage")).toBeVisible();
  await expect.element(screen.getByText("Loaded skills", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("switch", { name: "Team: enable skill root /team/skills" }))
    .toBeChecked();
  await expect
    .element(screen.getByRole("button", { name: "Remove skill root /team/skills" }))
    .toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Enable deploy" })).toBeChecked();

  await userEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(env.reloadSpy).toHaveBeenCalledWith(expect.anything(), {
    environmentId: ENV_ID,
    input: { reload: true },
  });
});

it("reads SKILL.md on demand when Inspect is clicked", async () => {
  using env = spySkillsEnvironment();
  await using screen = await renderPanel();

  const inspectButtons = screen.getByRole("button", { name: "Inspect" }).all();
  await userEvent.click(inspectButtons[0]!);

  expect(env.readSpy).toHaveBeenCalledWith(expect.anything(), {
    environmentId: ENV_ID,
    input: { id: "project:deploy" },
  });
  await expect.element(page.getByText(/Run the release checklist\./)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "scripts/run.sh" })).toBeVisible();
});

it("gates controls when permissions are missing", async () => {
  using _env = spySkillsEnvironment({
    canListSkills: false,
    canUpdateRoots: false,
    canReadSkill: false,
    canWriteSettings: false,
  });
  await using screen = await renderPanel();

  await expect.element(screen.getByText("Permission required")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Reload" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Add root" })).toBeDisabled();
});

it("includes the visible label in each skill root switch accessible name", async () => {
  using _env = spySkillsEnvironment({
    roots: [
      {
        path: "/team/skills",
        label: "Team",
        builtIn: false,
        enabled: true,
        exists: true,
        skillCount: 1,
      },
      {
        path: "/extra/skills",
        builtIn: false,
        enabled: true,
        exists: true,
        skillCount: 2,
      },
    ],
  });
  await using screen = await renderPanel();

  const labeledTitle = screen.getByText("Team", { exact: true });
  await expect.element(labeledTitle).toBeVisible();
  const labeledVisible = labeledTitle.element().textContent?.trim() ?? "";
  const labeledRow = labeledTitle.element().closest('[data-slot="settings-row"]')!;
  const labeledName = labeledRow.querySelector('[role="switch"]')?.getAttribute("aria-label") ?? "";
  expect(labeledVisible).toBe("Team");
  expect(labeledName).toBe("Team: enable skill root /team/skills");
  expect(labeledName).toContain(labeledVisible);
  await expect.element(screen.getByRole("switch", { name: labeledName })).toBeVisible();

  const unlabeledTitle = screen.getByText("/extra/skills", { exact: true }).first();
  await expect.element(unlabeledTitle).toBeVisible();
  expect(unlabeledTitle.element().closest("h3")).not.toBeNull();
  const unlabeledVisible = unlabeledTitle.element().textContent?.trim() ?? "";
  const unlabeledRow = unlabeledTitle.element().closest('[data-slot="settings-row"]')!;
  const unlabeledName =
    unlabeledRow.querySelector('[role="switch"]')?.getAttribute("aria-label") ?? "";
  expect(unlabeledVisible).toBe("/extra/skills");
  expect(unlabeledName).toBe("Enable skill root /extra/skills");
  expect(unlabeledName).toContain(unlabeledVisible);
  await expect.element(screen.getByRole("switch", { name: unlabeledName })).toBeVisible();
});
