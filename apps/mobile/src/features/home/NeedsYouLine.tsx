import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { scopedThreadKey } from "../../lib/scopedEntities";

/** One line above the tiles. One waiting thread opens at once. More open as a list below. */
export function NeedsYouLine(props: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onOpen: (thread: EnvironmentThreadShell) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { threads, onOpen } = props;
  const [first] = threads;
  if (!first) return null;
  const only = threads.length === 1;
  const label = only
    ? gt`${{ title: first.title }} needs you`
    : gt`${{ count: threads.length }} threads need you`;
  return (
    <View className="mb-2.5 overflow-hidden rounded-xl border border-border bg-card">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={
          only
            ? gt`Opens the thread`
            : expanded
              ? gt`Hides the threads that need you.`
              : gt`Shows the threads that need you.`
        }
        accessibilityState={only ? undefined : { expanded }}
        className="min-h-12 flex-row items-center gap-2 px-3 py-2 active:bg-screen"
        onPress={() => (only ? onOpen(first) : setExpanded(!expanded))}
      >
        <SymbolView
          name="exclamationmark.circle.fill"
          size={16}
          tintColorClassName="accent-warning-foreground"
        />
        <Text textRole="footnote" numberOfLines={2} className="min-w-0 flex-1 font-t3-medium">
          {label}
        </Text>
        <SymbolView
          name={only ? "chevron.right" : expanded ? "chevron.up" : "chevron.down"}
          size={14}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {!only && expanded
        ? threads.map((thread) => (
            <Pressable
              key={scopedThreadKey(thread.environmentId, thread.id)}
              accessibilityRole="button"
              accessibilityLabel={[thread.title, thread.group?.name].filter(Boolean).join(", ")}
              accessibilityHint={gt`Opens the thread`}
              className="min-h-12 flex-row items-center gap-2 border-t border-border px-3 py-2 active:bg-screen"
              onPress={() => onOpen(thread)}
            >
              <View className="min-w-0 flex-1">
                <Text textRole="footnote" numberOfLines={2} className="font-t3-medium">
                  {thread.title}
                </Text>
                {thread.group ? (
                  <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
                    {thread.group.name}
                  </Text>
                ) : null}
              </View>
              <SymbolView
                name="chevron.right"
                size={14}
                tintColorClassName="accent-foreground-muted"
              />
            </Pressable>
          ))
        : null}
    </View>
  );
}
