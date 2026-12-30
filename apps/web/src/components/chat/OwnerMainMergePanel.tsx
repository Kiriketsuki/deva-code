import {
  type EnvironmentId,
  type GovernanceBranchProtectionCheckResult,
  type GovernanceMergeApproval,
  type MainMergeGrant,
  type MainMergeGrantInput,
  type ThreadId,
} from "@deva/contracts";
import {
  describeAutonomousRequirements,
  describeMainMergePreset,
  formatOwnerMergeRuleAccessibilityLabel,
  mainMergePresetLabel,
  MERGE_RULES_PRESETS,
  resolveOwnerMergeRule,
  type ServerPresetSupport,
} from "@deva/client-runtime/state/merge-rules";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import {
  mergeApprovalLockKey,
  mergeApprovalsInFlightAtom,
} from "@deva/client-runtime/state/merge-approval-card";
import { approvalsForOwner } from "@deva/client-runtime/state/thread-governance";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  InfoIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  XIcon,
} from "lucide-react";
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { threadGovernanceEnvironment } from "~/state/threadGovernance";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel } from "../ui/collapsible";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ApprovalText } from "./ApprovalText";
import { showGovernanceMergedToast } from "./governanceMergeToast";
import { pullRequestNumberFromUrl } from "./pullRequestUrlNumber";
import { ConstitutionDisclosureTrigger } from "./ThreadConstitutionAuthoritySection";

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

function errorText(result: Parameters<typeof squashAtomCommandFailure>[0], fallback: string) {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : fallback;
}

const PLAN_LIMIT_ISSUE_PREFIX = "The plan of this repository has no branch protection API.";

type BranchProtectionState = "protected" | "unprotected" | "plan_unavailable" | "unknown";

function resolveBranchProtectionState(
  protection: GovernanceBranchProtectionCheckResult,
): BranchProtectionState {
  if (protection.status === "unknown") return "unknown";
  if (
    protection.status === "protected" ||
    (protection.status === undefined && protection.protected)
  ) {
    return "protected";
  }
  if (protection.issues.some((issue) => issue.startsWith(PLAN_LIMIT_ISSUE_PREFIX))) {
    return "plan_unavailable";
  }
  return "unprotected";
}

function ProtectionIssues({
  issues,
  fallback,
}: {
  readonly issues: ReadonlyArray<string>;
  readonly fallback?: ReactNode;
}) {
  if (issues.length === 0) return fallback ?? null;
  if (issues.length === 1) return <p>{issues[0]}</p>;
  return (
    <ul className="list-disc space-y-0.5 pl-4">
      {issues.map((issue) => (
        <li key={issue}>{issue}</li>
      ))}
    </ul>
  );
}

const STATUS_ORDER: Readonly<Record<GovernanceMergeApproval["status"], number>> = {
  pending: 0,
  approved: 1,
  rejected: 1,
  expired: 2,
};

/**
 * Replies can arrive out of order. The server only moves a status forward, so a reply with an
 * earlier status is older than the shown one.
 */
function keepLaterStatuses(
  shown: ReadonlyArray<GovernanceMergeApproval>,
  reply: ReadonlyArray<GovernanceMergeApproval>,
): ReadonlyArray<GovernanceMergeApproval> {
  return reply.map((entry) => {
    const current = shown.find((candidate) => candidate.id === entry.id);
    return current !== undefined && STATUS_ORDER[current.status] > STATUS_ORDER[entry.status]
      ? current
      : entry;
  });
}

export interface OwnerMainMergePanelProps {
  readonly environmentId: EnvironmentId;
  readonly ownerThreadId: ThreadId;
  readonly grant: MainMergeGrant | null;
  /** Saved merge rule from the server. Never pass unsaved preview edits here. */
  readonly savedGrant?: MainMergeGrant | null | undefined;
  /** Newer shell summary preset when cached constitution is stale. */
  readonly savedPreset?: string | null | undefined;
  /** Whether the server reports `mainMergePreset` in thread summaries. */
  readonly serverPresetSupport?: ServerPresetSupport | undefined;
  readonly machinePaused?: boolean | undefined;
  readonly settingsLoading?: boolean | undefined;
  readonly customRoleDeniedMerge?: boolean | undefined;
  readonly customRoleMissing?: boolean | undefined;
  readonly focusOnMount?: boolean | undefined;
  readonly onOpenMergeRules?: (() => void) | undefined;
  readonly canEditGrant: boolean;
  readonly busy: boolean;
  readonly onGrantChange: (grant: MainMergeGrantInput) => void;
  readonly baseRef?: string | undefined;
  readonly governanceEnvironment?: typeof threadGovernanceEnvironment | undefined;
}

