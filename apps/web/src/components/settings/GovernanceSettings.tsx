import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  formatOwnerMergeRuleAccessibilityLabel,
  MERGE_RULES_COPY,
  pauseDescriptionForMachine,
  resolveOwnerCustomRoleMergeStatus,
  resolveOwnerMergeRule,
  resolveServerPresetSupport,
  selectEnvironmentOwnerThreads,
  selectFreshCachedConstitution,
  type OwnerMergeRuleThreadCandidate,
  type ServerPresetSupport,
} from "@deva/client-runtime/state/merge-rules";
import type { EnvironmentId, RoleDefinition, ThreadId } from "@deva/contracts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, PauseIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { useGovernanceKillSwitch } from "../../hooks/useGovernanceKillSwitch";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import {
  createPendingThreadConstitutionOpen,
  pendingThreadConstitutionOpenAtom,
  threadConstitutionEnvironment,
} from "../../state/threadConstitution";
import { threadGovernanceEnvironment } from "../../state/threadGovernance";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { SettingsScopeContext, useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export interface GovernanceSettingsProps {
  /** Optional runtime override for isolated tests; defaults to the app singleton. */
  readonly governanceEnvironment?: typeof threadGovernanceEnvironment | undefined;
}

function ruleBadgeVariant(
  tone: "default" | "warning" | "info" | "muted",
): "outline" | "warning" | "info" | "secondary" {
  switch (tone) {
    case "warning":
      return "warning";
    case "info":
      return "info";
    case "muted":
      return "secondary";
    case "default":
      return "outline";
  }
}

export function GovernanceSettings({ governanceEnvironment }: GovernanceSettingsProps) {
  const gt = useGT();
  const settingsScope = useSettingsScope();
  const { scope, environments, connectedEnvironments, environment, target } = settingsScope;

  if (target === null || environment === null) {
    const connecting =
      environments.length > 0 &&
      environments.every(
        (entry) =>
          entry.connection.phase === "available" ||
          entry.connection.phase === "connecting" ||
          (entry.connection.phase === "connected" && entry.serverConfig === null),
      );
    const message =
      environments.length === 0
        ? gt`Connect a machine to view or change Merge rules.`
        : connecting
          ? environments.length === 1
            ? gt`Loading Merge rules for ${{ environment: environments[0]!.label }}…`
            : gt`Loading Merge rules…`
          : environments.length === 1
            ? gt`${{ environment: environments[0]!.label }} is offline. Reconnect to view or change Merge rules.`
            : gt`Selected machines are offline. Reconnect a machine to view or change Merge rules.`;
    return <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">{message}</p>;
  }

  // Merge rules displays and writes one machine even when All environments is selected.
  const singleMachineScope =
    scope.kind === "all"
      ? {
          ...settingsScope,
          scope: {
            kind: "environment" as const,
            environmentId: environment.environmentId,
            label: environment.label,
            members: [],
            environmentIds: [environment.environmentId],
          },
          environments: [environment],
          connectedEnvironments: [environment],
          targets: [target],
          target,
        }
      : settingsScope;

  return (
    <SettingsScopeContext value={singleMachineScope}>
      {connectedEnvironments.length > 1 ? (
        <p className="px-3 pt-2 text-xs text-muted-foreground sm:px-4">
          {gt`Changes here apply to ${{ environment: environment.label }} only.`}
        </p>
      ) : null}
      <KillSwitchRow
        governanceEnvironment={governanceEnvironment}
        environmentId={environment.environmentId}
        machineLabel={environment.label}
      />
      <LocalShellGuardRow />
      <ConnectedOwnerMergeRulesRow
        environmentId={environment.environmentId}
        machinePaused={target.settings.governanceMainAutoMergePaused}
        serverPresetSupport={resolveServerPresetSupport(environment.serverConfig?.environment)}
        customRoles={target.settings.threadCustomRoles}
      />
    </SettingsScopeContext>
  );
}

function KillSwitchRow({
  governanceEnvironment,
  environmentId,
  machineLabel,
}: GovernanceSettingsProps & {
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
}) {
  const m = useMessages();
  const setting = useSearchableSetting();
  const savedPaused = useScopedSettings((settings) => settings.governanceMainAutoMergePaused);
  const killSwitch = useGovernanceKillSwitch(
    environmentId,
    governanceEnvironment ?? threadGovernanceEnvironment,
  );

  return (
    <SettingsRow
      settingKeys={["governanceMainAutoMergePaused"]}
      {...setting("governance-kill-switch")}
      description={pauseDescriptionForMachine(machineLabel, m)}
      control={
        <KillSwitchControl
          environmentId={environmentId}
          savedPaused={savedPaused}
          canSet={killSwitch.canSet}
          onSetPaused={killSwitch.setPaused}
        />
      }
    />
  );
}

/** The Active or Paused badge of Pause main merges, and its Pause or Resume button. */
export function KillSwitchControl(props: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly savedPaused: boolean;
  readonly canSet: boolean;
  /** Resolves true when the server accepted the change. */
  readonly onSetPaused: (paused: boolean) => Promise<boolean>;
}) {
  const m = useMessages();
  const scopeKey = props.environmentId ?? null;
  // The settings stream confirms the switch a moment after the RPC returns.
  const [pendingPaused, setPendingPaused] = useState<{
    readonly environmentId: EnvironmentId | null;
    readonly paused: boolean;
  } | null>(null);
  const activePendingPaused =
    pendingPaused !== null && pendingPaused.environmentId === scopeKey
      ? pendingPaused.paused
      : null;
  if (activePendingPaused !== null && activePendingPaused === props.savedPaused) {
    setPendingPaused(null);
  }
  const paused = activePendingPaused ?? props.savedPaused;
  const [busyScope, setBusyScope] = useState<EnvironmentId | null | undefined>(undefined);
  const busy = busyScope !== undefined && busyScope === scopeKey;

  const toggle = async () => {
    const targetScope = scopeKey;
    const nextPaused = !paused;
    setBusyScope(targetScope);
    const changed = await props.onSetPaused(nextPaused);
    setBusyScope((current) => (current === targetScope ? undefined : current));
    if (changed) setPendingPaused({ environmentId: targetScope, paused: nextPaused });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge size="sm" variant={paused ? "warning" : "outline"} data-kill-switch-state>
        {paused ? <T>Paused</T> : <T context="state, main merges are allowed">Active</T>}
      </Badge>
      <Button
        size="sm"
        variant={paused ? "outline" : "destructive-outline"}
        disabled={!props.canSet || busy}
        onClick={() => void toggle()}
      >
        {paused ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
        {paused ? m(MERGE_RULES_COPY.resumeMainMerges) : m(MERGE_RULES_COPY.pauseMainMerges)}
      </Button>
    </div>
  );
}

function LocalShellGuardRow() {
  const m = useMessages();
  const setting = useSearchableSetting();
  const enabled = useScopedSettings((settings) => settings.governanceLocalShellGuardEnabled);
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["governanceLocalShellGuardEnabled"]}
      {...setting("governance-shell-guard")}
      description={m(MERGE_RULES_COPY.localMergeGuardDescription)}
      control={
        <Switch
          checked={enabled}
          aria-label={m(MERGE_RULES_COPY.localMergeGuard)}
          onCheckedChange={(checked) =>
            updateSettings({ governanceLocalShellGuardEnabled: Boolean(checked) })
          }
        />
      }
    />
  );
}

