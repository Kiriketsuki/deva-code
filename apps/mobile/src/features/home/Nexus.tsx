import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { NexusMap, nexusStatus } from "./NexusMap";
import {
  buildNexus,
  initialNexusPosition,
  nexusFrame,
  showNexusParent,
  type NexusPosition,
} from "./nexus.logic";
import type { WorkspaceSections } from "./workspaceOverview.logic";

export function Nexus(props: {
  readonly sections: WorkspaceSections;
  readonly onOpen: (thread: EnvironmentThreadShell) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const index = useMemo(() => buildNexus(props.sections), [props.sections]);
  const [position, setPosition] = useState<NexusPosition>(() => initialNexusPosition(index));
  const frame = nexusFrame(index, position);
  const { branch, selected, page, pages } = frame;
  if (!selected) return null;
  const thread = selected.thread;
  const status = nexusStatus(selected);
  const parent = selected.parentKey === null ? null : index.nodesByKey.get(selected.parentKey);
  const canGoUp = branch && (branch.parentKey !== null || index.rootKeys.length > 1);
  const canFocus = selected.childKeys.length > 0 && selected !== branch;
  const outside =
    thread.hierarchyParentThreadId != null ||
    thread.lineage?.parentThreadId != null ||
    thread.delegatedFrom != null ||
    thread.forkedFrom?.type === "run";
  const parentLabel =
    parent?.thread.title ??
    (index.brokenCycleKeys.includes(selected.threadKey)
      ? gt`Reporting loop`
      : outside
        ? gt`Outside this view`
        : gt`No parent`);
  const relation =
    selected.edgeKind === "fork"
      ? gt`Forked from`
      : selected.edgeKind === "subagent"
        ? gt`Subagent of`
        : selected.edgeKind === "delegated"
          ? gt`Delegated by`
          : gt`Reports to`;
  return (
    <View className="gap-2 pb-3">
      {canGoUp || pages > 1 ? (
        <View className="min-h-11 flex-row flex-wrap items-center justify-between">
          {canGoUp ? (
            <Pressable
              accessibilityRole="button"
              className="min-h-11 min-w-11 flex-row items-center gap-1 active:opacity-70"
              onPress={() => setPosition(showNexusParent(index, branch))}
            >
              <SymbolView name="chevron.left" size={15} tintColorClassName="accent-primary-text" />
              <Text textRole="label" className="font-t3-medium text-primary-text">
                {branch.parentKey === null ? gt`All roots` : gt`Parent branch`}
              </Text>
            </Pressable>
          ) : (
            <Text textRole="label" className="text-foreground-muted">
              {branch ? gt`Direct reports` : gt`Root threads`}
            </Text>
          )}
          {pages > 1 ? (
            <View className="flex-row items-center">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Previous page`}
                className="size-11 items-center justify-center active:opacity-70"
                onPress={() =>
                  setPosition({ ...position, selectedKey: null, page: (page + pages - 1) % pages })
                }
              >
                <SymbolView
                  name="chevron.left"
                  size={16}
                  tintColorClassName="accent-primary-text"
                />
              </Pressable>
              <Text
                textRole="label"
                accessibilityLiveRegion="polite"
                className="text-foreground-secondary"
              >
                {page + 1} / {pages}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Next page`}
                className="size-11 items-center justify-center active:opacity-70"
                onPress={() =>
                  setPosition({ ...position, selectedKey: null, page: (page + 1) % pages })
                }
              >
                <SymbolView
                  name="chevron.right"
                  size={16}
                  tintColorClassName="accent-primary-text"
                />
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}
      <NexusMap
        frame={frame}
        onSelect={(selectedKey) => setPosition({ ...position, selectedKey, page })}
      />
      <View className="gap-3 rounded-2xl border border-border bg-card p-3">
        <View className="gap-1">
          <Text
            accessibilityRole="header"
            accessibilityLiveRegion="polite"
            textRole="headline"
            className="font-t3-semibold tracking-tight"
            numberOfLines={3}
          >
            {thread.title}
          </Text>
          <View className="flex-row items-center gap-1.5">
            <SymbolView name={status.icon} size={14} tintColorClassName="accent-primary-text" />
            <Text textRole="label" className="text-foreground-secondary">
              {m(status.label)}
            </Text>
          </View>
        </View>
        <View className="flex-row items-center gap-3 border-y border-border py-1.5">
          <View className="min-w-0 flex-1">
            <Text textRole="caption" className="text-foreground-muted">{gt`Group`}</Text>
            <Text textRole="footnote" className="font-t3-medium" numberOfLines={2}>
              {thread.group?.name ?? gt`Ungrouped`}
            </Text>
          </View>
          <Pressable
            className="min-h-11 min-w-0 flex-1 justify-center active:opacity-70"
            accessibilityRole={parent ? "button" : "text"}
            accessibilityLabel={`${relation} ${parentLabel}`}
            disabled={!parent}
            onPress={() => {
              if (parent)
                setPosition({ ...showNexusParent(index, selected), selectedKey: parent.threadKey });
            }}
          >
            <Text textRole="caption" className="text-foreground-muted">
              {relation}
            </Text>
            <Text
              textRole="footnote"
              numberOfLines={2}
              className={parent ? "font-t3-medium text-primary-text" : "font-t3-medium"}
            >
              {parentLabel}
            </Text>
          </Pressable>
        </View>
        <View className="flex-row flex-wrap items-center gap-2">
          {canFocus ? (
            <Pressable
              accessibilityRole="button"
              className="min-h-12 min-w-11 flex-row items-center justify-center gap-1.5 rounded-xl bg-secondary px-3 py-2 active:opacity-70"
              onPress={() =>
                setPosition({ branchKey: selected.threadKey, selectedKey: null, page: 0 })
              }
            >
              <SymbolView
                name="arrow.triangle.branch"
                size={16}
                tintColorClassName="accent-secondary-foreground"
              />
              <Text
                textRole="label"
                className="shrink font-t3-medium text-secondary-foreground"
              >{gt`View branch`}</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open thread ${{ title: thread.title }}`}
            className="min-h-12 min-w-32 flex-1 flex-row items-center justify-center gap-1.5 rounded-xl bg-primary px-3 py-2 active:opacity-70"
            onPress={() => props.onOpen(thread)}
          >
            <Text
              textRole="footnote"
              className="shrink font-t3-medium text-primary-foreground"
            >{gt`Open thread`}</Text>
            <SymbolView
              name="arrow.right"
              size={16}
              tintColorClassName="accent-primary-foreground"
            />
          </Pressable>
        </View>
      </View>
    </View>
  );
}