export function OwnerMainMergePanel({
  environmentId,
  ownerThreadId,
  grant,
  savedGrant,
  savedPreset,
  serverPresetSupport,
  machinePaused = false,
  settingsLoading = false,
  customRoleDeniedMerge = false,
  customRoleMissing = false,
  focusOnMount = false,
  onOpenMergeRules,
  canEditGrant,
  busy,
  onGrantChange,
  baseRef,
  governanceEnvironment = threadGovernanceEnvironment,
}: OwnerMainMergePanelProps) {
  const gt = useGT();
  const m = useMessages();
  const narrow = useMediaQuery("max-sm");
  const registry = useContext(RegistryContext);
  const sectionRef = useRef<HTMLElement>(null);
  const preset = grant?.preset ?? "human_only";
  const requestIdPrefix = useId();
  const trimmedBaseRef = baseRef?.trim();
  const displayBaseRef = trimmedBaseRef ? trimmedBaseRef : null;
  const checkedBaseRef = displayBaseRef ?? "main";
  const effectiveRule = resolveOwnerMergeRule(
    {
      ...(savedPreset !== undefined
        ? { preset: savedPreset, serverPresetSupport }
        : { savedGrant: savedGrant === undefined ? grant : savedGrant }),
      loading: settingsLoading,
      machinePaused,
      customRoleDeniedMerge,
      customRoleMissing,
    },
    m,
  );
  const selectedSummary =
    grant?.preset === "autonomous"
      ? describeAutonomousRequirements(grant, m)
      : describeMainMergePreset(preset, m);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- scrolls the DOM section into view when opened from Merge rules
  useEffect(() => {
    if (!focusOnMount) return;
    sectionRef.current?.scrollIntoView({ block: "start" });
  }, [focusOnMount]);

  const canCheck = useAtomValue(
    governanceEnvironment.checkBranchProtection.permissionAtom(environmentId),
  );
  const canList = useAtomValue(governanceEnvironment.listApprovals.permissionAtom(environmentId));
  const canDecide = useAtomValue(
    governanceEnvironment.decideApproval.permissionAtom(environmentId),
  );
  const canExecute = useAtomValue(governanceEnvironment.executeMerge.permissionAtom(environmentId));

  const checkProtection = useAtomCommand(governanceEnvironment.checkBranchProtection, {
    reportFailure: false,
  });
  const listApprovals = useAtomCommand(governanceEnvironment.listApprovals, {
    reportFailure: false,
  });
  const decideApproval = useAtomCommand(governanceEnvironment.decideApproval, {
    reportFailure: false,
  });
  const executeMerge = useAtomCommand(governanceEnvironment.executeMerge, { reportFailure: false });

  const [protection, setProtection] = useState<GovernanceBranchProtectionCheckResult | null>(null);
  const [protectionError, setProtectionError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [approvals, setApprovals] = useState<ReadonlyArray<GovernanceMergeApproval>>([]);
  const [approvalsError, setApprovalsError] = useState<string | null>(null);
  const [pendingApprovalId, setPendingApprovalId] = useState<string | null>(null);
  const sharedInFlight = useAtomValue(mergeApprovalsInFlightAtom);

  const protectionFallback = gt`Could not check branch protection.`;
  const approvalsFallback = gt`Could not load approvals.`;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- reads GitHub protection and approvals over RPC once per Owner panel
  useEffect(() => {
    let cancelled = false;
    if (canCheck) {
      void runAtomCommand(
        registry,
        governanceEnvironment.checkBranchProtection,
        { environmentId, input: { threadId: ownerThreadId, baseRef: checkedBaseRef } },
        { reportFailure: false },
      ).then((result) => {
        if (cancelled || isAtomCommandInterrupted(result)) return;
        if (result._tag === "Success") {
          setProtection(result.value);
          setProtectionError(null);
        } else {
          setProtectionError(errorText(result, protectionFallback));
        }
      });
    }
    if (canList) {
      void runAtomCommand(
        registry,
        governanceEnvironment.listApprovals,
        { environmentId, input: {} },
        { reportFailure: false },
      ).then((result) => {
        if (cancelled || isAtomCommandInterrupted(result)) return;
        if (result._tag === "Success")
          setApprovals((shown) => keepLaterStatuses(shown, result.value.approvals));
        else setApprovalsError(errorText(result, approvalsFallback));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [
    environmentId,
    ownerThreadId,
    checkedBaseRef,
    canCheck,
    canList,
    registry,
    governanceEnvironment.checkBranchProtection,
    governanceEnvironment.listApprovals,
    protectionFallback,
    approvalsFallback,
  ]);

  const recheck = async () => {
    setChecking(true);
    const result = await checkProtection({
      environmentId,
      input: { threadId: ownerThreadId, baseRef: checkedBaseRef },
    });
    setChecking(false);
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success") {
      setProtection(result.value);
      setProtectionError(null);
    } else {
      setProtectionError(errorText(result, protectionFallback));
    }
  };

  const reloadApprovals = async () => {
    const result = await listApprovals({ environmentId, input: {} });
    if (result._tag === "Success") {
      setApprovals((shown) => keepLaterStatuses(shown, result.value.approvals));
      setApprovalsError(null);
    } else {
      setApprovalsError(
        isAtomCommandInterrupted(result) ? approvalsFallback : errorText(result, approvalsFallback),
      );
    }
    return result;
  };

  /** The server can hold an action although its reply was lost, so the list tells the state. */
  const readAfterLostReply = async (before: GovernanceMergeApproval) => {
    const result = await reloadApprovals();
    if (result._tag !== "Success") return;
    const after = result.value.approvals.find((entry) => entry.id === before.id);
    if (after?.status === before.status) {
      setApprovalsError(
        gt`The server did not confirm the request. Refresh the list before you try again.`,
      );
    }
  };

  const decide = async (approval: GovernanceMergeApproval, decision: "approved" | "rejected") => {
    const approvalId = approval.id;
    setPendingApprovalId(approvalId);
    const result = await decideApproval({ environmentId, input: { approvalId, decision } });
    const outcomeUnknown = isAtomCommandOutcomeUnknown(result);
    if (outcomeUnknown) await readAfterLostReply(approval);
    setPendingApprovalId(null);
    if (outcomeUnknown) return;
    if (result._tag === "Success") {
      const decided = result.value.approval;
      setApprovals((shown) =>
        keepLaterStatuses(
          shown,
          shown.map((entry) => (entry.id === approvalId ? decided : entry)),
        ),
      );
    } else {
      setApprovalsError(errorText(result, gt`Could not record the decision.`));
    }
  };

  const merge = async (approval: GovernanceMergeApproval) => {
    setPendingApprovalId(approval.id);
    const result = await executeMerge({
      environmentId,
      input: {
        threadId: approval.threadId,
        prUrl: approval.prUrl,
        headSha: approval.headSha,
        approvalId: approval.id,
      },
    });
    const outcomeUnknown = isAtomCommandOutcomeUnknown(result);
    if (outcomeUnknown) await readAfterLostReply(approval);
    setPendingApprovalId(null);
    if (outcomeUnknown) return;
    if (result._tag === "Success" && result.value.merged) {
      // The server expires a merged request. The entry stays, so an older list cannot restore it.
      setApprovals((shown) =>
        shown.map((entry) =>
          entry.id === approval.id ? { ...entry, status: "expired" as const } : entry,
        ),
      );
      if (approval.cappingOwnerThreadIds.length > 0)
        showGovernanceMergedToast({
          m,
          prUrl: approval.prUrl,
          baseBranchClass: "integration",
          baseRef: approval.baseRef,
        });
      return;
    }
    setApprovalsError(
      result._tag === "Success"
        ? gt`The server did not merge the pull request.`
        : errorText(result, gt`Could not merge the pull request.`),
    );
  };

  const ownerApprovals = approvalsForOwner(approvals, ownerThreadId).filter(
    (approval) => approval.status === "pending" || approval.status === "approved",
  );
  const pendingCount = ownerApprovals.filter((approval) => approval.status === "pending").length;
  const approvedCount = ownerApprovals.length - pendingCount;
  const protectionState = protection === null ? null : resolveBranchProtectionState(protection);
  const recheckButton = (
    <AlertAction>
      <Button
        size="xs"
        variant="outline"
        disabled={checking || !canCheck}
        onClick={() => void recheck()}
      >
        <RefreshCwIcon aria-hidden />
        <T>Check again</T>
      </Button>
    </AlertAction>
  );

  return (
    <section
      ref={sectionRef}
      className="flex flex-col gap-3 rounded-lg border border-border/70 p-3"
      aria-label={gt`Main merges`}
      data-owner-main-merge-panel
    >
      <div className="flex flex-wrap items-center gap-1.5 font-medium text-sm text-foreground">
        <PullRequestGlyph.merged aria-hidden className="size-3.5 text-muted-foreground" />
        <T>Main merges</T>
        {displayBaseRef ? (
          <Badge size="sm" variant="outline">
            {displayBaseRef}
          </Badge>
        ) : null}
        {onOpenMergeRules ? (
          <div className="ml-auto">
            <Button size="xs" variant="ghost-muted" onClick={onOpenMergeRules}>
              <T>Open computer settings</T>
            </Button>
          </div>
        ) : null}
      </div>

      <div
        role="group"
        aria-label={formatOwnerMergeRuleAccessibilityLabel(
          { threadTitle: gt`Applies now`, rule: effectiveRule },
          m,
        )}
        data-applies-now
        className="flex flex-col gap-1 rounded-md border border-border/70 bg-muted/20 px-2.5 py-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            <T>Applies now</T>
          </span>
          {effectiveRule.effectiveLabel.length > 0 ? (
            <Badge size="sm" variant={ruleBadgeVariant(effectiveRule.tone)}>
              {effectiveRule.effectiveLabel}
            </Badge>
          ) : null}
        </div>
        {effectiveRule.summary !== selectedSummary ? (
          <p className="text-xs text-muted-foreground">{effectiveRule.summary}</p>
        ) : null}
        {effectiveRule.source.length > 0 ? (
          <p className="text-2xs text-muted-foreground">{effectiveRule.source}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label>
            <T>Main merges preset</T>
          </Label>
          {canEditGrant ? (
            <span className="text-xs text-muted-foreground">
              <T>Saves immediately</T>
            </span>
          ) : null}
        </div>
        <ToggleGroup
          aria-label={gt`Main merges preset`}
          variant="segmented"
          orientation={narrow ? "vertical" : "horizontal"}
          value={[preset]}
          disabled={!canEditGrant || busy}
          onValueChange={(next) => {
            const value = next[0];
            if (
              value === "human_only" ||
              value === "standard" ||
              value === "strict" ||
              value === "autonomous"
            ) {
              if (value !== preset) onGrantChange({ preset: value });
            }
          }}
        >
          {MERGE_RULES_PRESETS.map((option) => (
            <Toggle key={option} value={option}>
              {mainMergePresetLabel(option, m)}
            </Toggle>
          ))}
        </ToggleGroup>
        <p className="text-xs text-muted-foreground" data-preset-summary>
          {selectedSummary}
        </p>
      </div>

      {grant?.preset === "autonomous" ? (
        <>
          <Alert variant="warning" size="compact">
            <ShieldAlertIcon aria-hidden />
            <AlertDescription>
              <T>
                The Owner can merge without human approval. Each merge targets the exact commit and
                appears in the audit log.
              </T>
            </AlertDescription>
          </Alert>
          {(
            [
              ["requireChecksPassing", gt`CI checks passing`],
              ["requireCleanMergeable", gt`Clean & mergeable`],
              ["requireReviewApproval", gt`Require review approval`],
              ["requireCoverageArtifact", gt`Require coverage report`],
            ] as const
          ).map(([key, label]) => (
            <div key={key} className="flex items-center justify-between gap-2">
              <div>
                <Label htmlFor={key}>{label}</Label>
                {key === "requireChecksPassing" ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Turn this off to allow merges without passing CI checks.</T>
                  </p>
                ) : null}
              </div>
              <Switch
                id={key}
                disabled={!canEditGrant || busy}
                checked={grant[key]}
                onCheckedChange={(checked) => onGrantChange({ ...grant, [key]: checked })}
              />
            </div>
          ))}
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ["maxChangedLines", gt`Line limit`],
                ["maxAutoMergesPerDay", gt`Daily merge limit`],
              ] as const
            ).map(([key, label]) => (
              <div className="grid gap-1" key={key}>
                <Label htmlFor={key}>{label}</Label>
                <Input
                  key={grant.updatedAt}
                  id={key}
                  disabled={!canEditGrant || busy}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  placeholder={gt`Unlimited`}
                  defaultValue={grant[key] ?? ""}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                  onBlur={(event) => {
                    const field = event.currentTarget;
                    const value = field.value === "" ? null : Number(field.value);
                    if (
                      !field.checkValidity() ||
                      (value !== null && !Number.isSafeInteger(value))
                    ) {
                      field.value = String(grant[key] ?? "");
                      return;
                    }
                    if (value !== grant[key]) onGrantChange({ ...grant, [key]: value });
                  }}
                />
              </div>
            ))}
          </div>
        </>
      ) : preset !== "human_only" ? (
        <Alert variant="info" size="compact" data-honesty-note>
          <InfoIcon aria-hidden />
          <AlertDescription>
            <T>
              These rules also protect sensitive files and prevent test coverage from falling. They
              do not prove the business logic is correct.
            </T>
          </AlertDescription>
        </Alert>
      ) : null}

      {protection !== null && protectionState === "unknown" ? (
        <Alert
          variant="default"
          size="compact"
          data-branch-protection-status="unknown"
          data-branch-protection-unknown
        >
          <InfoIcon aria-hidden />
          <AlertTitle>
            {displayBaseRef ? (
              <T>
                GitHub branch protection for <Var>{displayBaseRef}</Var> is unknown
              </T>
            ) : (
              <T>GitHub branch protection is unknown</T>
            )}
          </AlertTitle>
          <AlertDescription>
            <ProtectionIssues
              issues={protection.issues}
              fallback={<T>Could not check GitHub branch protection.</T>}
            />
          </AlertDescription>
          {recheckButton}
        </Alert>
      ) : protection !== null && protectionState === "plan_unavailable" ? (
        <Alert
          variant="info"
          size="compact"
          data-branch-protection-status="plan_unavailable"
          data-branch-protection-unavailable
        >
          <InfoIcon aria-hidden />
          <AlertTitle>
            {displayBaseRef ? (
              <T>
                GitHub branch protection is unavailable for <Var>{displayBaseRef}</Var>
              </T>
            ) : (
              <T>GitHub branch protection is unavailable</T>
            )}
          </AlertTitle>
          <AlertDescription>
            <ProtectionIssues issues={protection.issues} />
          </AlertDescription>
          {recheckButton}
        </Alert>
      ) : protection !== null && protectionState === "unprotected" ? (
        <Alert
          variant="warning"
          size="compact"
          data-branch-protection-status="unprotected"
          data-branch-protection-warning
        >
          <ShieldAlertIcon aria-hidden />
          <AlertTitle>
            {displayBaseRef ? (
              <T>
                <Var>{displayBaseRef}</Var> has no GitHub branch protection
              </T>
            ) : (
              <T>No GitHub branch protection</T>
            )}
          </AlertTitle>
          <AlertDescription>
            <p>
              <T>
                A shell token can merge around the local gates. Turn on branch protection with
                required checks on GitHub.
              </T>
            </p>
            {protection.issues.length > 0 ? <ProtectionIssues issues={protection.issues} /> : null}
          </AlertDescription>
          {recheckButton}
        </Alert>
      ) : protection !== null ? (
        <>
          <div
            className="flex items-center gap-1.5 text-xs text-muted-foreground"
            data-branch-protection-status="protected"
            data-branch-protected
          >
            <ShieldCheckIcon aria-hidden className="size-3.5" />
            {displayBaseRef ? (
              <T>
                <Var>{displayBaseRef}</Var> has GitHub branch protection.
              </T>
            ) : (
              <T>GitHub branch protection is on.</T>
            )}
          </div>
          {protection.issues.length > 0 ? (
            <ul className="list-disc pl-5 text-xs text-muted-foreground">
              {protection.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {protectionError !== null ? (
        <p className="text-xs text-destructive-foreground">{protectionError}</p>
      ) : null}

      <Collapsible>
        <div className="flex flex-col gap-1.5" data-pending-approvals>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {ownerApprovals.length === 0 ? (
              <Label>
                <T>Merge requests</T>
              </Label>
            ) : (
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ConstitutionDisclosureTrigger>
                  <T>Merge requests</T>
                </ConstitutionDisclosureTrigger>
                {pendingCount > 0 ? (
                  <Badge size="sm" variant="warning">
                    {gt`${{ count: String(pendingCount) }} pending`}
                  </Badge>
                ) : null}
                {approvedCount > 0 ? (
                  <Badge size="sm" variant="success">
                    {gt`${{ count: String(approvedCount) }} approved`}
                  </Badge>
                ) : null}
              </div>
            )}
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!canList}
              onClick={() => void reloadApprovals()}
            >
              <RefreshCwIcon aria-hidden />
              <T>Refresh</T>
            </Button>
          </div>
          {approvalsError !== null ? (
            <p className="text-xs text-destructive-foreground">{approvalsError}</p>
          ) : null}
          {ownerApprovals.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No merge waits on this Owner.</T>
            </p>
          ) : (
            <CollapsiblePanel>
              <div className="flex flex-col gap-1.5">
                {ownerApprovals.map((approval, index) => {
                  // Two repositories can share a number, so the name holds the number and the URL.
                  const numberId = `${requestIdPrefix}-request-${index}-number`;
                  const urlId = `${requestIdPrefix}-request-${index}-url`;
                  const number = pullRequestNumberFromUrl(approval.prUrl);
                  const approvalBusy =
                    pendingApprovalId === approval.id ||
                    sharedInFlight.has(mergeApprovalLockKey(environmentId, approval.id));
                  return (
                    <div
                      key={approval.id}
                      role="group"
                      aria-labelledby={number === null ? urlId : `${numberId} ${urlId}`}
                      data-approval-id={approval.id}
                      className="flex flex-col gap-1 rounded-md border border-border/70 p-2"
                    >
                      <div className="flex items-center gap-1.5">
                        {number === null ? null : (
                          <span id={numberId} className="font-mono text-xs font-medium">
                            #{number}
                          </span>
                        )}
                        <Badge
                          size="sm"
                          variant={approval.status === "approved" ? "success" : "warning"}
                          className="ml-auto"
                        >
                          {approval.status === "approved"
                            ? gt({ context: "approval state" })`Approved`
                            : gt({ context: "approval state" })`Pending`}
                        </Badge>
                      </div>
                      <div id={urlId} className="min-w-0">
                        <ApprovalText text={approval.prUrl} />
                      </div>
                      <span className="wrap-anywhere font-mono text-2xs text-muted-foreground">
                        {approval.headSha.slice(0, 12)} → {approval.baseRef}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {approval.status === "pending" ? (
                          <>
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={!canDecide || approvalBusy}
                              onClick={() => void decide(approval, "approved")}
                            >
                              <CheckIcon aria-hidden />
                              <T context="verb">Approve</T>
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost-destructive"
                              disabled={!canDecide || approvalBusy}
                              onClick={() => void decide(approval, "rejected")}
                            >
                              <XIcon aria-hidden />
                              <T context="verb">Reject</T>
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="xs"
                            variant="default"
                            disabled={!canExecute || approvalBusy}
                            onClick={() => void merge(approval)}
                          >
                            <PullRequestGlyph.merged aria-hidden />
                            <T context="verb, merges a pull request">Merge</T>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </CollapsiblePanel>
          )}
        </div>
      </Collapsible>
    </section>
  );
}
