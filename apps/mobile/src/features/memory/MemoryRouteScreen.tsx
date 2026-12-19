import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  KiokuAttempt,
  KiokuFact,
  KiokuFactType,
  KiokuGitSyncStatus,
  KiokuProblem,
  KiokuSirkeRecordStatus,
} from "@deva/contracts";
import { Atom } from "effect/reactivity";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { useEnvironments } from "../../state/environments";
import { memoryGraph } from "../../state/memoryGraph";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { MemoryFactEditorSheet } from "./MemoryFactEditorSheet";
import { MemoryJudgeAttemptSheet, MemoryMergeProblemSheet } from "./MemoryJudgeAttemptSheet";
import {
  deriveMemoryScreenModel,
  extractMemoryCommandError,
  FACT_TYPE_LABELS,
  formatSirkeScores,
  GIT_SYNC_STATE_LABELS,
  MEMORY_FACT_TYPES,
  PROBLEM_STATUS_LABELS,
  SIRKE_AXIS_LABELS,
  SIRKE_STATUS_LABELS,
  VERDICT_LABELS,
  type MemoryTab,
  type PendingAttemptItem,
  type ProblemWithAttempts,
  type SirkeLoopWithRecords,
} from "./memoryHelpers";

const TAB_OPTIONS = [
  { value: "facts", label: msg({ context: "memory explorer tab" })`Facts` },
  { value: "pending_sirke", label: msg({ context: "memory explorer tab" })`Pending & Sirke` },
] as const satisfies readonly { value: MemoryTab; label: string | Msg }[];

const GRAPH_QUERY_INPUT = { allScopes: true, includeRetired: true } as const;
const FALSE_PERMISSION_ATOM = Atom.make(false);

function sirkeStatusBadgeClasses(status: KiokuSirkeRecordStatus): {
  readonly container: string;
  readonly text: string;
} {
  switch (status) {
    case "winner":
    case "go":
    case "passed":
    case "merged-in":
      return { container: "bg-primary/15", text: "text-primary-text" };
    case "no-go":
    case "failed":
    case "escalated":
      return { container: "bg-danger", text: "text-danger-foreground" };
    case "running":
    case "open":
      return { container: "bg-subtle-strong", text: "text-foreground" };
    case "pruned":
    case "parked":
    case "closed":
      return { container: "bg-subtle", text: "text-foreground-muted" };
  }
}

function gitSyncBadgeClasses(state: KiokuGitSyncStatus["state"]): {
  readonly container: string;
  readonly text: string;
} {
  switch (state) {
    case "clean":
      return { container: "bg-primary/15", text: "text-primary-text" };
    case "diverged":
      return { container: "bg-danger", text: "text-danger-foreground" };
    case "uncommitted":
    case "behind":
      return { container: "bg-subtle-strong", text: "text-foreground" };
    case "unavailable":
      return { container: "bg-subtle", text: "text-foreground-muted" };
  }
}

