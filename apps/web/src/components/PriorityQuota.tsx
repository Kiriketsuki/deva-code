import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef } from "react";
import { useGT, useMessages } from "gt-react";
import type {
  EnvironmentId,
  ThreadGroup,
  FallbackRerouteEvent,
  ProviderQuotaSnapshot,
} from "@deva/contracts";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import {
  badgeSource,
  threadPriority,
  priorityLabel,
  priorityChoices,
  groupPriority,
  groupPriorityInput,
  crunchSummary,
  newReroutes,
  quotaStatus,
} from "@deva/client-runtime/state/priority-quota";
import { priorityQuota } from "../state/priorityQuota";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useClientSettings } from "../hooks/useSettings";
import { formatDateTimeTimestamp } from "../timestampFormat";
import { MenuItem, MenuSub, MenuSubPopup, MenuSubTrigger } from "./ui/menu";
import { toastManager } from "./ui/toast";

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
    <SharedTooltipTrigger
      label={source ? m(source) : ""}
      render={
        <span
          className={
            result.source === "explicit"
              ? "me-1 rounded bg-primary/10 px-1 text-3xs font-semibold text-primary"
              : "me-1 rounded bg-muted px-1 text-3xs text-muted-foreground"
          }
        />
      }
    >
      {m(priorityLabel(result.priority))}
    </SharedTooltipTrigger>
  );
}

export function GroupPriority({
  environmentId,
  group,
  multiple,
  menu = false,
}: {
  environmentId: EnvironmentId;
  group: ThreadGroup;
  multiple: boolean;
  menu?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const label = config?.environment.label ?? environmentId;
  const title = multiple ? gt`Set priority on ${{ label }}` : gt`Set priority`;
  const groups = useAtomValue(priorityQuota.groupsAtom(environmentId));
  const canSet = useAtomValue(priorityQuota.setGroupPriority.permissionAtom(environmentId));
  const change = useAtomCommand(priorityQuota.setGroupPriority);
  const groupParents = useAtomValue(
    priorityQuota.groupParentsAtom(group.parentGroupId ? environmentId : null),
  );
  const result = groupPriority(group, groups, groupParents);
  const inherited = !groups.some((entry) => entry.scopeId === group.id);
  if (!menu)
    return result.source === "default" ? null : (
      <SharedTooltipTrigger
        label={inherited ? gt`Inherited from group on ${{ label }}` : title}
        render={
          <span
            className={
              inherited ? "text-xs text-muted-foreground" : "text-xs font-semibold text-primary"
            }
          />
        }
      >
        {m(priorityLabel(result.priority))}
      </SharedTooltipTrigger>
    );
  return (
    <MenuSub>
      <MenuSubTrigger disabled={!canSet}>{title}</MenuSubTrigger>
      <MenuSubPopup>
        {priorityChoices.map((priority) => (
          <MenuItem
            key={priority ?? "clear"}
            onClick={async () => {
              const response = await change({
                environmentId,
                input: groupPriorityInput(group, priority),
              });
              if (response._tag === "Failure")
                toastManager.add({ type: "error", title: gt`Could not change priority` });
            }}
          >
            {m(priorityLabel(priority))}
            {result.source !== "default" && !inherited && result.priority === priority
              ? " ✓"
              : null}
          </MenuItem>
        ))}
      </MenuSubPopup>
    </MenuSub>
  );
}

export function ProviderQuota({ provider }: { provider: ProviderQuotaSnapshot }) {
  const gt = useGT();
  const m = useMessages();
  const format = useClientSettings((s) => s.timestampFormat);
  return (
    <span className="break-words">
      {provider.displayName ?? provider.providerInstanceId} · {m(quotaStatus[provider.quotaStatus])}{" "}
      ·{" "}
      {provider.remainingPct === null
        ? gt`Remaining quota unknown`
        : gt`${{ percent: Math.round(provider.remainingPct) }}% left`}{" "}
      ·{" "}
      {provider.resetsAt
        ? gt`Resets ${{ time: formatDateTimeTimestamp(provider.resetsAt, format) }}`
        : gt`Reset unknown`}
    </span>
  );
}

function EnvironmentNotices({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const snapshot = useAtomValue(priorityQuota.snapshotAtom(environmentId));
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canApply = useAtomValue(priorityQuota.applyReroute.permissionAtom(environmentId));
  const canDismiss = useAtomValue(priorityQuota.dismissReroute.permissionAtom(environmentId));
  const apply = useAtomCommand(priorityQuota.applyReroute);
  const dismiss = useAtomCommand(priorityQuota.dismissReroute);
  const previous = useRef<readonly FallbackRerouteEvent[] | null>(null);
  const open = useRef(new Map<string, string>());
  const events = snapshot?.recentReroutes;
  const label = config?.environment.label ?? environmentId;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Keep imperative toasts in sync with reroutes and permissions.
  useEffect(() => {
    if (!events) return;
    for (const [id, toast] of open.current) {
      if (
        !events.some((event) => event.id === id && event.status === "suggested") ||
        !canApply ||
        !canDismiss
      ) {
        toastManager.close(toast);
        open.current.delete(id);
      }
    }
    const visible = events.filter(
      (event) => event.status !== "suggested" || (canApply && canDismiss),
    );
    for (const event of newReroutes(previous.current, visible)) {
      const from = event.fromProviderInstanceId;
      const to = event.toProviderInstanceId;
      const suggestion = event.status === "suggested";
      const run = async (command: typeof apply) => {
        const response = await command({ environmentId, input: { eventId: event.id } });
        if (response._tag === "Failure") {
          toastManager.add({ type: "error", title: gt`Could not update reroute` });
          previous.current = previous.current?.filter((item) => item.id !== event.id) ?? null;
        }
      };
      const id = toastManager.add({
        type: suggestion ? "info" : "success",
        title: suggestion
          ? gt`Switch ${{ from }} → ${{ to }}?`
          : gt`Switched ${{ from }} → ${{ to }}`,
        description: [label, event.threadId, event.reason].join(" · "),
        ...(suggestion
          ? {
              timeout: 0,
              actionProps: { children: gt`Apply`, onClick: () => void run(apply) },
              data: {
                secondaryActionProps: { children: gt`Dismiss`, onClick: () => void run(dismiss) },
              },
            }
          : {}),
      });
      if (suggestion) open.current.set(event.id, id);
    }
    previous.current = visible;
  }, [events, environmentId, label, gt, apply, dismiss, canApply, canDismiss]);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Close this environment's toasts on unmount.
  useEffect(() => {
    const toasts = open.current;
    return () => {
      for (const id of toasts.values()) toastManager.close(id);
      toasts.clear();
      previous.current = null;
    };
  }, []);
  const summary = snapshot && crunchSummary(snapshot);
  if (!summary) return null;
  return (
    <div
      role="status"
      className="grid gap-0.5 border-y border-border bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground"
    >
      <strong className="text-foreground">
        {gt`Crunch mode`} · {label}
      </strong>
      {summary.providers.map((provider) => (
        <ProviderQuota key={provider.providerInstanceId} provider={provider} />
      ))}
      {summary.allowed.length
        ? gt`Allowed priorities: ${{ priorities: summary.allowed.join(", ") }}`
        : gt`All resumes paused`}
    </div>
  );
}

export function QuotaNotices() {
  const ids = useAtomValue(priorityQuota.environmentIdsAtom);
  return ids.map((environmentId) => (
    <EnvironmentNotices key={environmentId} environmentId={environmentId} />
  ));
}