function ConnectedOwnerMergeRulesRow(props: {
  readonly environmentId: EnvironmentId;
  readonly machinePaused: boolean;
  readonly serverPresetSupport: ServerPresetSupport;
  readonly customRoles: ReadonlyArray<RoleDefinition>;
}) {
  const navigate = useNavigate();
  const setPendingOpen = useAtomSet(pendingThreadConstitutionOpenAtom);
  const threadShells = useAtomValue(environmentThreadShells.threadShellsAtom);
  const shellHasSnapshot = useEnvironmentShellHasSnapshot(props.environmentId);

  return (
    <OwnerMergeRulesList
      environmentId={props.environmentId}
      threads={threadShells}
      loading={!shellHasSnapshot}
      machinePaused={props.machinePaused}
      serverPresetSupport={props.serverPresetSupport}
      customRoles={props.customRoles}
      onOpenOwner={(threadId) => {
        const ref = scopeThreadRef(props.environmentId, threadId);
        setPendingOpen(createPendingThreadConstitutionOpen(ref, "main-merges"));
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
        });
      }}
    />
  );
}

export interface OwnerMergeRulesListProps {
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<OwnerMergeRuleThreadCandidate>;
  readonly loading?: boolean | undefined;
  readonly machinePaused: boolean;
  readonly serverPresetSupport: ServerPresetSupport;
  readonly customRoles: ReadonlyArray<RoleDefinition> | null | undefined;
  readonly constitutionEnvironment?:
    | Pick<typeof threadConstitutionEnvironment, "cachedAtom">
    | undefined;
  readonly onOpenOwner: (threadId: ThreadId) => void;
}

