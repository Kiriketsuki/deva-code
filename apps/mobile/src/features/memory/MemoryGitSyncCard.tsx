import {
  deriveKiokuGitSyncState,
  type KiokuGitSyncState,
  type KiokuGitSyncStatus,
} from "@deva/contracts";
import { T, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { GIT_SYNC_STATE_LABELS } from "./memoryHelpers";

function gitSyncBadgeClasses(state: KiokuGitSyncState): {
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

export function GitSyncStatusCard(props: {
  readonly gitSync: KiokuGitSyncStatus | undefined;
  readonly canSync: boolean;
  readonly syncing: boolean;
  readonly onSync: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const status = props.gitSync;
  const state = deriveKiokuGitSyncState(status);
  const badgeClasses = gitSyncBadgeClasses(state);
  const dirtyCount = status?.dirtyCount ?? 0;
  const behindCount = status?.behindCount ?? 0;
  const aheadCount = status?.aheadCount ?? 0;

  return (
    <View className="flex-row items-center justify-between gap-3 rounded-[22px] bg-grouped-card px-4 py-3">
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row flex-wrap items-center gap-2">
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            <T>Kioku Git Sync</T>
          </Text>
          <View className={cn("rounded-full px-2.5 py-0.5", badgeClasses.container)}>
            <Text textRole="caption" className={cn("font-t3-medium", badgeClasses.text)}>
              {m(GIT_SYNC_STATE_LABELS[state])}
            </Text>
          </View>
        </View>
        <Text textRole="caption" className="text-foreground-muted">
          {status?.branch
            ? gt`${{ branch: status.branch }} · ${{ uncommitted: dirtyCount }} uncommitted · ${{ behind: behindCount }} behind · ${{ ahead: aheadCount }} ahead`
            : gt`${{ uncommitted: dirtyCount }} uncommitted · ${{ behind: behindCount }} behind · ${{ ahead: aheadCount }} ahead`}
        </Text>
        {status?.lastError ? (
          <Text textRole="caption" className="text-danger-foreground">
            {status.lastError}
          </Text>
        ) : null}
      </View>
      <Button
        label={gt`Sync`}
        icon="arrow.triangle.2.circlepath"
        size="compact"
        tone="secondary"
        disabled={!props.canSync || props.syncing || state === "unavailable"}
        loading={props.syncing}
        onPress={props.onSync}
      />
    </View>
  );
}
