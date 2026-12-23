import { useMemo } from "react";
import { Atom } from "effect/reactivity";
import type { MenuAction } from "@react-native-menu/menu";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { AuthOrchestrationOperateScope } from "@deva/contracts";
import { useEnvironmentScope } from "../../state/session";
import type {
  EnvironmentId,
  ThreadGroup,
  ThreadPriority,
  ThreadId,
  ProviderQuotaSnapshot,
} from "@deva/contracts";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import {
  badgeSource,
  groupPriority,
  groupPriorityInput,
  priorityChoices,
  threadPriority,
  priorityLabel,
  quotaStatus,
} from "@deva/client-runtime/state/priority-quota";
import { priorityQuota, quotaNoticeAtom } from "../../state/priorityQuota";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";

export function useChangePriority(environmentId: EnvironmentId) {
  const canChange = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const change = useAtomCommand(threadEnvironment.updateMetadata);
  const gt = useGT();
  return {
    canChange,
    changePriority: async (threadId: ThreadId, priority: ThreadPriority | null) => {
      if (!canChange) return;
      const response = await change({ environmentId, input: { threadId, priority } });
      if (response._tag === "Failure") Dialog.alert(gt`Could not change priority`, gt`Try again.`);
    },
  };
}
export function useGroupPriorityMenu(group: ThreadGroup, environmentIds: readonly EnvironmentId[]) {
  const gt = useGT();
  const m = useMessages();
  const change = useAtomCommand(priorityQuota.setGroupPriority);
  const nested = group.parentGroupId != null;
  const hostsAtom = useMemo(
    () =>
      Atom.make((get) =>
        environmentIds.flatMap((environmentId) => {
          const config = get(serverEnvironment.configValueAtom(environmentId));
          if (!config?.settings.threadGroupsEnabled) return [];
          return [
            {
              environmentId,
              label: config.environment.label,
              canSet: get(priorityQuota.setGroupPriority.permissionAtom(environmentId)),
              groups: get(priorityQuota.groupsAtom(environmentId)),
              groupParents: get(priorityQuota.groupParentsAtom(nested ? environmentId : null)),
            },
          ];
        }),
      ),
    [environmentIds, nested],
  );
  const hosts = useAtomValue(hostsAtom);
  const handlers = new Map<string, () => Promise<void>>();
  const actions: MenuAction[] = hosts.map(
    ({ environmentId, label, canSet, groups, groupParents }) => {
      const effective = groupPriority(group, groups, groupParents);
      const direct =
        effective.source !== "default" && groups.some((entry) => entry.scopeId === group.id);
      return {
        id: "group-priority:" + environmentId,
        title: hosts.length > 1 ? gt`Set priority on ${{ label }}` : gt`Set priority`,
        image: "flag",
        attributes: { disabled: !canSet },
        subactions: priorityChoices.map((priority) => {
          const id = "group-priority:" + (priority ?? "clear") + ":" + environmentId;
          if (canSet)
            handlers.set(id, async () => {
              const response = await change({
                environmentId,
                input: groupPriorityInput(group, priority),
              });
              if (response._tag === "Failure")
                Dialog.alert(gt`Could not change priority`, gt`Try again.`);
            });
          return {
            id,
            title: m(priorityLabel(priority)),
            state: direct && effective.priority === priority ? "on" : "off",
          };
        }),
      };
    },
  );
  return { actions, run: (id: string) => handlers.get(id)?.() };
}

export function ThreadPriorityBadge({ thread }: { thread: EnvironmentThreadShell }) {
  const m = useMessages();
  const groups = useAtomValue(priorityQuota.groupsAtom(thread.environmentId));
  const parents = useAtomValue(
    priorityQuota.parentsAtom(
      !thread.priority && thread.lineage.parentThreadId ? thread.environmentId : null,
    ),
  );
  const groupParents = useAtomValue(
    priorityQuota.groupParentsAtom(
      !thread.priority && thread.group?.parentGroupId ? thread.environmentId : null,
    ),
  );
  const result = threadPriority(thread, groups, parents, groupParents);
  if (!result) return null;
  const source = badgeSource(result.source);
  return (
    <Text
      accessibilityHint={source ? m(source) : undefined}
      className={
        result.source === "explicit"
          ? "mr-1 rounded bg-subtle-strong px-1 text-xs font-t3-medium text-foreground"
          : "mr-1 px-1 text-xs text-foreground-muted"
      }
    >
      {m(priorityLabel(result.priority))}
    </Text>
  );
}

