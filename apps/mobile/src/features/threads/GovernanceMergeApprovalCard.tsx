import {
  actOnMainMerge,
  mainMergeRequestsAtom,
  type MainMergeAction,
} from "@deva/client-runtime/state/thread-governance";

import type { ScopedThreadRef, GovernanceMergeApproval } from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext, useState } from "react";
import { useGT } from "gt-react-native";
import { threadGovernanceEnvironment } from "../../state/threadGovernance";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
export function GovernanceMergeApprovalCard({
  environmentId,
  threadId,
  governance = threadGovernanceEnvironment,
  constitution = threadConstitutionEnvironment,
}: ScopedThreadRef & {
  governance?: typeof threadGovernanceEnvironment;
  constitution?: typeof threadConstitutionEnvironment;
}) {
  const registry = useContext(RegistryContext);
  const gt = useGT();

  const canList = useAtomValue(governance.listApprovals.permissionAtom(environmentId));
  const canDecide = useAtomValue(governance.decideApproval.permissionAtom(environmentId));
  const canMerge = useAtomValue(governance.executeMerge.permissionAtom(environmentId));
  const canEdit = useAtomValue(constitution.update.permissionAtom(environmentId));
  const owner = useAtomValue(constitution.cachedAtom({ environmentId, threadId }));
  const [pending] = useState(() =>
    mainMergeRequestsAtom(environmentId, threadId, governance, constitution),
  );
  const requests = useAtomValue(pending);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (approval: GovernanceMergeApproval, action: MainMergeAction) => {
    setBusy(true);
    setError(null);
    try {
      await actOnMainMerge(registry, environmentId, approval, action, governance, constitution);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not complete the merge request.`);
    }
    // A failed action can mean the request expired, so the list reloads either way.
    registry.refresh(pending);
    setBusy(false);
  };
  if (!canList) return null;
  return (
    <>
      {error ? <Text accessibilityRole="alert">{error}</Text> : null}
      {requests.map((approval) => {
        const details = approval.mainRequest;
        if (!details || approval.threadId !== threadId) return null;
        const heading = gt`Owner wants to merge PR #${{ number: String(details.prNumber) }} into ${{ branch: approval.baseRef }}`;
        const stats =
          details.checksTotal === undefined
            ? gt`${{ lines: String(details.changedLines) }} changed lines`
            : gt`${{ lines: String(details.changedLines) }} changed lines · ${{ passed: String(details.checksPassed) }}/${{ total: String(details.checksTotal) }} checks passing`;
        const actions = [
          { key: "approve", label: gt`Approve once`, enabled: canDecide && canMerge },
          ...(owner?.threadRole === "owner" && owner.mainMergeGrant?.preset !== "autonomous"
            ? [
                {
                  key: "autonomous" as const,
                  label: gt`Switch to Autonomous`,
                  enabled: canEdit && canMerge,
                },
              ]
            : []),
          { key: "decline", label: gt`Decline`, enabled: canDecide },
        ] as const;
        return (
          <View key={approval.id} className="gap-2 rounded-2xl bg-grouped-card p-3">
            <Text className="font-t3-semibold">{heading}</Text>
            <Text>{details.prTitle}</Text>
            <Text>{stats}</Text>
            <Text>{details.reasons.join(" ")}</Text>
            <View className="flex-row flex-wrap gap-2">
              {actions.map((action) => (
                <Button
                  key={action.key}
                  size="compact"
                  label={action.label}
                  disabled={busy || !action.enabled}
                  onPress={() => void act(approval, action.key)}
                />
              ))}
            </View>
          </View>
        );
      })}
    </>
  );
}