export function MemoryRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const { environments } = useEnvironments();

  const candidateEnvironments =
    selectedTargets.length > 0
      ? selectedTargets.map((target) => ({
          environmentId: target.environmentId,
          label: target.label,
        }))
      : environments.map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.label,
        }));

  const [pickedEnvironmentId, setPickedEnvironmentId] = useState<EnvironmentId | null>(null);
  const activeEnvironment =
    candidateEnvironments.find((entry) => entry.environmentId === pickedEnvironmentId) ??
    candidateEnvironments[0] ??
    null;
  const activeEnvironmentId = activeEnvironment?.environmentId ?? null;

  const queryAtom =
    activeEnvironmentId === null
      ? null
      : memoryGraph.graph({
          environmentId: activeEnvironmentId,
          input: GRAPH_QUERY_INPUT,
        });
  const graphQuery = useEnvironmentQuery(queryAtom);
  const snapshot = graphQuery.data;

  const canUpsertFact = useAtomValue(
    activeEnvironmentId === null
      ? FALSE_PERMISSION_ATOM
      : memoryGraph.upsertFact.permissionAtom(activeEnvironmentId),
  );
  const canObserveAttempt = useAtomValue(
    activeEnvironmentId === null
      ? FALSE_PERMISSION_ATOM
      : memoryGraph.observeAttempt.permissionAtom(activeEnvironmentId),
  );
  const canMergeProblems = useAtomValue(
    activeEnvironmentId === null
      ? FALSE_PERMISSION_ATOM
      : memoryGraph.mergeProblems.permissionAtom(activeEnvironmentId),
  );
  const canSyncGit = useAtomValue(
    activeEnvironmentId === null
      ? FALSE_PERMISSION_ATOM
      : memoryGraph.syncGit.permissionAtom(activeEnvironmentId),
  );

  const syncGit = useAtomCommand(memoryGraph.syncGit, { reportFailure: false });
  const loadSampleGraph = useAtomCommand(memoryGraph.loadSampleGraph, { reportFailure: false });

  const [activeTab, setActiveTab] = useState<MemoryTab>("facts");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null);
  const [selectedType, setSelectedType] = useState<KiokuFactType | null>(null);
  const [showRetired, setShowRetired] = useState(false);

  const [syncing, setSyncing] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [factSheetState, setFactSheetState] = useState<
    { readonly mode: "create" } | { readonly mode: "edit"; readonly factId: string } | null
  >(null);
  const [judgingAttemptId, setJudgingAttemptId] = useState<string | null>(null);
  const [mergingProblemId, setMergingProblemId] = useState<string | null>(null);

  const searchInputRef = useRef<TextInputInstance | null>(null);

  const screenModel = deriveMemoryScreenModel({
    snapshot,
    hasEnvironment: activeEnvironmentId !== null,
    filter: {
      activeTab,
      searchQuery,
      selectedRepo,
      selectedType,
      showRetired,
    },
    permissions: {
      canUpsertFact,
      canObserveAttempt,
      canMergeProblems,
      canSyncGit,
    },
  });
  const {
    repos,
    effectiveRepo,
    filteredFacts,
    linkCounts,
    pendingAttempts,
    problems,
    sirkeLoops,
    isFallback,
    showLoadSampleAction,
    isReadOnly,
  } = screenModel;

  const tabOptions = TAB_OPTIONS.map((option) => ({
    value: option.value,
    label:
      option.value === "pending_sirke" && pendingAttempts.length > 0
        ? gt`${{ label: m(option.label) }} (${{ count: pendingAttempts.length }})`
        : m(option.label),
  }));

  const handleSyncGit = async () => {
    if (activeEnvironmentId === null || !canSyncGit || syncing) return;
    setActionError(null);
    setSyncing(true);
    const result = await syncGit({ environmentId: activeEnvironmentId, input: {} });
    setSyncing(false);
    const errorMessage = extractMemoryCommandError(
      result,
      m,
      gt`Could not sync memory repository.`,
    );
    if (errorMessage !== null) setActionError(errorMessage);
  };

  const handleLoadSample = async () => {
    if (activeEnvironmentId === null || loadingSample) return;
    setActionError(null);
    setLoadingSample(true);
    const result = await loadSampleGraph({
      environmentId: activeEnvironmentId,
      input: {},
    });
    setLoadingSample(false);
    const errorMessage = extractMemoryCommandError(
      result,
      m,
      gt`Could not load sample memory mindmap.`,
    );
    if (errorMessage !== null) setActionError(errorMessage);
  };

  const editingFact =
    factSheetState?.mode === "edit" && snapshot !== null
      ? (snapshot.facts.find((fact) => fact.id === factSheetState.factId) ?? null)
      : null;

  const judgingAttempt =
    judgingAttemptId !== null && snapshot !== null
      ? (snapshot.attempts.find((attempt) => attempt.id === judgingAttemptId) ?? null)
      : null;
  const judgingProblem =
    judgingAttempt !== null && snapshot !== null
      ? snapshot.problems.find((problem) => problem.id === judgingAttempt.problem_id)
      : undefined;

  const mergingProblem =
    mergingProblemId !== null && snapshot !== null
      ? (snapshot.problems.find((problem) => problem.id === mergingProblemId) ?? null)
      : null;
  const mergeTargetCandidates =
    mergingProblem !== null && snapshot !== null
      ? snapshot.problems.filter((problem) => problem.id !== mergingProblem.id)
      : [];

  return (
    <SettingsScreen
      title={gt`Memory`}
      menus={selectedTargets.length > 0 ? [environmentMenu] : undefined}
      refresh={
        activeEnvironmentId === null
          ? undefined
          : {
              accessibilityLabel: gt`Refresh memory graph`,
              disabled: graphQuery.isPending,
              onPress: graphQuery.refresh,
            }
      }
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
        refreshControl={
          activeEnvironmentId === null ? undefined : (
            <RefreshControl
              refreshing={graphQuery.isPending && snapshot !== null}
              onRefresh={graphQuery.refresh}
            />
          )
        }
      >
        {activeEnvironmentId === null ? (
          <EmptyState
            variant="plain"
            title={gt`No environment connected`}
            detail={gt`Connect an environment to inspect and edit Kioku facts, pending SIM attempts, and Sirke loops.`}
          />
        ) : (
          <>
            {candidateEnvironments.length > 1 ? (
              <View className="flex-row flex-wrap gap-2">
                {candidateEnvironments.map((environment) => (
                  <Chip
                    key={environment.environmentId}
                    label={environment.label}
                    icon="desktopcomputer"
                    selected={environment.environmentId === activeEnvironmentId}
                    onPress={() => setPickedEnvironmentId(environment.environmentId)}
                  />
                ))}
              </View>
            ) : null}

            {isReadOnly ? (
              <Notice
                icon="exclamationmark.shield"
                message={gt`Read-only session: creating, editing, retiring, judging, merging, and syncing memory are disabled.`}
              />
            ) : null}

            {isFallback ? (
              <View className="gap-3 rounded-[22px] border border-border bg-card p-4">
                <View className="flex-row items-start gap-2.5">
                  <SymbolView name="info.circle" size={16} tintColorClassName="accent-icon-muted" />
                  <View className="min-w-0 flex-1 gap-1">
                    <Text textRole="footnote" className="font-t3-medium text-foreground">
                      <T>Local preview mode</T>
                    </Text>
                    <Text textRole="caption" className="text-foreground-muted">
                      <T>
                        This environment does not advertise live Kioku memory RPC yet. Changes stay
                        in the local preview store until the server supports memory sync.
                      </T>
                    </Text>
                  </View>
                </View>
                {showLoadSampleAction ? (
                  <Button
                    label={gt`Load sample mindmap`}
                    icon="brain"
                    tone="primary"
                    size="compact"
                    loading={loadingSample}
                    onPress={() => void handleLoadSample()}
                  />
                ) : null}
              </View>
            ) : null}

            {graphQuery.error !== null ? <ErrorBanner message={graphQuery.error} /> : null}
            {actionError !== null ? <ErrorBanner message={actionError} /> : null}

            {snapshot !== null ? (
              <GitSyncStatusCard
                gitSync={snapshot.gitSync}
                canSync={canSyncGit}
                syncing={syncing}
                onSync={() => void handleSyncGit()}
              />
            ) : null}

            <SegmentedControl
              options={tabOptions}
              selected={activeTab}
              onSelect={setActiveTab}
              role="tab"
            />

            <SearchField
              inputRef={searchInputRef}
              autoFocus={false}
              accessibilityLabel={gt`Search memory`}
              clearAccessibilityLabel={gt`Clear memory search`}
              placeholder={
                activeTab === "facts"
                  ? gt`Search facts, tags, repos…`
                  : gt`Search attempts, problems, Sirke loops…`
              }
              value={searchQuery}
              onChangeText={setSearchQuery}
            />

            <View className="gap-2">
              {repos.length > 0 ? (
                <View className="flex-row flex-wrap gap-1.5">
                  <Chip
                    label={gt`All repos`}
                    size="small"
                    selected={effectiveRepo === null}
                    onPress={() => setSelectedRepo(null)}
                  />
                  {repos.map((repo) => (
                    <Chip
                      key={repo}
                      label={repo}
                      icon="folder"
                      size="small"
                      selected={effectiveRepo === repo}
                      onPress={() => setSelectedRepo(effectiveRepo === repo ? null : repo)}
                    />
                  ))}
                </View>
              ) : null}

              {activeTab === "facts" ? (
                <View className="flex-row flex-wrap gap-1.5">
                  <Chip
                    label={gt`All types`}
                    size="small"
                    selected={selectedType === null}
                    onPress={() => setSelectedType(null)}
                  />
                  {MEMORY_FACT_TYPES.map((factType) => (
                    <Chip
                      key={factType}
                      label={m(FACT_TYPE_LABELS[factType])}
                      size="small"
                      selected={selectedType === factType}
                      onPress={() => setSelectedType(selectedType === factType ? null : factType)}
                    />
                  ))}
                  <Chip
                    label={gt`Show retired`}
                    icon={showRetired ? "eye" : "eye.slash"}
                    size="small"
                    selected={showRetired}
                    onPress={() => setShowRetired(!showRetired)}
                  />
                </View>
              ) : null}
            </View>

            {graphQuery.isPending && snapshot === null ? (
              <View className="items-center gap-2 py-12">
                <AppActivityIndicator size="small" colorClassName="accent-foreground-muted" />
                <Text textRole="footnote" className="text-foreground-muted">
                  <T>Loading memory graph…</T>
                </Text>
              </View>
            ) : snapshot === null ? null : activeTab === "facts" ? (
              <FactsTabContent
                facts={filteredFacts}
                totalCount={snapshot.facts.length}
                linkCounts={linkCounts}
                canUpsert={canUpsertFact}
                onCreateFact={() => setFactSheetState({ mode: "create" })}
                onOpenFact={(fact) => setFactSheetState({ mode: "edit", factId: fact.id })}
              />
            ) : (
              <PendingAndSirkeTabContent
                pendingAttempts={pendingAttempts}
                problems={problems}
                totalProblemCount={snapshot.problems.length}
                sirkeLoops={sirkeLoops}
                canObserve={canObserveAttempt}
                canMerge={canMergeProblems}
                onJudgeAttempt={(attempt) => setJudgingAttemptId(attempt.id)}
                onMergeProblem={(problem) => setMergingProblemId(problem.id)}
              />
            )}
          </>
        )}
      </ScrollView>

      {activeEnvironmentId !== null && snapshot !== null && factSheetState !== null ? (
        <MemoryFactEditorSheet
          key={factSheetState.mode === "create" ? "create" : `edit:${factSheetState.factId}`}
          environmentId={activeEnvironmentId}
          snapshot={snapshot}
          fact={factSheetState.mode === "edit" ? editingFact : null}
          defaultRepo={effectiveRepo ?? undefined}
          onClose={() => setFactSheetState(null)}
        />
      ) : null}

      {activeEnvironmentId !== null && judgingAttempt !== null ? (
        <MemoryJudgeAttemptSheet
          key={`judge:${judgingAttempt.id}`}
          environmentId={activeEnvironmentId}
          attempt={judgingAttempt}
          problem={judgingProblem}
          onClose={() => setJudgingAttemptId(null)}
        />
      ) : null}

      {activeEnvironmentId !== null &&
      mergingProblem !== null &&
      mergeTargetCandidates.length > 0 ? (
        <MemoryMergeProblemSheet
          key={`merge:${mergingProblem.id}`}
          environmentId={activeEnvironmentId}
          sourceProblem={mergingProblem}
          candidateTargets={mergeTargetCandidates}
          onClose={() => setMergingProblemId(null)}
        />
      ) : null}
    </SettingsScreen>
  );
}