export function ProviderQuota({ provider }: { provider: ProviderQuotaSnapshot }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <Text className="text-xs text-foreground-muted">
      {provider.displayName ?? provider.providerInstanceId} · {m(quotaStatus[provider.quotaStatus])}{" "}
      ·{" "}
      {provider.remainingPct === null
        ? gt`Remaining quota unknown`
        : gt`${{ percent: Math.round(provider.remainingPct) }}% left`}{" "}
      ·{" "}
      {provider.resetsAt
        ? gt`Resets ${{ time: new Date(provider.resetsAt).toLocaleString() }}`
        : gt`Reset unknown`}
    </Text>
  );
}

function EnvironmentNotices(props: {
  readonly environmentId: EnvironmentId;
  readonly placement: "usage" | "sidebar";
}) {
  const { environmentId } = props;
  const gt = useGT();
  const notice = useAtomValue(quotaNoticeAtom(environmentId));
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canApply = useAtomValue(priorityQuota.applyReroute.permissionAtom(environmentId));
  const canDismiss = useAtomValue(priorityQuota.dismissReroute.permissionAtom(environmentId));
  const apply = useAtomCommand(priorityQuota.applyReroute);
  const dismiss = useAtomCommand(priorityQuota.dismissReroute);
  if (notice === null) return null;
  const { allowed, suggestions } = notice;
  // The sidebar has no Usage badge to explain, so it stays with crunch mode and suggestions.
  const providers =
    props.placement === "usage"
      ? notice.providers
      : notice.providers.filter((provider) => allowed !== null && provider.crunchActive);
  if (props.placement === "sidebar" && allowed === null && !suggestions.length) return null;
  const run = async (command: typeof apply, eventId: string) => {
    const response = await command({ environmentId, input: { eventId } });
    if (response._tag === "Failure") Dialog.alert(gt`Could not update reroute`, gt`Try again.`);
  };
  return (
    <View
      className={cn(
        "gap-1 rounded-xl bg-grouped-card p-3",
        props.placement === "sidebar" && "mx-3 my-1 android:mx-5 android:mb-2 android:mt-0",
      )}
    >
      <Text className="font-t3-medium text-foreground">
        {config?.environment.label ?? environmentId}
      </Text>
      {allowed ? (
        <Text className="text-sm text-foreground">
          {gt`Crunch mode`} ·{" "}
          {allowed.length
            ? gt`Allowed priorities: ${{ priorities: allowed.join(", ") }}`
            : gt`All resumes paused`}
        </Text>
      ) : null}
      {providers.map((provider) => (
        <ProviderQuota key={provider.providerInstanceId} provider={provider} />
      ))}
      {suggestions.map((event) => (
        <View key={event.id} className="gap-1">
          <Text className="text-sm text-foreground">
            {event.fromProviderInstanceId} → {event.toProviderInstanceId}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {event.threadId} · {event.reason}
          </Text>
          <View className="flex-row gap-2">
            <Button
              size="compact"
              tone="primary"
              disabled={!canApply}
              label={gt`Apply`}
              onPress={() => void run(apply, event.id)}
            />
            <Button
              size="compact"
              disabled={!canDismiss}
              label={gt`Dismiss`}
              onPress={() => void run(dismiss, event.id)}
            />
          </View>
        </View>
      ))}
    </View>
  );
}
export function QuotaNotices(props: { readonly placement: "usage" | "sidebar" }) {
  const ids = useAtomValue(priorityQuota.environmentIdsAtom);
  return ids.map((environmentId) => (
    <EnvironmentNotices
      key={environmentId}
      environmentId={environmentId}
      placement={props.placement}
    />
  ));
}
