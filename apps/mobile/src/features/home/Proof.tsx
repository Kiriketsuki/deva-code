import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import type { WorkspaceDecision, WorkspaceSummary } from "./workspaceOverview.logic";

type Item = EnvironmentThreadShell | WorkspaceDecision;
type OpenThread = (thread: EnvironmentThreadShell) => void;

const threadOf = (item: Item) => ("thread" in item ? item.thread : item);
function itemKey(item: Item) {
  const thread = threadOf(item);
  return scopedThreadKey(thread.environmentId, thread.id);
}

function ProofCard(props: {
  readonly items: readonly Item[];
  readonly onOpen: OpenThread;
  readonly stacked: boolean;
}) {
  const gt = useGT();
  const [key, setKey] = useState<string | null>(null);
  const count = props.items.length;
  const index =
    key === null
      ? 0
      : Math.max(
          0,
          props.items.findIndex((item) => itemKey(item) === key),
        );
  const entry = props.items[index];
  if (!entry) return null;
  const thread = threadOf(entry);
  const request = "thread" in entry ? entry.kind : null;
  const failed = thread.latestRun?.status === "failed";
  const color = request
    ? "text-warning-foreground"
    : failed
      ? "text-danger-foreground"
      : "text-update-foreground";
  const tint = request
    ? "accent-warning-foreground"
    : failed
      ? "accent-danger-foreground"
      : "accent-update-foreground";
  const label = request ? gt`Needs you` : gt`New results`;
  const state =
    request === "input"
      ? gt`Question`
      : request === "approval"
        ? gt`Approval`
        : request === "action"
          ? gt`Action needed`
          : failed
            ? gt`Failed`
            : gt`Finished`;
  const linked = thread.linkedPullRequest ?? thread.branchPullRequest;
  const next = props.items[(index + 1) % count];
  return (
    <View className={props.stacked ? "gap-1" : "min-w-0 flex-1 gap-1"}>
      <View className="min-h-11 flex-row items-center justify-between gap-1">
        <Text accessibilityRole="header" textRole="footnote" className="shrink font-t3-semibold">
          {label}
        </Text>
        {count > 1 && next ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              request
                ? gt`Next request, ${{ position: index + 1 }} of ${{ count }}`
                : gt`Next result, ${{ position: index + 1 }} of ${{ count }}`
            }
            className="min-h-11 min-w-11 flex-row items-center justify-end gap-0.5 active:opacity-70"
            onPress={() => setKey(itemKey(next))}
          >
            <Text textRole="caption" className="tabular-nums text-foreground-secondary">
              {index + 1} / {count}
            </Text>
            <SymbolView
              name="chevron.right"
              size={13}
              tintColorClassName="accent-foreground-muted"
            />
          </Pressable>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open thread ${{ title: thread.title }}`}
        accessibilityHint={state}
        className={cn(
          "justify-between gap-3 overflow-hidden rounded-xl border border-border bg-card p-3 active:opacity-70",
          props.stacked ? "min-h-28" : "min-h-44 grow",
        )}
        onPress={() => props.onOpen(thread)}
      >
        <View className="flex-row items-center gap-1.5">
          <SymbolView
            name={request || failed ? "exclamationmark.circle" : "checkmark.circle"}
            size={15}
            tintColorClassName={tint}
          />
          <Text textRole="caption" className={cn("shrink font-t3-medium", color)}>
            {state}
          </Text>
        </View>
        <Text
          textRole="headline"
          numberOfLines={3}
          accessibilityLiveRegion="polite"
          className="font-t3-semibold tracking-tight"
        >
          {thread.title}
        </Text>
        <View className="min-h-8 flex-row items-center gap-1.5 border-t border-border pt-2">
          {linked ? (
            <SymbolView
              name={PullRequestGlyph.pullRequest}
              size={14}
              tintColorClassName="accent-primary-text"
            />
          ) : null}
          <Text
            textRole="caption"
            numberOfLines={1}
            className="min-w-0 flex-1 text-foreground-muted"
          >
            {linked
              ? `#${linked.number}`
              : (thread.group?.name ?? thread.branch ?? gt`Open thread`)}
          </Text>
          <SymbolView name="arrow.up.right" size={16} tintColorClassName="accent-primary-text" />
        </View>
      </Pressable>
    </View>
  );
}

export function Proof(props: {
  readonly summary: WorkspaceSummary;
  readonly compact: boolean;
  readonly onOpen: OpenThread;
}) {
  const { fontScale } = useWindowDimensions();
  const { decisions } = props.summary;
  // The phone counts its updates in the quiet line under the threads.
  const updates = props.compact ? props.summary.updates : [];
  if (updates.length === 0 && decisions.length === 0) return null;
  const stacked = props.compact || fontScale > 1.25;
  return (
    <View className={stacked ? "gap-2 pb-3" : "flex-row gap-2 pb-3"}>
      <ProofCard stacked={stacked} items={decisions} onOpen={props.onOpen} />
      <ProofCard stacked={stacked} items={updates} onOpen={props.onOpen} />
    </View>
  );
}
