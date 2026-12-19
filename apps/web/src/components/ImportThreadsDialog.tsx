import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import {
  AgentSessionSource,
  AuthOrchestrationOperateScope,
  CommandId,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@deva/contracts";
import { normalizeProjectPathForComparison } from "@deva/shared/path";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { newProjectId } from "../lib/utils";
import { agentSessionImport, agentSessionScan } from "../state/agentSessions";
import { useProjects } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { externalThreadImportEnvironment } from "../state/externalThreadImport";
import {
  closeImportThreadsDialog,
  importThreadsDialogAtom,
  type ImportThreadsDialogRequest,
  type ImportThreadsTab,
} from "../state/importThreadsDialog";
import { peerLinkEnvironment } from "../state/peerLinks";
import { projectEnvironment } from "../state/projects";
import { useDebouncedValue } from "../state/queries";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { DialogWindow } from "./DialogWindow";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { ScrollArea } from "./ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Spinner } from "./ui/spinner";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Toggle, ToggleGroup } from "./ui/toggle-group";

const ALL_PROJECTS_VALUE = "__all__";
const AUTO_TARGET_PROJECT_VALUE = "__auto__";
const PAGE_LIMIT = 50;

const CLI_SOURCE_LABELS: Record<AgentSessionSource, string> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  pi: "Pi",
};

interface ImportableThreadRow {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly providerInstanceId: string | null;
  readonly projectTitle: string | undefined;
  readonly model: string | null;
  readonly updatedAt: string;
  readonly alreadyImported: boolean;
}

function formatProviderLabel(instanceId: string | null | undefined, unknownLabel: string): string {
  if (!instanceId) return unknownLabel;
  if (instanceId === "claudeAgent") return "Claude Code";
  if (instanceId === "codex") return "Codex";
  if (instanceId === "antigravity") return "Antigravity";
  if (instanceId === "opencode") return "OpenCode";
  if (instanceId === "pi") return "Pi";
  if (instanceId === "acpRegistry") return "ACP";
  return instanceId;
}

function toggleSetItem<T>(current: ReadonlySet<T>, value: T, checked: boolean): Set<T> {
  const next = new Set(current);
  if (checked) next.add(value);
  else next.delete(value);
  return next;
}

function showImportToast(
  gt: ReturnType<typeof useGT>,
  importedCount: number,
  skippedReasons: ReadonlyArray<string>,
) {
  const firstSkipped = skippedReasons[0];
  if (importedCount > 0 && skippedReasons.length === 0) {
    toastManager.add({
      type: "success",
      title: gt`${plural(
        { count: importedCount },
        {
          one: part`Migrated ${{ count: importedCount }} thread`,
          other: part`Migrated ${{ count: importedCount }} threads`,
        },
      )}`,
    });
    return;
  }
  if (importedCount > 0 && skippedReasons.length > 0) {
    toastManager.add({
      type: "warning",
      title: gt`Migrated ${{ importedCount }} and skipped ${{ skippedCount: skippedReasons.length }}`,
      ...(firstSkipped ? { description: firstSkipped } : {}),
      timeout: 0,
    });
    return;
  }
  toastManager.add({
    type: "error",
    title: gt`No threads were migrated`,
    ...(firstSkipped ? { description: firstSkipped } : {}),
  });
}