/** Lists every non-archived Owner thread on one machine with its effective merge rule. */
export function OwnerMergeRulesList({
  environmentId,
  threads,
  loading = false,
  machinePaused,
  serverPresetSupport,
  customRoles,
  constitutionEnvironment = threadConstitutionEnvironment,
  onOpenOwner,
}: OwnerMergeRulesListProps) {
  const gt = useGT();
  const ownerRows = selectEnvironmentOwnerThreads(threads, environmentId);

  return (
    <div className="space-y-2 px-3 py-3 sm:px-4" data-owner-merge-rules>
      <div className="space-y-0.5">
        <h3 className="text-sm font-medium text-foreground">
          <T>Owners</T>
        </h3>
        <p className="text-xs text-muted-foreground">
          {gt`Click an Owner thread to change its merge rule in its Constitution.`}
        </p>
      </div>
      {loading ? (
        <p className="text-xs text-muted-foreground">{gt`Loading Owners…`}</p>
      ) : ownerRows.length === 0 ? (
        <p className="text-xs text-muted-foreground">{gt`No Owner threads on this machine.`}</p>
      ) : (
        <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/70">
          {ownerRows.map(({ thread, settled }) => (
            <OwnerMergeRuleRow
              key={thread.id}
              environmentId={environmentId}
              thread={thread}
              settled={settled}
              machinePaused={machinePaused}
              serverPresetSupport={serverPresetSupport}
              customRoles={customRoles}
              constitutionEnvironment={constitutionEnvironment}
              onOpen={() => onOpenOwner(thread.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function OwnerMergeRuleRow(props: {
  readonly environmentId: EnvironmentId;
  readonly thread: OwnerMergeRuleThreadCandidate;
  readonly settled: boolean;
  readonly machinePaused: boolean;
  readonly serverPresetSupport: ServerPresetSupport;
  readonly customRoles: ReadonlyArray<RoleDefinition> | null | undefined;
  readonly constitutionEnvironment: Pick<typeof threadConstitutionEnvironment, "cachedAtom">;
  readonly onOpen: () => void;
}) {
  const m = useMessages();
  const cached = useAtomValue(
    props.constitutionEnvironment.cachedAtom(scopeThreadRef(props.environmentId, props.thread.id)),
  );
  const freshCached = selectFreshCachedConstitution(cached, props.thread.constitutionSummary);
  const customRoleStatus = resolveOwnerCustomRoleMergeStatus(
    freshCached !== null
      ? freshCached.customRoleId
      : props.thread.constitutionSummary?.customRoleId,
    props.customRoles,
  );
  const rule = resolveOwnerMergeRule(
    {
      preset: props.thread.constitutionSummary?.mainMergePreset,
      ...(freshCached !== null ? { savedGrant: freshCached.mainMergeGrant } : {}),
      summaryMissing: props.thread.constitutionSummary === undefined,
      serverPresetSupport: props.serverPresetSupport,
      machinePaused: props.machinePaused,
      ...customRoleStatus,
    },
    m,
  );

  return (
    <button
      type="button"
      aria-label={formatOwnerMergeRuleAccessibilityLabel(
        { threadTitle: props.thread.title, rule, settled: props.settled },
        m,
      )}
      onClick={props.onOpen}
      className="flex w-full cursor-pointer flex-col gap-1 px-3 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="min-w-0 break-words text-sm font-medium text-foreground">
            {props.thread.title}
          </span>
          {props.settled ? (
            <Badge size="sm" variant="secondary">
              <T>Settled</T>
            </Badge>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {rule.effectiveLabel.length > 0 ? (
            <Badge size="sm" variant={ruleBadgeVariant(rule.tone)}>
              {rule.effectiveLabel}
            </Badge>
          ) : null}
          <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{rule.summary}</p>
      {rule.source.length > 0 ? (
        <p className="text-2xs text-muted-foreground">{rule.source}</p>
      ) : null}
    </button>
  );
}