function GitSyncStatusCard(props: {
  readonly gitSync: KiokuGitSyncStatus | undefined;
  readonly canSync: boolean;
  readonly syncing: boolean;
  readonly onSync: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const status: KiokuGitSyncStatus = props.gitSync ?? {
    state: "unavailable",
    uncommittedCount: 0,
    behindCount: 0,
    aheadCount: 0,
  };
  const badgeClasses = gitSyncBadgeClasses(status.state);

  return (
    <View className="flex-row items-center justify-between gap-3 rounded-[22px] bg-grouped-card px-4 py-3">
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row flex-wrap items-center gap-2">
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            <T>Kioku Git Sync</T>
          </Text>
          <View className={cn("rounded-full px-2.5 py-0.5", badgeClasses.container)}>
            <Text textRole="caption" className={cn("font-t3-medium", badgeClasses.text)}>
              {m(GIT_SYNC_STATE_LABELS[status.state])}
            </Text>
          </View>
        </View>
        <Text textRole="caption" className="text-foreground-muted">
          {status.branch
            ? gt`${{ branch: status.branch }} · ${{ uncommitted: status.uncommittedCount }} uncommitted · ${{ behind: status.behindCount }} behind`
            : gt`${{ uncommitted: status.uncommittedCount }} uncommitted · ${{ behind: status.behindCount }} behind`}
        </Text>
        {status.error ? (
          <Text textRole="caption" className="text-danger-foreground">
            {status.error}
          </Text>
        ) : null}
      </View>
      <Button
        label={gt`Sync`}
        icon="arrow.triangle.2.circlepath"
        size="compact"
        tone="secondary"
        disabled={!props.canSync || props.syncing}
        loading={props.syncing}
        onPress={props.onSync}
      />
    </View>
  );
}

function FactsTabContent(props: {
  readonly facts: readonly KiokuFact[];
  readonly totalCount: number;
  readonly linkCounts: ReadonlyMap<string, number>;
  readonly canUpsert: boolean;
  readonly onCreateFact: () => void;
  readonly onOpenFact: (fact: KiokuFact) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  return (
    <View className="gap-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`${plural(
            { count: props.facts.length },
            {
              one: part`${{ count: props.facts.length }} fact shown`,
              other: part`${{ count: props.facts.length }} facts shown`,
            },
          )}`}
        </Text>
        <Button
          label={gt`+ New Fact`}
          icon="plus"
          tone="primary"
          size="compact"
          disabled={!props.canUpsert}
          onPress={props.onCreateFact}
        />
      </View>

      {props.facts.length === 0 ? (
        <EmptyState
          variant="card"
          title={props.totalCount === 0 ? gt`No memory facts yet` : gt`No matching facts`}
          detail={
            props.totalCount === 0
              ? gt`Create a fact or load the sample mindmap to explore Kioku memory.`
              : gt`Try clearing your search query or adjusting the type, repo, and retired filters.`
          }
        />
      ) : (
        <View className="gap-2.5">
          {props.facts.map((fact) => {
            const linkCount = props.linkCounts.get(fact.id) ?? 0;
            const scopeLabel = [fact.account, fact.repo].filter(Boolean).join(" / ");
            return (
              <Pressable
                key={fact.id}
                accessibilityRole="button"
                accessibilityLabel={fact.title}
                onPress={() => props.onOpenFact(fact)}
                className="gap-2 rounded-[22px] bg-grouped-card px-4 py-3.5 active:opacity-75"
              >
                <View className="flex-row items-start justify-between gap-2">
                  <Text
                    textRole="headline"
                    className={cn(
                      "min-w-0 flex-1 font-t3-medium text-foreground",
                      fact.retired && "opacity-65",
                    )}
                  >
                    {fact.title}
                  </Text>
                  <View className="flex-row items-center gap-1.5">
                    <View className="rounded-full bg-subtle px-2.5 py-0.5">
                      <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                        {m(FACT_TYPE_LABELS[fact.type])}
                      </Text>
                    </View>
                    {fact.retired ? (
                      <View className="rounded-full bg-danger px-2.5 py-0.5">
                        <Text textRole="caption" className="font-t3-medium text-danger-foreground">
                          <T>Retired</T>
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>

                {fact.body.trim().length > 0 ? (
                  <Text textRole="footnote" numberOfLines={2} className="text-foreground-muted">
                    {fact.body}
                  </Text>
                ) : null}

                <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
                  <Text textRole="caption" className="font-mono text-foreground-tertiary">
                    {fact.id}
                  </Text>
                  {scopeLabel.length > 0 ? (
                    <Text textRole="caption" className="text-foreground-muted">
                      {scopeLabel}
                    </Text>
                  ) : null}
                  <View className="flex-row items-center gap-1">
                    <SymbolView
                      name="link"
                      size={12}
                      tintColorClassName="accent-foreground-muted"
                    />
                    <Text textRole="caption" className="tabular-nums text-foreground-muted">
                      {gt`${plural(
                        { count: linkCount },
                        {
                          one: part`${{ count: linkCount }} link`,
                          other: part`${{ count: linkCount }} links`,
                        },
                      )}`}
                    </Text>
                  </View>
                </View>

                {fact.tags.length > 0 ? (
                  <View className="flex-row flex-wrap gap-1.5 pt-0.5">
                    {fact.tags.map((tag) => (
                      <View key={tag} className="rounded-xl bg-subtle px-2 py-0.5">
                        <Text textRole="caption" className="text-foreground-muted">
                          #{tag}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

function PendingAndSirkeTabContent(props: {
  readonly pendingAttempts: readonly PendingAttemptItem[];
  readonly problems: readonly ProblemWithAttempts[];
  readonly totalProblemCount: number;
  readonly sirkeLoops: readonly SirkeLoopWithRecords[];
  readonly canObserve: boolean;
  readonly canMerge: boolean;
  readonly onJudgeAttempt: (attempt: KiokuAttempt) => void;
  readonly onMergeProblem: (problem: KiokuProblem) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  return (
    <View className="gap-5">
      <SettingsSection title={gt`Pending SIM attempts`}>
        {props.pendingAttempts.length === 0 ? (
          <View className="px-4 py-4">
            <Text textRole="footnote" className="text-foreground-muted">
              <T>No pending attempts awaiting human judgment.</T>
            </Text>
          </View>
        ) : (
          <View className="gap-2.5 p-3">
            {props.pendingAttempts.map(({ attempt, problem }) => (
              <View
                key={attempt.id}
                className="gap-2 rounded-2xl border border-primary/30 bg-card p-3.5"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text textRole="caption" className="font-mono text-foreground-muted">
                    {attempt.id} · {attempt.problem_id}
                  </Text>
                  <View className="rounded-full bg-primary/15 px-2.5 py-0.5">
                    <Text textRole="caption" className="font-t3-medium text-primary-text">
                      <T>Needs judge</T>
                    </Text>
                  </View>
                </View>
                {problem ? (
                  <Text textRole="footnote" className="font-t3-medium text-foreground">
                    {problem.title}
                  </Text>
                ) : null}
                <Text textRole="footnote" className="text-foreground">
                  {attempt.prediction}
                </Text>
                <Text textRole="caption" className="text-foreground-muted">
                  <T>
                    Author: <Var>{attempt.author}</Var>
                  </T>
                </Text>
                <Button
                  label={gt`Judge attempt`}
                  icon="checkmark.circle"
                  tone="primary"
                  size="compact"
                  disabled={!props.canObserve}
                  onPress={() => props.onJudgeAttempt(attempt)}
                />
              </View>
            ))}
          </View>
        )}
      </SettingsSection>

      <SettingsSection title={gt`Canonical problems`}>
        {props.problems.length === 0 ? (
          <View className="px-4 py-4">
            <Text textRole="footnote" className="text-foreground-muted">
              <T>No canonical problems match these filters.</T>
            </Text>
          </View>
        ) : (
          <View className="gap-3 p-3">
            {props.problems.map(({ problem, attempts }) => (
              <View
                key={problem.id}
                className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5"
              >
                <View className="flex-row items-start justify-between gap-2">
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text textRole="caption" className="font-mono text-foreground-muted">
                      {problem.id} · {problem.slug}
                    </Text>
                    <Text textRole="headline" className="font-t3-medium text-foreground">
                      {problem.title}
                    </Text>
                  </View>
                  <View className="rounded-full bg-subtle px-2.5 py-0.5">
                    <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                      {m(PROBLEM_STATUS_LABELS[problem.status])}
                    </Text>
                  </View>
                </View>

                {problem.root_cause.trim().length > 0 ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {problem.root_cause}
                  </Text>
                ) : null}

                {problem.aliases.length > 0 ? (
                  <View className="flex-row flex-wrap items-center gap-1.5">
                    <Text textRole="caption" className="text-foreground-muted">
                      <T>Aliases:</T>
                    </Text>
                    {problem.aliases.map((alias) => (
                      <View key={alias} className="rounded-xl bg-subtle px-2 py-0.5">
                        <Text textRole="caption" className="font-mono text-foreground-muted">
                          {alias}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}

                {attempts.length > 0 ? (
                  <View className="gap-1.5 border-t border-border-subtle pt-2">
                    <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                      <T>Attempt history</T>
                    </Text>
                    {attempts.map((attempt) => (
                      <View key={attempt.id} className="gap-0.5 rounded-xl bg-screen px-2.5 py-2">
                        <View className="flex-row items-center justify-between gap-2">
                          <Text textRole="caption" className="font-mono text-foreground-muted">
                            {attempt.id} · {attempt.author}
                          </Text>
                          <Text textRole="caption" className="font-t3-medium text-foreground">
                            {attempt.verdict
                              ? m(VERDICT_LABELS[attempt.verdict])
                              : gt({ context: "SIM attempt awaiting review" })`Pending`}
                          </Text>
                        </View>
                        <Text textRole="caption" className="text-foreground">
                          {attempt.prediction}
                        </Text>
                        {attempt.judge ? (
                          <Text textRole="caption" className="text-foreground-muted">
                            {attempt.passed !== undefined && attempt.total !== undefined
                              ? gt`Judge: ${{ judge: attempt.judge }} · ${{ passed: attempt.passed }}/${{ total: attempt.total }}`
                              : gt`Judge: ${{ judge: attempt.judge }}`}
                          </Text>
                        ) : null}
                        {attempt.evidence ? (
                          <Text textRole="caption" className="text-foreground-muted">
                            {attempt.evidence}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}

                {props.totalProblemCount >= 2 ? (
                  <Button
                    label={gt`Merge duplicate`}
                    icon="point.topleft.down.curvedto.point.bottomright.up"
                    tone="secondary"
                    size="compact"
                    disabled={!props.canMerge}
                    onPress={() => props.onMergeProblem(problem)}
                  />
                ) : null}
              </View>
            ))}
          </View>
        )}
      </SettingsSection>

      <SettingsSection title={gt`Sirke loops & spokes`}>
        {props.sirkeLoops.length === 0 ? (
          <View className="px-4 py-4">
            <Text textRole="footnote" className="text-foreground-muted">
              <T>No Sirke loops recorded in this scope.</T>
            </Text>
          </View>
        ) : (
          <View className="gap-3 p-3">
            {props.sirkeLoops.map(({ loop, records }) => (
              <View
                key={loop.id}
                className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5"
              >
                <View className="flex-row items-start justify-between gap-2">
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text textRole="caption" className="font-mono text-foreground-muted">
                      {loop.id} · {loop.slug}
                    </Text>
                    <Text textRole="headline" className="font-t3-medium text-foreground">
                      {loop.title}
                    </Text>
                  </View>
                  <View className="rounded-full bg-subtle px-2.5 py-0.5">
                    <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                      {loop.status}
                    </Text>
                  </View>
                </View>

                {loop.summary.trim().length > 0 ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {loop.summary}
                  </Text>
                ) : null}

                <Text textRole="caption" className="text-foreground-muted">
                  {loop.winner_record_id
                    ? gt`Depth ${{ depth: loop.max_depth_seen }}/${{ maxDepth: loop.max_depth }} · ${{ spokes: loop.spoke_count }} spokes · Winner ${{ winner: loop.winner_record_id }}`
                    : gt`Depth ${{ depth: loop.max_depth_seen }}/${{ maxDepth: loop.max_depth }} · ${{ spokes: loop.spoke_count }} spokes`}
                </Text>

                {records.length > 0 ? (
                  <View className="gap-2 border-t border-border-subtle pt-2">
                    {records.map((record) => {
                      const scoresText = formatSirkeScores(record.scores);
                      const axisTitle =
                        record.axis !== ""
                          ? record.axis_label !== ""
                            ? `${record.axis} · ${m(SIRKE_AXIS_LABELS[record.axis_label])}`
                            : record.axis
                          : gt`Spoke 0`;
                      const badgeClasses = sirkeStatusBadgeClasses(record.status);
                      return (
                        <View key={record.id} className="gap-1 rounded-xl bg-screen px-3 py-2.5">
                          <View className="flex-row flex-wrap items-center justify-between gap-2">
                            <View className="flex-row items-center gap-1.5">
                              <Text textRole="caption" className="font-mono text-foreground-muted">
                                {record.id}
                              </Text>
                              <View className="rounded-lg bg-subtle px-2 py-0.5">
                                <Text textRole="caption" className="font-t3-medium text-foreground">
                                  {axisTitle}
                                </Text>
                              </View>
                            </View>
                            <View
                              className={cn("rounded-full px-2.5 py-0.5", badgeClasses.container)}
                            >
                              <Text
                                textRole="caption"
                                className={cn("font-t3-medium", badgeClasses.text)}
                              >
                                {m(SIRKE_STATUS_LABELS[record.status])}
                              </Text>
                            </View>
                          </View>

                          <Text textRole="footnote" className="text-foreground">
                            {record.summary}
                          </Text>

                          {scoresText.length > 0 ? (
                            <Text textRole="caption" className="font-mono text-foreground-muted">
                              {scoresText}
                            </Text>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        )}
      </SettingsSection>
    </View>
  );
}
