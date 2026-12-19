import {
  buildMainMergeGrant,
  type EnvironmentId,
  type GovernanceBranchProtectionCheckResult,
  type GovernanceMergeApproval,
  type MainMergeGrant,
  type MainMergeGrantPreset,
  type ThreadId,
} from "@deva/contracts";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { approvalsForOwner } from "@deva/client-runtime/state/thread-governance";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  CheckIcon,
  InfoIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  XIcon,
} from "lucide-react";
import { useContext, useEffect, useState } from "react";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";

import { threadGovernanceEnvironment } from "~/state/threadGovernance";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  ONE_CLICK_REVERT_REASON,
  showGovernanceMergedToast,
  showGovernanceRevertResultToast,
} from "./governanceMergeToast";

const PRESETS: ReadonlyArray<MainMergeGrantPreset> = ["human_only", "standard", "strict"];

const PRESET_LABELS: Readonly<Record<MainMergeGrantPreset, string | Msg>> = {
  human_only: msg({ context: "main merge preset" })`Human only`,
  standard: msg({ context: "main merge preset" })`Standard`,
  strict: msg({ context: "main merge preset" })`Strict`,
};

const PRESET_LIMIT_STAMP = { updatedAt: "1970-01-01T00:00:00.000Z", updatedBy: "preview" };

function presetSummary(preset: MainMergeGrantPreset, m: ReturnType<typeof useMessages>): string {
  if (preset === "human_only") return m(msg("Only a human merges into the default branch."));
  const limits = buildMainMergeGrant(preset, PRESET_LIMIT_STAMP);
  return limits.requireTestsForNonDoc
    ? m(
        msg`At most ${{ lines: String(limits.maxChangedLines) }} changed lines and ${{ merges: String(limits.maxAutoMergesPerDay) }} automatic merges a day. Non-doc diffs must change tests. All 5 invariants must pass.`,
      )
    : m(
        msg`At most ${{ lines: String(limits.maxChangedLines) }} changed lines and ${{ merges: String(limits.maxAutoMergesPerDay) }} automatic merges a day. All 5 invariants must pass.`,
      );
}

function errorText(result: Parameters<typeof squashAtomCommandFailure>[0], fallback: string) {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : fallback;
}

export interface OwnerMainMergePanelProps {
  readonly environmentId: EnvironmentId;
  readonly ownerThreadId: ThreadId;
  readonly grant: MainMergeGrant | null;
  readonly canEditGrant: boolean;
  readonly busy: boolean;
  readonly onPresetChange: (preset: MainMergeGrantPreset) => void;
  /** Runs after a revert, because the server reset the grant to `human_only`. */
  readonly onGrantReset: () => void;
  readonly baseRef?: string | undefined;
  readonly governanceEnvironment?: typeof threadGovernanceEnvironment | undefined;
}

