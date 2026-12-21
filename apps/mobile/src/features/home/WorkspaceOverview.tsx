import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { useGT } from "gt-react-native";
import { useMemo } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Dispatch } from "./Dispatch";
import { summarizeWorkspace, type WorkspaceSections } from "./workspaceOverview.logic";

export function WorkspaceOverview(props: {
  readonly sections: WorkspaceSections;
  readonly compact: boolean;
  readonly onOpen: (thread: EnvironmentThreadShell) => void;
  readonly onCreate: () => void;
}) {
  const gt = useGT();
  const summary = useMemo(() => summarizeWorkspace(props.sections), [props.sections]);
  if (summary.count === 0) return null;
  return (
    <View className={props.compact ? "px-3" : "px-5"}>
      <Dispatch summary={summary} onOpen={props.onOpen} compact={props.compact} />
      <View className="min-h-14 flex-row flex-wrap items-center justify-between gap-2">
        <View className="flex-row flex-wrap items-center gap-2">
          <Text
            accessibilityRole="header"
            textRole="title"
            className="font-t3-semibold tracking-tight"
          >
            {gt`Threads`}
          </Text>
          {summary.working > 0 ? (
            <Text textRole="caption" className="text-foreground-muted">
              {gt`${{ count: summary.working }} working`}
            </Text>
          ) : null}
        </View>
        <Pressable
          className="min-h-11 min-w-11 flex-row items-center justify-center gap-1 active:opacity-70"
          accessibilityRole="button"
          accessibilityLabel={gt`New thread`}
          onPress={props.onCreate}
        >
          <View className="flex-row items-center gap-1.5 rounded-lg bg-prominent-action px-3 py-2">
            <SymbolView
              name="plus"
              size={15}
              tintColorClassName="accent-prominent-action-foreground"
            />
            <Text textRole="label" className="font-t3-medium text-prominent-action-foreground">
              {gt`New thread`}
            </Text>
          </View>
        </Pressable>
      </View>
    </View>
  );
}