function TargetProjectSelect({
  localProjects,
  value,
  onChange,
  autoLabel,
}: {
  readonly localProjects: ReturnType<typeof useProjects>;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly autoLabel: string;
}) {
  const gt = useGT();
  const projectMap = new Map(localProjects.map((project) => [project.id, project.title]));
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
      <span className="text-xs font-medium text-muted-foreground">
        <T>Destination project</T>
      </span>
      <Select
        value={value}
        onValueChange={(next) => {
          if (typeof next === "string") onChange(next);
        }}
      >
        <SelectTrigger size="sm" className="w-full sm:w-64" aria-label={gt`Destination project`}>
          <SelectValue>
            {(selected: string | null) =>
              !selected || selected === AUTO_TARGET_PROJECT_VALUE
                ? autoLabel
                : (projectMap.get(selected as ProjectId) ?? selected)
            }
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          <SelectItem value={AUTO_TARGET_PROJECT_VALUE}>{autoLabel}</SelectItem>
          {localProjects.map((project) => (
            <SelectItem key={project.id} value={project.id}>
              {project.title}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function SelectableThreadList({
  rows,
  total,
  cursor,
  nextCursor,
  isPending,
  error,
  loadingLabel,
  emptyLabel,
  selectedIds,
  onToggleThread,
  onTogglePage,
  onCursorChange,
}: {
  readonly rows: ReadonlyArray<ImportableThreadRow>;
  readonly total: number;
  readonly cursor: number;
  readonly nextCursor: number | null;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly loadingLabel: string;
  readonly emptyLabel: string;
  readonly selectedIds: ReadonlySet<ThreadId>;
  readonly onToggleThread: (threadId: ThreadId, checked: boolean) => void;
  readonly onTogglePage: (ids: ReadonlyArray<ThreadId>, select: boolean) => void;
  readonly onCursorChange: (nextCursor: number) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const unknownLabel = gt`Unknown`;
  const selectableIds = rows
    .filter((thread) => !thread.alreadyImported)
    .map((thread) => thread.threadId);
  const allVisibleSelected =
    selectableIds.length > 0 && selectableIds.every((id) => selectedIds.has(id));

  if (isPending && rows.length === 0) {
    return (
      <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Spinner size="sm" />
        <span>{loadingLabel}</span>
      </p>
    );
  }
  if (error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    );
  }
  if (rows.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">{emptyLabel}</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          <T>
            Showing <Var>{cursor + 1}</Var>–<Var>{cursor + rows.length}</Var> of <Var>{total}</Var>
          </T>
        </span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={selectableIds.length === 0}
          onClick={() => onTogglePage(selectableIds, !allVisibleSelected)}
        >
          {allVisibleSelected ? gt`Deselect page` : gt`Select page`}
        </Button>
      </div>

      <div className="rounded-lg border border-border/70">
        <ScrollArea className="h-64">
          <div className="divide-y divide-border/50 p-1">
            {rows.map((thread) => {
              const checked = selectedIds.has(thread.threadId);
              const updatedLabel = formatRelativeTimeLabel(thread.updatedAt, undefined, messages);
              return (
                <label
                  key={thread.threadId}
                  className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-2 text-sm hover:bg-accent/40"
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={checked}
                    onCheckedChange={(next) => onToggleThread(thread.threadId, Boolean(next))}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-foreground">{thread.title}</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {thread.alreadyImported ? (
                          <Badge variant="secondary" size="sm">
                            <T>Imported</T>
                          </Badge>
                        ) : null}
                        <Badge variant="outline" size="sm">
                          <Var>{formatProviderLabel(thread.providerInstanceId, unknownLabel)}</Var>
                        </Badge>
                      </div>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {thread.projectTitle ? (
                        <span className="truncate">{thread.projectTitle}</span>
                      ) : null}
                      {thread.projectTitle && (thread.model || updatedLabel) ? (
                        <span>·</span>
                      ) : null}
                      {thread.model ? (
                        <span className="truncate font-mono">{thread.model}</span>
                      ) : null}
                      {thread.model && updatedLabel ? <span>·</span> : null}
                      {updatedLabel ? <span>{updatedLabel}</span> : null}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </ScrollArea>
      </div>

      {(cursor > 0 || nextCursor !== null) && (
        <div className="flex items-center justify-between">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={cursor === 0}
            onClick={() => onCursorChange(Math.max(0, cursor - PAGE_LIMIT))}
          >
            <T>Previous</T>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={nextCursor === null}
            onClick={() => {
              if (nextCursor !== null) onCursorChange(nextCursor);
            }}
          >
            <T>Next</T>
          </Button>
        </div>
      )}
    </div>
  );
}

function LocalT3ImportTab({
  environmentId,
  initialTargetProjectId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialTargetProjectId?: ProjectId | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const allProjects = useProjects();
  const localProjects = allProjects.filter((project) => project.environmentId === environmentId);

  const [databasePathInput, setDatabasePathInput] = useState("");
  const [appliedDatabasePath, setAppliedDatabasePath] = useState<string | undefined>(undefined);
  const [projectFilter, setProjectFilter] = useState<string>(ALL_PROJECTS_VALUE);
  const [searchText, setSearchText] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<ThreadId>>(() => new Set());
  const [targetProjectId, setTargetProjectId] = useState<string>(
    initialTargetProjectId ?? AUTO_TARGET_PROJECT_VALUE,
  );
  const [isImporting, setIsImporting] = useState(false);

  const debouncedSearch = useDebouncedValue(searchText.trim(), 200);
  const canImport = useAtomValue(
    externalThreadImportEnvironment.localT3Import.permissionAtom(environmentId),
  );
  const importThreads = useAtomCommand(externalThreadImportEnvironment.localT3Import, {
    reportFailure: false,
  });

  const scan = useEnvironmentQuery(
    externalThreadImportEnvironment.localT3Scan({
      environmentId,
      input: appliedDatabasePath !== undefined ? { databasePath: appliedDatabasePath } : {},
    }),
  );
  const scanAvailable = scan.data?.available === true;
  const threadsQuery = useEnvironmentQuery(
    scanAvailable
      ? externalThreadImportEnvironment.localT3ListThreads({
          environmentId,
          input: {
            ...(appliedDatabasePath !== undefined ? { databasePath: appliedDatabasePath } : {}),
            ...(projectFilter !== ALL_PROJECTS_VALUE
              ? { projectId: projectFilter as ProjectId }
              : {}),
            ...(debouncedSearch.length > 0 ? { search: debouncedSearch } : {}),
            includeArchived,
            cursor,
            limit: PAGE_LIMIT,
          },
        })
      : null,
  );

  const applyDatabasePath = (rawValue: string) => {
    const trimmed = rawValue.trim();
    const nextPath = trimmed.length > 0 ? trimmed : undefined;
    if (nextPath === appliedDatabasePath) {
      scan.refresh();
      return;
    }
    setAppliedDatabasePath(nextPath);
    setProjectFilter(ALL_PROJECTS_VALUE);
    setCursor(0);
    setSelectedIds(new Set());
  };

  const sourceProjects = scan.data?.projects ?? [];
  const sourceProjectTitles = new Map(
    sourceProjects.map((project) => [project.projectId, project.title]),
  );
  const rows: ReadonlyArray<ImportableThreadRow> = (threadsQuery.data?.threads ?? []).map(
    (thread) => ({
      threadId: thread.threadId,
      title: thread.title,
      providerInstanceId: thread.providerInstanceId,
      projectTitle: thread.projectTitle,
      model: thread.model,
      updatedAt: thread.updatedAt,
      alreadyImported: thread.alreadyImported,
    }),
  );

  const handleImport = async () => {
    if (!canImport || isImporting || selectedIds.size === 0) return;
    setIsImporting(true);
    try {
      const result = await importThreads({
        environmentId,
        input: {
          ...(appliedDatabasePath !== undefined ? { databasePath: appliedDatabasePath } : {}),
          threadIds: [...selectedIds],
          ...(targetProjectId !== AUTO_TARGET_PROJECT_VALUE
            ? { targetProjectId: targetProjectId as ProjectId }
            : { createMissingProjects: true }),
        },
      });
      if (result._tag === "Success") {
        setSelectedIds(new Set());
        threadsQuery.refresh();
        showImportToast(
          gt,
          result.value.imported.filter((item) => item.created).length ||
            result.value.imported.length,
          result.value.skipped.map((item) => item.reason),
        );
      } else if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not migrate threads`,
            ...(error instanceof Error ? { description: error.message } : {}),
          }),
        );
      }
    } catch (error) {
      setIsImporting(false);
      throw error;
    }
    setIsImporting(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-center"
        onSubmit={(event) => {
          event.preventDefault();
          applyDatabasePath(databasePathInput);
        }}
      >
        <Input
          size="sm"
          className="flex-1"
          value={databasePathInput}
          onChange={(event) => setDatabasePathInput(event.target.value)}
          placeholder={gt`Path to statev2.sqlite (defaults to ~/.t3/userdata/statev2.sqlite)`}
          aria-label={gt`Local database path`}
        />
        <div className="flex shrink-0 items-center gap-1.5">
          <Button type="submit" size="sm" variant="outline">
            <T>Load</T>
          </Button>
          {appliedDatabasePath !== undefined || databasePathInput.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDatabasePathInput("");
                applyDatabasePath("");
              }}
            >
              <T>Default</T>
            </Button>
          ) : null}
        </div>
      </form>

      {scan.isPending && scan.data === null ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="sm" />
          <T>Checking local database…</T>
        </p>
      ) : scan.error ? (
        <p role="alert" className="text-sm text-destructive">
          {scan.error}
        </p>
      ) : !scan.data?.available ? (
        <p className="text-sm text-muted-foreground">
          {scan.data?.reason ?? gt`No local database was found on this machine.`}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="truncate font-mono">{scan.data.databasePath}</span>
            {scan.data.migrationHead !== null ? (
              <Badge variant="outline" size="sm">
                <T>
                  Schema v<Var>{scan.data.migrationHead}</Var>
                </T>
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Select
              value={projectFilter}
              onValueChange={(next) => {
                if (typeof next !== "string") return;
                setProjectFilter(next);
                setCursor(0);
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-52"
                aria-label={gt`Filter by project`}
              >
                <SelectValue>
                  {(selected: string | null) =>
                    !selected || selected === ALL_PROJECTS_VALUE
                      ? gt`All projects`
                      : (sourceProjectTitles.get(selected as ProjectId) ?? selected)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                <SelectItem value={ALL_PROJECTS_VALUE}>{gt`All projects`}</SelectItem>
                {sourceProjects.map((project) => (
                  <SelectItem key={project.projectId} value={project.projectId}>
                    {`${project.title} (${project.threadCount})`}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>

            <Input
              size="sm"
              className="flex-1"
              value={searchText}
              onChange={(event) => {
                setSearchText(event.target.value);
                setCursor(0);
              }}
              placeholder={gt`Search thread titles…`}
              aria-label={gt`Search thread titles`}
            />

            <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
              <Checkbox
                checked={includeArchived}
                onCheckedChange={(checked) => {
                  setIncludeArchived(Boolean(checked));
                  setCursor(0);
                }}
              />
              <T>Archived</T>
            </label>
          </div>

          <SelectableThreadList
            rows={rows}
            total={threadsQuery.data?.total ?? rows.length}
            cursor={cursor}
            nextCursor={threadsQuery.data?.nextCursor ?? null}
            isPending={threadsQuery.isPending}
            error={threadsQuery.error}
            loadingLabel={gt`Loading threads…`}
            emptyLabel={gt`No matching threads found.`}
            selectedIds={selectedIds}
            onToggleThread={(threadId, checked) =>
              setSelectedIds((prev) => toggleSetItem(prev, threadId, checked))
            }
            onTogglePage={(ids, select) =>
              setSelectedIds((prev) => {
                const next = new Set(prev);
                for (const id of ids) {
                  if (select) next.add(id);
                  else next.delete(id);
                }
                return next;
              })
            }
            onCursorChange={setCursor}
          />

          <TargetProjectSelect
            localProjects={localProjects}
            value={targetProjectId}
            onChange={setTargetProjectId}
            autoLabel={gt`Auto-match or add folder`}
          />
        </>
      )}

      <DialogFooter className="mt-1">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!canImport || isImporting || selectedIds.size === 0}
          onClick={() => void handleImport()}
        >
          {isImporting ? (
            <T>Migrating…</T>
          ) : selectedIds.size === 0 ? (
            <T>Migrate threads</T>
          ) : (
            gt`${plural(
              { count: selectedIds.size },
              {
                one: part`Migrate ${{ count: selectedIds.size }} thread`,
                other: part`Migrate ${{ count: selectedIds.size }} threads`,
              },
            )}`
          )}
        </Button>
      </DialogFooter>
    </div>
  );
}

function PeerImportTab({
  environmentId,
  initialPeerEnvironmentId,
  initialTargetProjectId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialPeerEnvironmentId?: EnvironmentId | undefined;
  readonly initialTargetProjectId?: ProjectId | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const allProjects = useProjects();
  const localProjects = allProjects.filter((project) => project.environmentId === environmentId);

  const linksQuery = useEnvironmentQuery(
    peerLinkEnvironment.list({ environmentId, input: {} }),
    messages,
  );
  const links = linksQuery.data?.links ?? [];

  const [pickedPeerId, setPickedPeerId] = useState<EnvironmentId | null>(
    initialPeerEnvironmentId ?? null,
  );
  const activePeerId =
    pickedPeerId ??
    links.find((link) => link.status === "reachable")?.environmentId ??
    links[0]?.environmentId ??
    null;

  const [projectFilter, setProjectFilter] = useState<string>(ALL_PROJECTS_VALUE);
  const [searchText, setSearchText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<ThreadId>>(() => new Set());
  const [targetProjectId, setTargetProjectId] = useState<string>(
    initialTargetProjectId ?? AUTO_TARGET_PROJECT_VALUE,
  );
  const [isImporting, setIsImporting] = useState(false);

  const debouncedSearch = useDebouncedValue(searchText.trim(), 200);
  const canImport = useAtomValue(
    externalThreadImportEnvironment.peerImport.permissionAtom(environmentId),
  );
  const importThreads = useAtomCommand(externalThreadImportEnvironment.peerImport, {
    reportFailure: false,
  });

  const peerProjectsQuery = useEnvironmentQuery(
    activePeerId !== null
      ? externalThreadImportEnvironment.peerListProjects({
          environmentId,
          input: { peerEnvironmentId: activePeerId },
        })
      : null,
  );
  const peerThreadsQuery = useEnvironmentQuery(
    activePeerId !== null
      ? externalThreadImportEnvironment.peerListThreads({
          environmentId,
          input: {
            peerEnvironmentId: activePeerId,
            ...(projectFilter !== ALL_PROJECTS_VALUE
              ? { projectId: projectFilter as ProjectId }
              : {}),
            ...(debouncedSearch.length > 0 ? { search: debouncedSearch } : {}),
            cursor,
            limit: PAGE_LIMIT,
          },
        })
      : null,
  );

  const peerLabels = new Map(links.map((link) => [link.environmentId, link.label]));
  const peerProjects = peerProjectsQuery.data?.projects ?? [];
  const peerProjectTitles = new Map(
    peerProjects.map((project) => [project.projectId, project.title]),
  );
  const rows: ReadonlyArray<ImportableThreadRow> = (peerThreadsQuery.data?.threads ?? []).map(
    (thread) => ({
      threadId: thread.threadId,
      title: thread.title,
      providerInstanceId: thread.providerInstanceId,
      projectTitle: peerProjectTitles.get(thread.projectId),
      model: thread.model,
      updatedAt: thread.updatedAt,
      alreadyImported: thread.alreadyImported,
    }),
  );

  const handleImport = async () => {
    if (!canImport || isImporting || activePeerId === null || selectedIds.size === 0) return;
    setIsImporting(true);
    try {
      const result = await importThreads({
        environmentId,
        input: {
          peerEnvironmentId: activePeerId,
          threadIds: [...selectedIds],
          ...(targetProjectId !== AUTO_TARGET_PROJECT_VALUE
            ? { targetProjectId: targetProjectId as ProjectId }
            : { createMissingProjects: true }),
        },
      });
      if (result._tag === "Success") {
        setSelectedIds(new Set());
        peerThreadsQuery.refresh();
        showImportToast(
          gt,
          result.value.imported.filter((item) => item.created).length ||
            result.value.imported.length,
          result.value.skipped.map((item) => item.reason),
        );
      } else if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not pull threads`,
            ...(error instanceof Error ? { description: error.message } : {}),
          }),
        );
      }
    } catch (error) {
      setIsImporting(false);
      throw error;
    }
    setIsImporting(false);
  };

  return (
    <div className="flex flex-col gap-3">
      {linksQuery.isPending && links.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="sm" />
          <T>Loading linked machines…</T>
        </p>
      ) : linksQuery.error ? (
        <p role="alert" className="text-sm text-destructive">
          {linksQuery.error}
        </p>
      ) : links.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {gt`No linked machines found.`}{" "}
          <Link to="/settings/connections" className="underline" onClick={onClose}>
            {gt`Link one in Settings`}
          </Link>
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            <T>
              Pulling copies conversation history to this machine without closing or modifying the
              remote thread.
            </T>
          </p>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Select
              value={activePeerId ?? ""}
              onValueChange={(next) => {
                if (typeof next !== "string" || !next) return;
                setPickedPeerId(next as EnvironmentId);
                setProjectFilter(ALL_PROJECTS_VALUE);
                setSelectedIds(new Set());
                setCursor(0);
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-48" aria-label={gt`Linked machine`}>
                <SelectValue>
                  {(selected: string | null) =>
                    selected
                      ? (peerLabels.get(selected as EnvironmentId) ?? selected)
                      : gt`Pick machine`
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {links.map((link) => (
                  <SelectItem key={link.environmentId} value={link.environmentId}>
                    {link.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>

            <Select
              value={projectFilter}
              onValueChange={(next) => {
                if (typeof next !== "string") return;
                setProjectFilter(next);
                setCursor(0);
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-48" aria-label={gt`Remote project`}>
                <SelectValue>
                  {(selected: string | null) =>
                    !selected || selected === ALL_PROJECTS_VALUE
                      ? gt`All projects`
                      : (peerProjectTitles.get(selected as ProjectId) ?? selected)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                <SelectItem value={ALL_PROJECTS_VALUE}>{gt`All projects`}</SelectItem>
                {peerProjects.map((project) => (
                  <SelectItem key={project.projectId} value={project.projectId}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>

            <Input
              size="sm"
              className="flex-1"
              value={searchText}
              onChange={(event) => {
                setSearchText(event.target.value);
                setCursor(0);
              }}
              placeholder={gt`Search remote titles…`}
              aria-label={gt`Search remote titles`}
            />
          </div>

          <SelectableThreadList
            rows={rows}
            total={peerThreadsQuery.data?.total ?? rows.length}
            cursor={cursor}
            nextCursor={peerThreadsQuery.data?.nextCursor ?? null}
            isPending={peerThreadsQuery.isPending}
            error={peerThreadsQuery.error}
            loadingLabel={gt`Loading remote threads…`}
            emptyLabel={gt`No remote threads matched.`}
            selectedIds={selectedIds}
            onToggleThread={(threadId, checked) =>
              setSelectedIds((prev) => toggleSetItem(prev, threadId, checked))
            }
            onTogglePage={(ids, select) =>
              setSelectedIds((prev) => {
                const next = new Set(prev);
                for (const id of ids) {
                  if (select) next.add(id);
                  else next.delete(id);
                }
                return next;
              })
            }
            onCursorChange={setCursor}
          />

          <TargetProjectSelect
            localProjects={localProjects}
            value={targetProjectId}
            onChange={setTargetProjectId}
            autoLabel={gt`Auto-match local repository`}
          />
        </>
      )}

      <DialogFooter className="mt-1">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!canImport || isImporting || activePeerId === null || selectedIds.size === 0}
          onClick={() => void handleImport()}
        >
          {isImporting ? (
            <T>Pulling…</T>
          ) : selectedIds.size === 0 ? (
            <T>Pull threads</T>
          ) : (
            gt`${plural(
              { count: selectedIds.size },
              {
                one: part`Pull ${{ count: selectedIds.size }} thread`,
                other: part`Pull ${{ count: selectedIds.size }} threads`,
              },
            )}`
          )}
        </Button>
      </DialogFooter>
    </div>
  );
}

function CliSessionsImportTab({
  environmentId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const allProjects = useProjects();
  const localProjects = allProjects.filter((project) => project.environmentId === environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const scanQuery = useEnvironmentQuery(agentSessionScan({ environmentId, input: {} }), messages);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const importSessions = useAtomCommand(agentSessionImport, { reportFailure: false });

  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [isImporting, setIsImporting] = useState(false);

  const candidates = scanQuery.data?.candidates ?? [];

  const handleImport = async () => {
    if (!canOperate || isImporting || selectedPaths.size === 0) return;
    setIsImporting(true);
    let totalImported = 0;
    const errors: Array<string> = [];
    try {
      for (const candidate of candidates) {
        if (!selectedPaths.has(candidate.path)) continue;
        const matched = localProjects.find(
          (project) =>
            normalizeProjectPathForComparison(project.workspaceRoot) ===
            normalizeProjectPathForComparison(candidate.path),
        );
        let projectId = matched?.id ?? candidate.projectId;
        if (projectId === undefined) {
          const nextId = newProjectId();
          const created = await createProject({
            environmentId,
            input: {
              projectId: nextId,
              commandId: CommandId.make(`import-dialog:project:create:${nextId}`),
              title: candidate.title,
              workspaceRoot: candidate.path,
              createWorkspaceRootIfMissing: false,
              defaultModelSelection: null,
            },
          });
          if (created._tag !== "Success") {
            if (!isAtomCommandInterrupted(created)) {
              const err = squashAtomCommandFailure(created);
              errors.push(err instanceof Error ? err.message : candidate.title);
            }
            continue;
          }
          projectId = nextId;
        }
        const imported = await importSessions({
          environmentId,
          input: { projectId, expectedWorkspaceRoot: candidate.path },
        });
        if (imported._tag === "Success") {
          totalImported += imported.value.importedCount;
        } else if (!isAtomCommandInterrupted(imported)) {
          const err = squashAtomCommandFailure(imported);
          errors.push(err instanceof Error ? err.message : candidate.title);
        }
      }
      setSelectedPaths(new Set());
      scanQuery.refresh();
      showImportToast(gt, totalImported, errors);
    } catch (error) {
      setIsImporting(false);
      throw error;
    }
    setIsImporting(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          <T>Scan local Claude Code, Codex, and Pi provider sessions by project folder.</T>
        </span>
        <Link
          to="/welcome"
          hash={`projects:${environmentId}`}
          className="underline"
          onClick={onClose}
        >
          <T>Open full onboarding importer</T>
        </Link>
      </div>

      {scanQuery.isPending && candidates.length === 0 ? (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Spinner size="sm" />
          <T>Scanning provider sessions…</T>
        </p>
      ) : scanQuery.error ? (
        <p role="alert" className="text-sm text-destructive">
          {scanQuery.error}
        </p>
      ) : candidates.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          <T>No recent Claude Code, Codex, or Pi sessions were found.</T>
        </p>
      ) : (
        <div className="rounded-lg border border-border/70">
          <ScrollArea className="h-64">
            <div className="divide-y divide-border/50 p-1">
              {candidates.map((candidate) => {
                const checked = selectedPaths.has(candidate.path);
                const updatedLabel = candidate.lastActiveAt
                  ? formatRelativeTimeLabel(candidate.lastActiveAt, undefined, messages)
                  : "";
                return (
                  <label
                    key={candidate.path}
                    className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-2 text-sm hover:bg-accent/40"
                  >
                    <Checkbox
                      className="mt-0.5"
                      checked={checked}
                      onCheckedChange={(next) =>
                        setSelectedPaths((prev) =>
                          toggleSetItem(prev, candidate.path, Boolean(next)),
                        )
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground">
                          {candidate.title}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {candidate.alreadyImported ? (
                            <Badge variant="secondary" size="sm">
                              <T>In workspace</T>
                            </Badge>
                          ) : null}
                          {candidate.sources.map((source) => (
                            <Badge key={source} variant="outline" size="sm">
                              <Var>{CLI_SOURCE_LABELS[source]}</Var>
                            </Badge>
                          ))}
                        </div>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="truncate font-mono">{candidate.path}</span>
                        <span>·</span>
                        <span>
                          {gt`${plural(
                            { count: candidate.threadCount },
                            {
                              one: part`${{ count: candidate.threadCount }} session`,
                              other: part`${{ count: candidate.threadCount }} sessions`,
                            },
                          )}`}
                        </span>
                        {updatedLabel ? (
                          <>
                            <span>·</span>
                            <span>{updatedLabel}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </ScrollArea>
        </div>
      )}

      <DialogFooter className="mt-1">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!canOperate || isImporting || selectedPaths.size === 0}
          onClick={() => void handleImport()}
        >
          {isImporting ? (
            <T>Migrating…</T>
          ) : selectedPaths.size === 0 ? (
            <T>Migrate provider sessions</T>
          ) : (
            gt`${plural(
              { count: selectedPaths.size },
              {
                one: part`Migrate ${{ count: selectedPaths.size }} project`,
                other: part`Migrate ${{ count: selectedPaths.size }} projects`,
              },
            )}`
          )}
        </Button>
      </DialogFooter>
    </div>
  );
}

function ImportThreadsDialog({
  request,
  onClose,
}: {
  readonly request: ImportThreadsDialogRequest;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const environmentLabel =
    environments.find((env) => env.environmentId === request.environmentId)?.label ??
    gt`this machine`;
  const [tab, setTab] = useState<ImportThreadsTab>(request.initialTab);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Migrate threads</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Migrate conversations from threads or providers into <Var>{environmentLabel}</Var>{" "}
              without altering the source.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <ToggleGroup
              aria-label={gt`Migration source`}
              className="w-full *:flex-1"
              value={[tab]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "local-t3" || value === "peer" || value === "cli") {
                  setTab(value);
                }
              }}
            >
              <Toggle value="local-t3">
                <T>Local database</T>
              </Toggle>
              <Toggle value="peer">
                <T>Linked machine</T>
              </Toggle>
              <Toggle value="cli">
                <T>Provider sessions</T>
              </Toggle>
            </ToggleGroup>

            {tab === "local-t3" ? (
              <LocalT3ImportTab
                environmentId={request.environmentId}
                initialTargetProjectId={request.targetProjectId}
                onClose={onClose}
              />
            ) : tab === "peer" ? (
              <PeerImportTab
                environmentId={request.environmentId}
                initialPeerEnvironmentId={request.peerEnvironmentId}
                initialTargetProjectId={request.targetProjectId}
                onClose={onClose}
              />
            ) : (
              <CliSessionsImportTab environmentId={request.environmentId} onClose={onClose} />
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function ImportThreadsDialogHost() {
  const request = useAtomValue(importThreadsDialogAtom);
  if (request === null) return null;
  return (
    <DialogWindow key={request.id} onWindowClosed={closeImportThreadsDialog}>
      <ImportThreadsDialog request={request} onClose={closeImportThreadsDialog} />
    </DialogWindow>
  );
}