export function OwnerMainMergePanel({
  environmentId,
  ownerThreadId,
  grant,
  canEditGrant,
  busy,
  onPresetChange,
  onGrantReset,
  baseRef = "main",
  governanceEnvironment = threadGovernanceEnvironment,
}: OwnerMainMergePanelProps) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const preset = grant?.preset ?? "human_only";

  const canCheck = useAtomValue(
    governanceEnvironment.checkBranchProtection.permissionAtom(environmentId),
  );
  const canList = useAtomValue(governanceEnvironment.listApprovals.permissionAtom(environmentId));
  const canDecide = useAtomValue(
    governanceEnvironment.decideApproval.permissionAtom(environmentId),
  );
  const canExecute = useAtomValue(governanceEnvironment.executeMerge.permissionAtom(environmentId));
  const canRevert = useAtomValue(governanceEnvironment.revertMerge.permissionAtom(environmentId));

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
  const revertMerge = useAtomCommand(governanceEnvironment.revertMerge, { reportFailure: false });

  const [protection, setProtection] = useState<GovernanceBranchProtectionCheckResult | null>(null);
  const [protectionError, setProtectionError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [approvals, setApprovals] = useState<ReadonlyArray<GovernanceMergeApproval>>([]);
  const [approvalsError, setApprovalsError] = useState<string | null>(null);
  const [pendingApprovalId, setPendingApprovalId] = useState<string | null>(null);

  const protectionFallback = gt`Could not check branch protection.`;
  const approvalsFallback = gt`Could not load approvals.`;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- reads GitHub protection and approvals over RPC once per Owner panel
  useEffect(() => {
    let cancelled = false;
    if (canCheck) {
      void runAtomCommand(
        registry,
        governanceEnvironment.checkBranchProtection,
        { environmentId, input: { threadId: ownerThreadId, baseRef } },
        { reportFailure: false },
      ).then((result) => {
        if (cancelled || isAtomCommandInterrupted(result)) return;
        if (result._tag === "Success") setProtection(result.value);
        else setProtectionError(errorText(result, protectionFallback));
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
        if (result._tag === "Success") setApprovals(result.value.approvals);
        else setApprovalsError(errorText(result, approvalsFallback));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [
    environmentId,
    ownerThreadId,
    baseRef,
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
      input: { threadId: ownerThreadId, baseRef },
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
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success") {
      setApprovals(result.value.approvals);
      setApprovalsError(null);
    } else {
      setApprovalsError(errorText(result, approvalsFallback));
    }
  };

  const decide = async (approvalId: string, decision: "approved" | "rejected") => {
    setPendingApprovalId(approvalId);
    const result = await decideApproval({ environmentId, input: { approvalId, decision } });
    setPendingApprovalId(null);
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success") {
      setApprovals(
        approvals.map((entry) => (entry.id === approvalId ? result.value.approval : entry)),
      );
    } else {
      setApprovalsError(errorText(result, gt`Could not record the decision.`));
    }
  };

  const revert = async (prUrl: string) => {
    const result = await revertMerge({
      environmentId,
      input: { threadId: ownerThreadId, prUrl, reason: ONE_CLICK_REVERT_REASON },
    });
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success") {
      showGovernanceRevertResultToast({ m, revertPrUrl: result.value.revertPrUrl });
      onGrantReset();
    } else {
      showGovernanceRevertResultToast({
        m,
        revertPrUrl: null,
        error: errorText(result, gt`The revert failed.`),
      });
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
    setPendingApprovalId(null);
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success" && result.value.merged) {
      setApprovals(approvals.filter((entry) => entry.id !== approval.id));
      showGovernanceMergedToast({
        m,
        prUrl: approval.prUrl,
        onRevert: () => void (canRevert ? revert(approval.prUrl) : undefined),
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
  const unprotected = protection !== null && !protection.protected;

  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-border/70 p-3"
      aria-label={gt`Main merge`}
      data-owner-main-merge-panel
    >
      <div className="flex items-center gap-1.5 font-medium text-sm text-foreground">
        <PullRequestGlyph.merged aria-hidden className="size-3.5 text-muted-foreground" />
        <T>Main merge</T>
        <Badge size="sm" variant="outline" className="ml-auto">
          {baseRef}
        </Badge>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label>
          <T>Merge preset</T>
        </Label>
        <ToggleGroup
          aria-label={gt`Main merge preset`}
          variant="segmented"
          value={[preset]}
          disabled={!canEditGrant || busy}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "human_only" || value === "standard" || value === "strict") {
              if (value !== preset) onPresetChange(value);
            }
          }}
        >
          {PRESETS.map((option) => (
            <Toggle key={option} value={option}>
              {m(PRESET_LABELS[option])}
            </Toggle>
          ))}
        </ToggleGroup>
        <p className="text-xs text-muted-foreground" data-preset-summary>
          {presetSummary(preset, m)}
        </p>
      </div>

      {preset !== "human_only" ? (
        <Alert variant="info" size="compact" data-honesty-note>
          <InfoIcon aria-hidden />
          <AlertDescription>
            <T>
              These gates verify required checks, protected paths, the test ratchet, and an
              independent diff review. They do not prove the business logic is correct.
            </T>
          </AlertDescription>
        </Alert>
      ) : null}

      {unprotected ? (
        <Alert variant="warning" size="compact" data-branch-protection-warning>
          <ShieldAlertIcon aria-hidden />
          <AlertTitle>
            <T>
              <Var>{baseRef}</Var> has no GitHub branch protection
            </T>
          </AlertTitle>
          <AlertDescription>
            <T>
              A shell token can merge around the local gates. Turn on branch protection with
              required checks on GitHub.
            </T>
          </AlertDescription>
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
        </Alert>
      ) : protection !== null ? (
        <div
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
          data-branch-protected
        >
          <ShieldCheckIcon aria-hidden className="size-3.5" />
          <T>
            <Var>{baseRef}</Var> has GitHub branch protection.
          </T>
        </div>
      ) : null}
      {protection !== null && protection.issues.length > 0 && !unprotected ? (
        <ul className="list-disc pl-5 text-xs text-muted-foreground">
          {protection.issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      ) : null}
      {protectionError !== null ? (
        <p className="text-xs text-destructive-foreground">{protectionError}</p>
      ) : null}

      <div className="flex flex-col gap-1.5" data-pending-approvals>
        <div className="flex items-center justify-between gap-2">
          <Label>
            <T>Cascade approvals</T>
          </Label>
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
          ownerApprovals.map((approval) => (
            <div
              key={approval.id}
              data-approval-id={approval.id}
              className="flex flex-col gap-1 rounded-md border border-border/70 p-2"
            >
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{approval.prUrl}</span>
                <Badge size="sm" variant={approval.status === "approved" ? "success" : "warning"}>
                  {approval.status === "approved"
                    ? gt({ context: "approval state" })`Approved`
                    : gt({ context: "approval state" })`Pending`}
                </Badge>
              </div>
              <span className="font-mono text-2xs text-muted-foreground">
                {approval.headSha.slice(0, 12)} → {approval.baseRef}
              </span>
              <div className="flex items-center gap-1.5">
                {approval.status === "pending" ? (
                  <>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canDecide || pendingApprovalId === approval.id}
                      onClick={() => void decide(approval.id, "approved")}
                    >
                      <CheckIcon aria-hidden />
                      <T context="verb">Approve</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      disabled={!canDecide || pendingApprovalId === approval.id}
                      onClick={() => void decide(approval.id, "rejected")}
                    >
                      <XIcon aria-hidden />
                      <T context="verb">Reject</T>
                    </Button>
                  </>
                ) : (
                  <Button
                    size="xs"
                    variant="default"
                    disabled={!canExecute || pendingApprovalId === approval.id}
                    onClick={() => void merge(approval)}
                  >
                    <PullRequestGlyph.merged aria-hidden />
                    <T context="verb, merges a pull request">Merge</T>
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
