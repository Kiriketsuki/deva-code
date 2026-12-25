import {
  type CentralSkillRoot,
  type CentralSkillRootStatus,
  type CentralSkillSummary,
  type EnvironmentId,
  type SkillSourceKind,
  type SkillsReadResult,
  type SkillsRegistryListResult,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { EyeIcon, FileTextIcon, FolderPlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

type SourceFilter = "all" | SkillSourceKind;

const IDLE_SKILLS_ATOM: Atom.Atom<AsyncResult.AsyncResult<SkillsRegistryListResult, never>> =
  Atom.make(AsyncResult.initial<SkillsRegistryListResult, never>());

const SOURCE_LABELS: Readonly<Record<SkillSourceKind, string | Msg>> = {
  project: msg({ context: "skill source badge" })`Project`,
  central: msg({ context: "skill source badge" })`Central`,
  native: msg({ context: "skill source badge" })`Native`,
};

const SOURCE_FILTER_LABELS: Readonly<Record<SourceFilter, string | Msg>> = {
  all: msg({ context: "skill source filter" })`All sources`,
  project: msg({ context: "skill source badge" })`Project`,
  central: msg({ context: "skill source badge" })`Central`,
  native: msg({ context: "skill source badge" })`Native`,
};

const SOURCE_BADGE_VARIANT: Readonly<Record<SkillSourceKind, "default" | "info" | "secondary">> = {
  project: "default",
  central: "info",
  native: "secondary",
};

function customRootsFromSettings(roots: ReadonlyArray<CentralSkillRoot>): CentralSkillRoot[] {
  return roots.map((root) => ({
    path: root.path,
    enabled: root.enabled,
    ...(root.label ? { label: root.label } : {}),
  }));
}

function toggleDisabledSkill(
  current: ReadonlyArray<string>,
  skillName: string,
  enabled: boolean,
): string[] {
  const target = skillName.trim().toLowerCase();
  const next = current.filter((entry) => entry.trim().toLowerCase() !== target);
  if (!enabled) {
    next.push(skillName);
  }
  return next;
}

function skillMatchesFilter(
  skill: CentralSkillSummary,
  query: string,
  sourceFilter: SourceFilter,
): boolean {
  if (sourceFilter !== "all" && skill.source !== sourceFilter) {
    return false;
  }
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return (
    skill.name.toLowerCase().includes(needle) ||
    (skill.description?.toLowerCase().includes(needle) ?? false) ||
    skill.tags.some((tag) => tag.toLowerCase().includes(needle)) ||
    skill.triggers.some((trigger) => trigger.toLowerCase().includes(needle)) ||
    skill.source.toLowerCase().includes(needle)
  );
}

export function SkillsSettingsPanel() {
  const gt = useGT();
  const { environment, scope } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="skills-roots" title={gt`Central skill roots`}>
          <SettingsRow
            title={gt`Select an environment`}
            description={gt`Connect an environment to manage its central skill roots and loaded skills.`}
          />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  const projectMember =
    scope.kind === "project" || scope.kind === "checkout"
      ? (scope.members.find((member) => member.environmentId === environment.environmentId) ?? null)
      : null;
  return (
    <SkillsSettingsSections
      key={`${environment.environmentId}:${projectMember?.id ?? "all"}`}
      environmentId={environment.environmentId}
      cwd={projectMember?.workspaceRoot}
      projectId={projectMember?.id}
    />
  );
}

export function SkillsSettingsSections({
  environmentId,
  cwd,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | undefined;
  readonly projectId?: import("@deva/contracts").ProjectId | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canListSkills = useAtomValue(
    serverEnvironment.skillsRegistryList.permissionAtom(environmentId),
  );
  const canUpdateRoots = useAtomValue(
    serverEnvironment.skillsRootsUpdate.permissionAtom(environmentId),
  );
  const canReadSkill = useAtomValue(serverEnvironment.skillsRead.permissionAtom(environmentId));
  const canWriteSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );

  const catalogResult = useAtomValue(
    canListSkills
      ? serverEnvironment.skillsRegistryCatalog({
          environmentId,
          input: {
            ...(cwd ? { cwd } : {}),
            ...(projectId ? { projectId } : {}),
          },
        })
      : IDLE_SKILLS_ATOM,
  );
  const reloadSkills = useAtomCommand(serverEnvironment.skillsRegistryList);
  const updateRoots = useAtomCommand(serverEnvironment.skillsRootsUpdate);
  const readSkill = useAtomCommand(serverEnvironment.skillsRead);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);

  const [newRootPath, setNewRootPath] = useState("");
  const [newRootLabel, setNewRootLabel] = useState("");
  const [isReloading, setIsReloading] = useState(false);
  const [isSavingRoots, setIsSavingRoots] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [inspectedSkill, setInspectedSkill] = useState<CentralSkillSummary | null>(null);
  const [inspectedResult, setInspectedResult] = useState<SkillsReadResult | null>(null);
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const inspectRequestRef = useRef(0);

  const catalog = catalogResult._tag === "Success" ? catalogResult.value : null;
  const catalogLoading = canListSkills && catalogResult._tag === "Initial";
  const catalogFailed = canListSkills && catalogResult._tag === "Failure";
  const roots = catalog?.roots ?? [];
  const skills = catalog?.skills ?? [];
  const configuredRoots = settings?.centralSkillRoots ?? [];
  const disabledSkills = settings?.disabledSkills ?? [];
  const filteredSkills = skills.filter((skill) =>
    skillMatchesFilter(skill, searchQuery, sourceFilter),
  );

  const handleReload = async () => {
    if (!canListSkills || isReloading) return;
    setIsReloading(true);
    const result = await reloadSkills({
      environmentId,
      input: {
        ...(cwd ? { cwd } : {}),
        ...(projectId ? { projectId } : {}),
        reload: true,
      },
    });
    setIsReloading(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not reload skills`,
      });
    }
  };

  const commitRoots = async (nextRoots: ReadonlyArray<CentralSkillRoot>) => {
    if (!canUpdateRoots || isSavingRoots) return false;
    setIsSavingRoots(true);
    const result = await updateRoots({
      environmentId,
      input: { roots: [...nextRoots] },
    });
    setIsSavingRoots(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update skill roots`,
      });
      return false;
    }
    return true;
  };

  const handleAddRoot = async () => {
    const trimmedPath = newRootPath.trim();
    if (!trimmedPath) return;
    const trimmedLabel = newRootLabel.trim();
    const existing = customRootsFromSettings(configuredRoots);
    if (existing.some((root) => root.path === trimmedPath)) {
      toastManager.add({
        type: "error",
        title: gt`That skill root is already configured`,
      });
      return;
    }
    const nextRoot: CentralSkillRoot = {
      path: trimmedPath,
      enabled: true,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
    };
    const ok = await commitRoots([...existing, nextRoot]);
    if (ok) {
      setNewRootPath("");
      setNewRootLabel("");
    }
  };

  const handleToggleRoot = async (targetPath: string, enabled: boolean) => {
    const next = customRootsFromSettings(configuredRoots).map((root) =>
      root.path === targetPath ? { ...root, enabled } : root,
    );
    await commitRoots(next);
  };

  const handleRemoveRoot = async (targetPath: string) => {
    const next = customRootsFromSettings(configuredRoots).filter(
      (root) => root.path !== targetPath,
    );
    await commitRoots(next);
  };

  const handleToggleSkill = async (skill: CentralSkillSummary, enabled: boolean) => {
    if (!canWriteSettings || settings === null) return;
    if (projectId !== undefined) {
      const existingOverride = settings.projectSettingsOverrides[projectId];
      const loweredName = skill.name.trim().toLowerCase();
      const nextProjectDisabled: Record<string, boolean> = Object.fromEntries(
        Object.entries(existingOverride?.disabledSkills ?? {}).filter(
          ([entry]) => entry.trim().toLowerCase() !== loweredName,
        ),
      );
      nextProjectDisabled[skill.name] = !enabled;
      const result = await updateSettings({
        environmentId,
        input: {
          patch: {
            projectSettingsOverrides: {
              [projectId]: {
                ...existingOverride,
                disabledSkills: nextProjectDisabled,
              },
            },
          },
        },
      });
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not update skill status`,
        });
      }
      return;
    }
    const nextDisabled = toggleDisabledSkill(disabledSkills, skill.name, enabled);
    const result = await updateSettings({
      environmentId,
      input: { patch: { disabledSkills: nextDisabled } },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update skill status`,
      });
    }
  };

  const loadSkillFile = async (skill: CentralSkillSummary, relativePath?: string) => {
    if (!canReadSkill) return;
    const requestId = inspectRequestRef.current + 1;
    inspectRequestRef.current = requestId;
    setInspectedSkill(skill);
    setInspectedPath(relativePath ?? null);
    setInspectLoading(true);
    setInspectError(null);
    const result = await readSkill({
      environmentId,
      input: {
        id: skill.id,
        ...(cwd ? { cwd } : {}),
        ...(projectId ? { projectId } : {}),
        ...(relativePath ? { relativePath } : {}),
      },
    });
    if (inspectRequestRef.current !== requestId) return;
    setInspectLoading(false);
    if (result._tag === "Success") {
      setInspectedResult(result.value);
    } else {
      setInspectedResult(null);
      setInspectError(gt`Could not read skill file.`);
    }
  };

  const closeInspector = () => {
    inspectRequestRef.current += 1;
    setInspectedSkill(null);
    setInspectedResult(null);
    setInspectedPath(null);
    setInspectError(null);
    setInspectLoading(false);
  };

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="skills-roots"
        title={gt`Central skill roots`}
        description={gt`Directories scanned for shared SKILL.md files. Project skills override central skills, which override native provider skills.`}
        headerAction={
          <Button
            size="sm"
            variant="outline"
            disabled={!canListSkills || isReloading}
            onClick={() => void handleReload()}
          >
            <RefreshCwIcon className={isReloading ? "animate-spin" : undefined} />
            <T>Reload</T>
          </Button>
        }
      >
        {!canListSkills ? (
          <SettingsRow
            title={gt`Permission required`}
            description={gt`This connection lacks permission to read the skills registry on the selected environment.`}
          />
        ) : null}
        {roots.map((root) => (
          <SkillRootRow
            key={`${root.builtIn ? "builtin" : "custom"}:${root.path}`}
            root={root}
            canUpdateRoots={canUpdateRoots}
            isSavingRoots={isSavingRoots}
            onToggle={handleToggleRoot}
            onRemove={handleRemoveRoot}
          />
        ))}
        {canListSkills && roots.length === 0 && !catalogLoading && !catalogFailed ? (
          <SettingsRow
            title={gt`No skill roots reported`}
            description={gt`Reload the registry or add a custom root directory below.`}
          />
        ) : null}
        <SettingsRow
          title={gt`Add skill root`}
          description={gt`Register an additional directory containing skill subfolders with SKILL.md files.`}
        >
          <div className="flex flex-col gap-2 pb-2 sm:flex-row sm:items-center">
            <Input
              aria-label={gt`Skill root path`}
              placeholder={gt`/path/to/skills`}
              value={newRootPath}
              disabled={!canUpdateRoots || isSavingRoots}
              onChange={(event) => setNewRootPath(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void handleAddRoot();
                }
              }}
            />
            <Input
              aria-label={gt`Skill root label`}
              placeholder={gt`Optional label`}
              value={newRootLabel}
              disabled={!canUpdateRoots || isSavingRoots}
              onChange={(event) => setNewRootLabel(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void handleAddRoot();
                }
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!canUpdateRoots || isSavingRoots || newRootPath.trim().length === 0}
              onClick={() => void handleAddRoot()}
            >
              <FolderPlusIcon />
              <T>Add root</T>
            </Button>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        id="skills-loaded"
        title={gt`Loaded skills`}
        description={gt`Skills discovered across project directories, central roots, and native provider catalogs.`}
      >
        <SettingsRow
          title={gt`Filter skills`}
          control={
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
              <Input
                aria-label={gt`Search skills`}
                placeholder={gt`Search skills`}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.currentTarget.value)}
              />
              <Select
                value={sourceFilter}
                onValueChange={(value) => {
                  if (
                    value === "all" ||
                    value === "project" ||
                    value === "central" ||
                    value === "native"
                  ) {
                    setSourceFilter(value);
                  }
                }}
              >
                <SelectTrigger aria-label={gt`Filter by source`} size="sm">
                  <SelectValue>{m(SOURCE_FILTER_LABELS[sourceFilter])}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="all">{m(SOURCE_FILTER_LABELS.all)}</SelectItem>
                  <SelectItem value="project">{m(SOURCE_FILTER_LABELS.project)}</SelectItem>
                  <SelectItem value="central">{m(SOURCE_FILTER_LABELS.central)}</SelectItem>
                  <SelectItem value="native">{m(SOURCE_FILTER_LABELS.native)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />

        {catalogLoading ? (
          <SettingsRow
            title={
              <span className="inline-flex items-center gap-2">
                <Spinner />
                <T>Loading skills…</T>
              </span>
            }
          />
        ) : null}

        {catalogFailed ? (
          <SettingsRow
            title={gt`Could not load skills`}
            description={gt`Check the connection to this environment and try reloading.`}
          />
        ) : null}

        {canListSkills && !catalogLoading && !catalogFailed && filteredSkills.length === 0 ? (
          <SettingsRow
            title={gt`No matching skills`}
            description={gt`Adjust your search or source filter, or add a central skill root above.`}
          />
        ) : null}

        {filteredSkills.map((skill) => {
          const shadowedText =
            skill.shadowedSources.length > 0
              ? skill.shadowedSources.map((source) => m(SOURCE_LABELS[source])).join(", ")
              : null;
          return (
            <SettingsRow
              key={skill.id}
              title={
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <span>{skill.name}</span>
                  <Badge size="sm" variant={SOURCE_BADGE_VARIANT[skill.source]}>
                    {m(SOURCE_LABELS[skill.source])}
                  </Badge>
                  {skill.version ? (
                    <Badge size="sm" variant="outline">
                      {`v${skill.version}`}
                    </Badge>
                  ) : null}
                  {shadowedText ? (
                    <Badge size="sm" variant="warning">
                      <T>
                        Overrides <Var>{shadowedText}</Var>
                      </T>
                    </Badge>
                  ) : null}
                </span>
              }
              description={skill.description ?? skill.skillPath}
              status={
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  {skill.tags.map((tag) => (
                    <Badge key={tag} size="sm" variant="secondary">
                      {tag}
                    </Badge>
                  ))}
                  {skill.companionFiles.length > 0 ? (
                    <Badge size="sm" variant="outline">
                      <T>
                        <Var>{skill.companionFiles.length}</Var> companion files
                      </T>
                    </Badge>
                  ) : null}
                </span>
              }
              control={
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canReadSkill}
                    onClick={() => void loadSkillFile(skill)}
                  >
                    <EyeIcon />
                    <T>Inspect</T>
                  </Button>
                  <Switch
                    aria-label={gt`Enable ${{ name: skill.name }}`}
                    checked={skill.settingsEnabled}
                    disabled={!canWriteSettings || settings === null}
                    onCheckedChange={(checked) => void handleToggleSkill(skill, checked)}
                  />
                </div>
              }
            />
          );
        })}
      </SettingsSection>

      <Dialog
        open={inspectedSkill !== null}
        onOpenChange={(open) => {
          if (!open) closeInspector();
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {inspectedSkill ? (
                <span className="inline-flex items-center gap-2">
                  <span>{inspectedSkill.name}</span>
                  <Badge size="sm" variant={SOURCE_BADGE_VARIANT[inspectedSkill.source]}>
                    {m(SOURCE_LABELS[inspectedSkill.source])}
                  </Badge>
                </span>
              ) : null}
            </DialogTitle>
            <DialogDescription>
              {inspectedPath ?? inspectedSkill?.skillPath ?? ""}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {inspectedSkill && inspectedSkill.companionFiles.length > 0 ? (
              <div className="mb-3 flex flex-wrap gap-1.5">
                <Button
                  size="xs"
                  variant={inspectedPath === null ? "secondary" : "outline"}
                  onClick={() => void loadSkillFile(inspectedSkill)}
                >
                  <FileTextIcon />
                  {/* oxlint-disable-next-line deva/no-untranslated-copy -- filename */}
                  {"SKILL.md"}
                </Button>
                {inspectedSkill.companionFiles.map((file) => (
                  <Button
                    key={file}
                    size="xs"
                    variant={inspectedPath === file ? "secondary" : "outline"}
                    onClick={() => void loadSkillFile(inspectedSkill, file)}
                  >
                    <FileTextIcon />
                    {file}
                  </Button>
                ))}
              </div>
            ) : null}
            {inspectLoading ? (
              <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                <Spinner />
                <T>Reading skill file…</T>
              </div>
            ) : inspectError ? (
              <p className="text-sm text-destructive-foreground">{inspectError}</p>
            ) : inspectedResult ? (
              <div className="space-y-2">
                {inspectedResult.truncated ? (
                  <Badge size="sm" variant="warning">
                    <T>Truncated preview</T>
                  </Badge>
                ) : null}
                <pre className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">
                  {inspectedResult.content}
                </pre>
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={closeInspector}>
              <T>Close</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SettingsPageContainer>
  );
}

function SkillRootRow({
  root,
  canUpdateRoots,
  isSavingRoots,
  onToggle,
  onRemove,
}: {
  readonly root: CentralSkillRootStatus;
  readonly canUpdateRoots: boolean;
  readonly isSavingRoots: boolean;
  readonly onToggle: (path: string, enabled: boolean) => Promise<void>;
  readonly onRemove: (path: string) => Promise<void>;
}) {
  const gt = useGT();
  const switchAriaLabel = root.label
    ? gt`${{ label: root.label }}: enable skill root ${{ path: root.path }}`
    : gt`Enable skill root ${{ path: root.path }}`;
  return (
    <SettingsRow
      title={
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span>{root.label ?? root.path}</span>
          {root.builtIn ? (
            <Badge size="sm" variant="secondary">
              <T>Built-in</T>
            </Badge>
          ) : null}
          <Badge size="sm" variant={root.exists ? "success" : "warning"}>
            {root.exists ? <T>Found</T> : <T>Missing</T>}
          </Badge>
          <Badge size="sm" variant="outline">
            <T>
              <Var>{root.skillCount}</Var> skills
            </T>
          </Badge>
        </span>
      }
      description={root.error ? `${root.path}: ${root.error}` : root.path}
      control={
        root.builtIn ? undefined : (
          <div className="flex items-center gap-2">
            <Switch
              aria-label={switchAriaLabel}
              checked={root.enabled}
              disabled={!canUpdateRoots || isSavingRoots}
              onCheckedChange={(checked) => void onToggle(root.path, checked)}
            />
            <Button
              size="icon-sm"
              variant="ghost-destructive"
              aria-label={gt`Remove skill root ${{ path: root.path }}`}
              disabled={!canUpdateRoots || isSavingRoots}
              onClick={() => void onRemove(root.path)}
            >
              <Trash2Icon />
            </Button>
          </div>
        )
      }
    />
  );
}
