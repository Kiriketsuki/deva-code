import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useMemo, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import type { MobileLook } from "../../lib/mobileLook";
import { pendingDigestsAtom } from "../../state/awayNotifications";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { Dispatch, UpdateDigest, UpdatesLine } from "./Dispatch";
import { Nexus } from "./Nexus";
import { Proof } from "./Proof";
import { summarizeWorkspace, type WorkspaceSections } from "./workspaceOverview.logic";

interface WorkspaceOverviewProps {
  readonly sections: WorkspaceSections;
  /** The tablet sidebar, which keeps its updates card. The phone has `UpdatesLine` instead. */
  readonly compact: boolean;
  readonly onOpen: (thread: EnvironmentThreadShell) => void;
  readonly onCreate: () => void;
}

export function WorkspaceOverview(props: WorkspaceOverviewProps) {
  const { mobileLook } = useAppearancePreferences();
  return <WorkspaceViews key={mobileLook} {...props} look={mobileLook} />;
}

function WorkspaceViews(props: WorkspaceOverviewProps & { readonly look: MobileLook }) {
  const gt = useGT();
  const [map, setMap] = useState(props.look === "atlas");
  const summary = useMemo(() => summarizeWorkspace(props.sections), [props.sections]);
  const digests = useAtomValue(pendingDigestsAtom);
  const showsDigests = props.compact && digests.length > 0;
  if (summary.count === 0)
    return showsDigests ? (
      <View className="android:px-5">
        <UpdateDigest updates={[]} onOpen={props.onOpen} />
      </View>
    ) : null;
  return (
    <View className={props.compact ? "px-3" : "px-5"}>
      {(map || props.look === "proof") && showsDigests ? (
        <UpdateDigest updates={[]} onOpen={props.onOpen} />
      ) : null}
      {!map ? (
        props.look === "proof" ? (
          <Proof summary={summary} onOpen={props.onOpen} compact={props.compact} />
        ) : (
          <Dispatch summary={summary} onOpen={props.onOpen} compact={props.compact} />
        )
      ) : null}
      <View className="min-h-14 flex-row flex-wrap items-center justify-between gap-2">
        <View accessibilityRole="tablist" className="flex-row items-center gap-1">
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: !map }}
            accessibilityLabel={gt`Threads`}
            accessibilityHint={
              map && summary.decisions.length > 0
                ? gt`Needs you · ${{ count: summary.decisions.length }}`
                : undefined
            }
            className="min-h-11 min-w-11 flex-row items-center gap-1 pr-2 active:opacity-70"
            onPress={() => setMap(false)}
          >
            <Text
              textRole={!map ? "headline" : "footnote"}
              className={
                !map ? "font-t3-semibold tracking-tight" : "font-t3-medium text-foreground-muted"
              }
            >
              {gt`Threads`}
            </Text>
            {summary.decisions.length > 0 && map ? (
              <View className="flex-row items-center gap-0.5">
                <SymbolView
                  name="exclamationmark.circle"
                  size={14}
                  tintColorClassName="accent-warning-foreground"
                />
                <Text textRole="caption" className="font-t3-medium text-warning-foreground">
                  {summary.decisions.length}
                </Text>
              </View>
            ) : null}
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityLabel={gt`Nexus`}
            accessibilityHint={gt`Explore the reporting map`}
            accessibilityState={{ selected: map }}
            className="min-h-11 min-w-11 justify-center active:opacity-70"
            onPress={() => setMap(true)}
          >
            <View
              className={
                map
                  ? "flex-row items-center gap-1.5 rounded-xl bg-thread-selected px-2.5 py-2"
                  : "flex-row items-center gap-1.5 py-2"
              }
            >
              <SymbolView
                name="arrow.triangle.branch"
                size={15}
                tintColorClassName={
                  map ? "accent-thread-selected-foreground" : "accent-foreground-muted"
                }
              />
              <Text
                textRole="footnote"
                className={
                  map
                    ? "font-t3-semibold text-thread-selected-foreground"
                    : "font-t3-medium text-foreground-muted"
                }
              >{gt`Nexus`}</Text>
            </View>
          </Pressable>
        </View>
        {/* The Android bottom bar, rail and floating tabs hold the New thread button. */}
        {Platform.OS === "android" ? null : (
          <Pressable
            className="min-h-11 min-w-11 flex-row items-center justify-center gap-1 active:opacity-70"
            accessibilityRole="button"
            accessibilityLabel={gt`New thread`}
            onPress={props.onCreate}
          >
            <View className="min-h-9 flex-row items-center justify-center gap-1.5 rounded-lg bg-prominent-action px-2.5 py-1.5">
              <SymbolView
                name="plus"
                size={15}
                tintColorClassName="accent-prominent-action-foreground"
              />
              {!props.compact ? (
                <Text textRole="label" className="font-t3-medium text-prominent-action-foreground">
                  {gt`New thread`}
                </Text>
              ) : null}
            </View>
          </Pressable>
        )}
      </View>
      {map ? <Nexus sections={props.sections} onOpen={props.onOpen} /> : null}
      {summary.working > 0 ? (
        <Text textRole="caption" className="pb-2 text-foreground-muted">
          {gt`${{ count: summary.working }} working`}
        </Text>
      ) : null}
    </View>
  );
}

/** The quiet line under the phone's threads: it stands in for the updates card in every look. */
export function HomeUpdatesLine(
  props: Pick<WorkspaceOverviewProps, "sections" | "onOpen"> & { readonly onExpanded: () => void },
) {
  const { updates } = useMemo(() => summarizeWorkspace(props.sections), [props.sections]);
  return <UpdatesLine updates={updates} onOpen={props.onOpen} onExpanded={props.onExpanded} />;
}
