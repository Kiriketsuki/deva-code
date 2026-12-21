import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { useAtomValue, useAtomSet } from "@effect/atom-react";
import { Image } from "expo-image";
import { part, plural, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { pendingDigestsAtom, selectedDigestAtom } from "../../state/awayNotifications";
import { useClearAwayUpdates } from "./useClearAwayUpdates";
import type { WorkspaceDecision, WorkspaceSummary } from "./workspaceOverview.logic";

type OpenThread = (thread: EnvironmentThreadShell) => void;

function Decision(props: {
  readonly decisions: ReadonlyArray<WorkspaceDecision>;
  readonly compact: boolean;
  readonly onOpen: OpenThread;
}) {
  const gt = useGT();
  const [selected, setSelected] = useState<string | null>(null);
  const index =
    selected === null
      ? 0
      : Math.max(
          0,
          props.decisions.findIndex(
            ({ thread }) => scopedThreadKey(thread.environmentId, thread.id) === selected,
          ),
        );
  const current = props.decisions[index];
  if (current === undefined) return null;
  const { thread, kind } = current;
  const count = props.decisions.length;
  const next = props.decisions[(index + 1) % count];
  const action =
    kind === "approval"
      ? gt`Review request`
      : kind === "input"
        ? gt`Answer in thread`
        : gt`Open thread`;
  const reason =
    kind === "approval"
      ? gt`The agent needs your approval to continue.`
      : kind === "input"
        ? gt`The agent has a question for you.`
        : gt`A task needs your attention outside this thread.`;
  return (
    <View className="gap-2 pb-4">
      <View className="min-h-11 flex-row items-center gap-2">
        <SymbolView
          name="exclamationmark.circle"
          size={16}
          tintColorClassName="accent-warning-foreground"
        />
        <Text
          textRole="label"
          className="font-t3-medium text-warning-foreground"
        >{gt`Needs you`}</Text>
        <Text numberOfLines={1} textRole="label" className="min-w-0 flex-1 text-foreground-muted">
          {thread.group?.name ?? thread.branch}
        </Text>
        {count > 1 && next ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Next request, ${{ position: index + 1 }} of ${{ count }}`}
            className="min-h-11 min-w-11 flex-row items-center justify-end gap-1 active:opacity-70"
            onPress={() => setSelected(scopedThreadKey(next.thread.environmentId, next.thread.id))}
          >
            <Text textRole="label" className="text-foreground-secondary">
              {index + 1} / {count}
            </Text>
            <SymbolView
              name="chevron.right"
              size={14}
              tintColorClassName="accent-foreground-secondary"
            />
          </Pressable>
        ) : null}
      </View>
      <Text
        accessibilityRole="header"
        accessibilityLiveRegion="polite"
        textRole={props.compact ? "title" : "display"}
        numberOfLines={3}
        className="font-t3-semibold tracking-tight"
      >
        {thread.title}
      </Text>
      <Text textRole="footnote" className="text-foreground-secondary">
        {reason}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ action }} for ${{ title: thread.title }}`}
        className="mt-2 min-h-12 flex-row items-center justify-center gap-2 self-start rounded-full bg-primary px-5 py-2 active:opacity-70"
        onPress={() => props.onOpen(thread)}
      >
        <Text textRole="footnote" className="shrink font-t3-medium text-primary-foreground">
          {action}
        </Text>
        <SymbolView name="arrow.right" size={16} tintColorClassName="accent-primary-foreground" />
      </Pressable>
    </View>
  );
}

const PAGE_SIZE = 3;

export function UpdateDigest(props: {
  readonly updates: ReadonlyArray<EnvironmentThreadShell>;
  readonly onOpen: OpenThread;
}) {
  const gt = useGT();
  const clearUpdates = useClearAwayUpdates();
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const [clearing, setClearing] = useState(false);
  const digests = useAtomValue(pendingDigestsAtom);
  const select = useAtomSet(selectedDigestAtom);
  const count = props.updates.length + digests.reduce((sum, entry) => sum + entry.count, 0);
  if (!count) return null;
  const disabled = clearing || (!props.updates.length && !digests.some((entry) => entry.canAck));
  const pages = Math.max(1, Math.ceil(props.updates.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const label = gt`${plural({ count }, { one: part`${{ count }} update`, other: part`${{ count }} updates` })}`;
  return (
    <View className="mb-2 overflow-hidden rounded-xl border border-border bg-card">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`While you were away, ${{ label }}`}
        accessibilityState={{ expanded }}
        className="min-h-24 justify-center overflow-hidden bg-user-bubble px-4 py-3 active:opacity-70"
        onPress={() => {
          setExpanded(!expanded);
          setPage(0);
        }}
      >
        <Image
          source={require("../../../assets/workspace/dispatch.png")}
          accessible={false}
          contentFit="contain"
          style={{ position: "absolute", width: "43%", aspectRatio: 432 / 395, right: -8, top: 3 }}
        />
        <View className="w-[60%] gap-1">
          <View className="flex-row items-center gap-1.5">
            <SymbolView name="moon" size={14} tintColorClassName="accent-user-bubble-foreground" />
            <Text
              textRole="label"
              className="shrink text-user-bubble-foreground"
            >{gt`While you were away`}</Text>
          </View>
          <View className="flex-row items-center gap-2">
            <Text
              textRole="title"
              className="shrink font-t3-semibold tracking-tight text-user-bubble-foreground"
            >
              {label}
            </Text>
            <SymbolView
              name={expanded ? "chevron.up" : "chevron.down"}
              size={15}
              tintColorClassName="accent-user-bubble-foreground"
            />
          </View>
        </View>
      </Pressable>
      {expanded ? (
        <View className="px-4">
          {digests.map((entry) => (
            <Pressable
              key={entry.key}
              accessibilityRole="button"
              className="min-h-14 flex-row items-center gap-2 border-t border-border py-2 active:opacity-70"
              onPress={() => select(entry.key)}
            >
              <Text textRole="footnote" className="flex-1 font-t3-medium">
                {gt`Ready for review`} · {entry.count}
              </Text>
              <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-muted" />
            </Pressable>
          ))}
          {props.updates.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map((thread) => (
            <Pressable
              key={scopedThreadKey(thread.environmentId, thread.id)}
              accessibilityRole="button"
              className="min-h-14 flex-row items-center gap-2 border-t border-border py-2 active:opacity-70"
              onPress={() => props.onOpen(thread)}
            >
              <SymbolView
                name={
                  thread.latestRun?.status === "failed"
                    ? "exclamationmark.circle"
                    : "checkmark.circle"
                }
                size={16}
                tintColorClassName={
                  thread.latestRun?.status === "failed"
                    ? "accent-danger-foreground"
                    : "accent-update-foreground"
                }
              />
              <View className="min-w-0 flex-1">
                <Text textRole="footnote" numberOfLines={2} className="font-t3-medium">
                  {thread.title}
                </Text>
                <Text textRole="caption" className="text-foreground-muted">
                  {thread.latestRun?.status === "failed" ? gt`Failed` : gt`Finished`}
                </Text>
              </View>
              <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-muted" />
            </Pressable>
          ))}
          {pages > 1 ? (
            <Pressable
              accessibilityRole="button"
              className="min-h-11 items-center justify-center active:opacity-70"
              onPress={() => setPage((current + 1) % pages)}
            >
              <Text textRole="label" className="font-t3-medium text-primary-text">
                {current === pages - 1 ? gt`First updates` : gt`More updates`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View className="flex-row justify-end border-t border-border px-4">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Clear all, ${{ label }}`}
          accessibilityHint={
            digests.some((entry) => entry.canAck)
              ? gt`Mark all reviewed`
              : gt`Marks every thread in this list as read.`
          }
          accessibilityState={{ disabled, busy: clearing }}
          disabled={disabled}
          className="min-h-11 flex-row items-center gap-1.5 active:opacity-70"
          onPress={() => {
            setClearing(true);
            void clearUpdates(props.updates).finally(() => setClearing(false));
          }}
        >
          <SymbolView name="checkmark" size={14} tintColorClassName="accent-primary-text" />
          <Text textRole="label" className="font-t3-medium text-primary-text">
            {gt`Clear all`}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

export function Dispatch(props: {
  readonly summary: WorkspaceSummary;
  readonly onOpen: OpenThread;
  readonly compact: boolean;
}) {
  return (
    <>
      {props.summary.decisions.length > 0 ? (
        <Decision
          decisions={props.summary.decisions}
          compact={props.compact}
          onOpen={props.onOpen}
        />
      ) : null}
      <UpdateDigest updates={props.summary.updates} onOpen={props.onOpen} />
    </>
  );
}
