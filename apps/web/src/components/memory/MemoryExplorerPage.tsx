import { thrownErrorMessage } from "@deva/client-runtime/errors";
import {
  buildMemoryGraphViewModel,
  type MemoryGraphLayer,
} from "@deva/client-runtime/state/memoryGraph";
import { squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type KiokuFactType,
  type KiokuGitSyncState,
  type KiokuGitSyncStatus,
  type KiokuMemoryGraphSnapshot,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  BrainIcon,
  GitBranchIcon,
  NetworkIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { memoryGraphEnvironment } from "~/state/memoryGraph";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { MemoryEditorDrawer, type MemoryDrawerMode } from "./MemoryEditorDrawer";
import { MemoryGraphCanvas } from "./MemoryGraphCanvas";

const ALL_VALUE = "__all__";
const GRAPH_QUERY_INPUT = { allScopes: true, includeRetired: true } as const;
const FALSE_PERMISSION_ATOM = Atom.make(false);

const FACT_TYPE_FILTERS: ReadonlyArray<{
  readonly value: KiokuFactType | "all";
  readonly label: string;
}> = [
  { value: "all", label: msg("All types") },
  { value: "decision", label: msg("Decision") },
  { value: "project", label: msg("Project") },
  { value: "reference", label: msg("Reference") },
  { value: "user", label: msg("User") },
];

const GIT_SYNC_LABELS: Readonly<Record<KiokuGitSyncState, string>> = {
  clean: msg("Synced"),
  uncommitted: msg("Uncommitted"),
  behind: msg("Behind"),
  diverged: msg("Diverged"),
  unavailable: msg("Sync unavailable"),
};

function gitSyncBadgeVariant(
  state: KiokuGitSyncState,
): "success" | "warning" | "info" | "error" | "secondary" {
  switch (state) {
    case "clean":
      return "success";
    case "uncommitted":
      return "warning";
    case "behind":
      return "info";
    case "diverged":
      return "error";
    case "unavailable":
      return "secondary";
  }
}

function isSnapshotEmpty(snapshot: KiokuMemoryGraphSnapshot): boolean {
  return (
    snapshot.facts.length === 0 &&
    snapshot.problems.length === 0 &&
    snapshot.sirkeLoops.length === 0
  );
}

function formatGitSyncCountSuffix(gitSync: KiokuGitSyncStatus): string {
  const parts: Array<string> = [];
  if (gitSync.uncommittedCount > 0) parts.push(`${gitSync.uncommittedCount}*`);
  if (gitSync.behindCount > 0) parts.push(`↓${gitSync.behindCount}`);
  if (gitSync.aheadCount > 0) parts.push(`↑${gitSync.aheadCount}`);
  return parts.length > 0 ? ` (${parts.join(" ")})` : "";
}

type MemoryGraphState = typeof memoryGraphEnvironment;

interface MemoryExplorerEnvironmentOption {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

interface MemoryExplorerWorkspaceProps {
  readonly environments: ReadonlyArray<MemoryExplorerEnvironmentOption>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly memoryState: MemoryGraphState;
}

function MemoryExplorerWorkspace({
  environments,
  primaryEnvironmentId,
  memoryState,
}: MemoryExplorerWorkspaceProps) {
  const gt = useGT();
  const messages = useMessages();
  const retiredSwitchId = useId();

  const [pickedEnvironmentId, setPickedEnvironmentId] = useState<EnvironmentId | null>(null);
  const environmentId =
    pickedEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === pickedEnvironmentId)
      ? pickedEnvironmentId
      : (environments.find((environment) => environment.environmentId === primaryEnvironmentId)
          ?.environmentId ??
        environments[0]?.environmentId ??
        null);

  const [layer, setLayer] = useState<MemoryGraphLayer>("facts");
  const [searchQuery, setSearchQuery] = useState("");
  const [accountFilter, setAccountFilter] = useState(ALL_VALUE);
  const [repoFilter, setRepoFilter] = useState(ALL_VALUE);
  const [factTypeFilter, setFactTypeFilter] = useState<KiokuFactType | "all">("all");
  const [tagFilter, setTagFilter] = useState(ALL_VALUE);
  const [includeRetired, setIncludeRetired] = useState(false);
  const [drawerMode, setDrawerMode] = useState<MemoryDrawerMode | null>(null);
  const [isSyncingGit, setIsSyncingGit] = useState(false);
  const [isLoadingSample, setIsLoadingSample] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const graphQuery = useEnvironmentQuery(
    environmentId === null ? null : memoryState.graph({ environmentId, input: GRAPH_QUERY_INPUT }),
  );
  const canUpsertFact = useAtomValue(
    environmentId === null
      ? FALSE_PERMISSION_ATOM
      : memoryState.upsertFact.permissionAtom(environmentId),
  );
  const canSyncGit = useAtomValue(
    environmentId === null
      ? FALSE_PERMISSION_ATOM
      : memoryState.syncGit.permissionAtom(environmentId),
  );

  const syncGit = useAtomCommand(memoryState.syncGit, { reportFailure: false });
  const loadSampleGraph = useAtomCommand(memoryState.loadSampleGraph, {
    reportFailure: false,
  });

  const snapshot = graphQuery.data;
  const viewModel =
    snapshot === null
      ? null
      : buildMemoryGraphViewModel(snapshot, {
          layer,
          query: searchQuery,
          ...(accountFilter === ALL_VALUE ? {} : { account: accountFilter }),
          ...(repoFilter === ALL_VALUE ? {} : { repo: repoFilter }),
          factType: factTypeFilter,
          ...(tagFilter === ALL_VALUE ? {} : { tag: tagFilter }),
          includeRetired,
        });

  const gitSync: KiokuGitSyncStatus = snapshot?.gitSync ?? {
    state: "unavailable",
    uncommittedCount: 0,
    behindCount: 0,
    aheadCount: 0,
  };
  const emptySnapshot = snapshot !== null && isSnapshotEmpty(snapshot);
  const isFallback = snapshot?.source === "fallback";
  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    accountFilter !== ALL_VALUE ||
    repoFilter !== ALL_VALUE ||
    factTypeFilter !== "all" ||
    tagFilter !== ALL_VALUE ||
    includeRetired;

  const selectedNodeId = drawerMode?.kind === "node" ? drawerMode.nodeId : null;
  const selectedTypeLabel =
    FACT_TYPE_FILTERS.find((item) => item.value === factTypeFilter)?.label ?? msg("All types");

  const activeEnvironment = environments.find(
    (environment) => environment.environmentId === environmentId,
  );

  const handleSyncGit = async () => {
    if (environmentId === null) return;
    setActionError(null);
    setIsSyncingGit(true);
    const result = await syncGit({ environmentId, input: {} });
    setIsSyncingGit(false);
    if (result._tag === "Failure") {
      setActionError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Failed to sync Kioku memory repository.`,
      );
    }
  };

  const handleLoadSample = async () => {
    if (environmentId === null) return;
    setActionError(null);
    setIsLoadingSample(true);
    const result = await loadSampleGraph({
      environmentId,
      input: {
        ...(accountFilter === ALL_VALUE ? {} : { account: accountFilter }),
        ...(repoFilter === ALL_VALUE ? {} : { repo: repoFilter }),
      },
    });
    setIsLoadingSample(false);
    if (result._tag === "Failure") {
      setActionError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Failed to load sample mindmap.`,
      );
    }
  };

  const resetFilters = () => {
    setSearchQuery("");
    setAccountFilter(ALL_VALUE);
    setRepoFilter(ALL_VALUE);
    setFactTypeFilter("all");
    setTagFilter(ALL_VALUE);
    setIncludeRetired(false);
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("memory", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Memory mindmap breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Memory Mindmap</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          {environments.length > 1 && environmentId !== null ? (
            <div className="w-auto max-w-60 shrink-0">
              <Select
                value={environmentId}
                onValueChange={(value) => {
                  if (value !== null) {
                    setPickedEnvironmentId(value);
                    setDrawerMode(null);
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={gt({ context: "a Deva Code server to pick" })`Environment`}
                >
                  <SelectValue>{activeEnvironment?.label ?? environmentId}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {environments.map((environment) => (
                    <SelectItem key={environment.environmentId} value={environment.environmentId}>
                      {environment.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}

          {environmentId !== null ? (
            <div className="flex shrink-0 items-center gap-2">
              {!canUpsertFact ? (
                <Badge variant="secondary" size="sm" data-testid="memory-readonly-badge">
                  <T>Read-only</T>
                </Badge>
              ) : null}

              <div
                data-testid="memory-git-sync-status"
                data-sync-state={gitSync.state}
                className="flex items-center gap-1.5"
              >
                <Badge variant={gitSyncBadgeVariant(gitSync.state)} size="sm">
                  <GitBranchIcon />
                  {`${messages(GIT_SYNC_LABELS[gitSync.state])}${formatGitSyncCountSuffix(gitSync)}`}
                </Badge>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canSyncGit || isSyncingGit}
                  onClick={() => void handleSyncGit()}
                >
                  <RefreshCwIcon />
                  <T>Sync</T>
                </Button>
              </div>

              <Button
                size="sm"
                variant="default"
                disabled={!canUpsertFact}
                onClick={() => setDrawerMode({ kind: "create-fact" })}
              >
                <PlusIcon />
                <T>New Fact</T>
              </Button>
            </div>
          ) : null}
        </WorkspacePageHeader>

        {environmentId === null ? (
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BrainIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No environment connected</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Connect an environment to inspect and edit its Kioku memory mindmap.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/80 bg-muted/20 px-4 py-2">
              <ToggleGroup
                variant="segmented"
                size="sm"
                aria-label={gt`Memory graph layer`}
                value={[layer]}
                onValueChange={(next) => {
                  const picked = next[0];
                  if (picked === "facts" || picked === "attempts" || picked === "combined") {
                    setLayer(picked);
                  }
                }}
              >
                <Toggle value="facts">
                  <T>Facts Mindmap</T>
                </Toggle>
                <Toggle value="attempts">
                  <T>Attempts &amp; Sirke Tree</T>
                </Toggle>
                <Toggle value="combined">
                  <T>Combined</T>
                </Toggle>
              </ToggleGroup>

              <div className="min-w-44 flex-1 max-w-72">
                <Input
                  size="sm"
                  type="search"
                  value={searchQuery}
                  aria-label={gt`Search memory`}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={gt`Search facts, problems, tags…`}
                />
              </div>

              <div className="w-36 shrink-0">
                <Select
                  value={accountFilter}
                  onValueChange={(value) => {
                    if (value !== null) setAccountFilter(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Filter by account`}>
                    <SelectValue>
                      {accountFilter === ALL_VALUE ? gt`All accounts` : accountFilter}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={ALL_VALUE}>
                      <T>All accounts</T>
                    </SelectItem>
                    {(viewModel?.availableAccounts ?? []).map((account) => (
                      <SelectItem key={account} value={account}>
                        {account}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="w-36 shrink-0">
                <Select
                  value={repoFilter}
                  onValueChange={(value) => {
                    if (value !== null) setRepoFilter(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Filter by repository`}>
                    <SelectValue>
                      {repoFilter === ALL_VALUE ? gt`All repos` : repoFilter}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={ALL_VALUE}>
                      <T>All repos</T>
                    </SelectItem>
                    {(viewModel?.availableRepos ?? []).map((repo) => (
                      <SelectItem key={repo} value={repo}>
                        {repo}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="w-32 shrink-0">
                <Select
                  value={factTypeFilter}
                  onValueChange={(value) => {
                    if (value !== null) setFactTypeFilter(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Filter by fact type`}>
                    <SelectValue>{messages(selectedTypeLabel)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {FACT_TYPE_FILTERS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {messages(option.label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="w-36 shrink-0">
                <Select
                  value={tagFilter}
                  onValueChange={(value) => {
                    if (value !== null) setTagFilter(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Filter by tag`}>
                    <SelectValue>{tagFilter === ALL_VALUE ? gt`All tags` : tagFilter}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={ALL_VALUE}>
                      <T>All tags</T>
                    </SelectItem>
                    {(viewModel?.availableTags ?? []).map((tag) => (
                      <SelectItem key={tag} value={tag}>
                        {tag}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="flex shrink-0 items-center gap-2 pl-1">
                <Switch
                  id={retiredSwitchId}
                  size="sm"
                  checked={includeRetired}
                  onCheckedChange={setIncludeRetired}
                />
                <label
                  htmlFor={retiredSwitchId}
                  className="cursor-pointer select-none text-xs text-muted-foreground"
                >
                  <T>Show retired</T>
                </label>
              </div>

              {hasActiveFilters ? (
                <Button size="sm" variant="ghost" onClick={resetFilters}>
                  <RotateCcwIcon />
                  <T>Reset</T>
                </Button>
              ) : null}
            </div>

            {isFallback ? (
              <div
                data-testid="memory-fallback-banner"
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-4 py-1.5 text-xs text-muted-foreground"
              >
                <div className="flex items-center gap-2">
                  <Badge variant="info" size="sm">
                    <T>Local preview</T>
                  </Badge>
                  <span>
                    <T>
                      Showing local in-memory preview data because this server does not yet expose
                      Kioku memory RPCs.
                    </T>
                  </span>
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={isLoadingSample}
                  onClick={() => void handleLoadSample()}
                >
                  <NetworkIcon />
                  <T>Load sample mindmap</T>
                </Button>
              </div>
            ) : null}

            {actionError !== null || graphQuery.error !== null ? (
              <div
                role="alert"
                className="shrink-0 border-b border-destructive/30 bg-destructive/5 px-4 py-2 text-xs text-destructive"
              >
                {actionError ?? graphQuery.error}
              </div>
            ) : null}

            <div className="flex min-h-0 min-w-0 flex-1">
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                {snapshot === null && graphQuery.isPending ? (
                  <p className="p-6 text-sm text-muted-foreground" role="status">
                    <T>Loading memory mindmap…</T>
                  </p>
                ) : snapshot === null ? (
                  <Empty className="flex-1">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <BrainIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        <T>Memory graph unavailable</T>
                      </EmptyTitle>
                      <EmptyDescription>
                        <T>Refresh to try loading the Kioku memory snapshot again.</T>
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      <Button size="sm" variant="outline" onClick={() => graphQuery.refresh()}>
                        <RefreshCwIcon />
                        <T>Retry</T>
                      </Button>
                    </EmptyContent>
                  </Empty>
                ) : emptySnapshot ? (
                  <Empty className="flex-1">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <BrainIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        <T>No memory entries yet</T>
                      </EmptyTitle>
                      <EmptyDescription>
                        <T>
                          Create a new fact or load the sample mindmap to explore facts, attempts,
                          and Sirke beams.
                        </T>
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent className="flex-row justify-center">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isLoadingSample}
                        onClick={() => void handleLoadSample()}
                      >
                        <NetworkIcon />
                        <T>Load sample mindmap</T>
                      </Button>
                      <Button
                        size="sm"
                        disabled={!canUpsertFact}
                        onClick={() => setDrawerMode({ kind: "create-fact" })}
                      >
                        <PlusIcon />
                        <T>New Fact</T>
                      </Button>
                    </EmptyContent>
                  </Empty>
                ) : viewModel !== null && viewModel.nodes.length === 0 ? (
                  <Empty className="flex-1">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <BrainIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        <T>No matching memory nodes</T>
                      </EmptyTitle>
                      <EmptyDescription>
                        <T>
                          No nodes match the current filters on the <Var>{layer}</Var> layer.
                        </T>
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      <Button size="sm" variant="outline" onClick={resetFilters}>
                        <RotateCcwIcon />
                        <T>Reset filters</T>
                      </Button>
                    </EmptyContent>
                  </Empty>
                ) : viewModel !== null ? (
                  <MemoryGraphCanvas
                    viewModel={viewModel}
                    selectedNodeId={selectedNodeId}
                    onSelectNode={(nodeId) =>
                      setDrawerMode(nodeId === null ? null : { kind: "node", nodeId })
                    }
                  />
                ) : null}
              </div>

              {snapshot !== null && drawerMode !== null ? (
                <MemoryEditorDrawer
                  environmentId={environmentId}
                  snapshot={snapshot}
                  mode={drawerMode}
                  defaultAccount={
                    accountFilter !== ALL_VALUE
                      ? accountFilter
                      : (snapshot.scope.account ?? "personal")
                  }
                  defaultRepo={repoFilter !== ALL_VALUE ? repoFilter : (snapshot.scope.repo ?? "")}
                  memoryState={memoryState}
                  onClose={() => setDrawerMode(null)}
                  onSelectNode={(nodeId) => setDrawerMode({ kind: "node", nodeId })}
                />
              ) : null}
            </div>
          </>
        )}
      </div>
    </SidebarInset>
  );
}

function ConnectedMemoryExplorerPage({ memoryState }: { readonly memoryState: MemoryGraphState }) {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  return (
    <MemoryExplorerWorkspace
      environments={environments}
      primaryEnvironmentId={primaryEnvironmentId}
      memoryState={memoryState}
    />
  );
}

export function MemoryExplorerPage(props?: {
  readonly environments?: ReadonlyArray<MemoryExplorerEnvironmentOption>;
  readonly primaryEnvironmentId?: EnvironmentId | null;
  readonly memoryState?: MemoryGraphState;
}) {
  const memoryState = props?.memoryState ?? memoryGraphEnvironment;
  if (props?.environments !== undefined) {
    return (
      <MemoryExplorerWorkspace
        environments={props.environments}
        primaryEnvironmentId={props.primaryEnvironmentId ?? null}
        memoryState={memoryState}
      />
    );
  }
  return <ConnectedMemoryExplorerPage memoryState={memoryState} />;
}
