import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useMemo, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { MobileLook } from "../../lib/mobileLook";
import { pendingDigestsAtom } from "../../state/awayNotifications";
import type { HomeView } from "../../persistence/mobile-preferences";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { Dispatch, UpdateDigest, UpdatesLine } from "./Dispatch";
import { NeedsYouLine } from "./NeedsYouLine";
import { Nexus } from "./Nexus";
import { Proof } from "./Proof";
import {
  summarizeWorkspace,
  type WorkspaceSections,
  type WorkspaceSummary,
} from "./workspaceOverview.logic";

interface WorkspaceOverviewProps {
  readonly sections: WorkspaceSections;
  readonly onOpen: (thread: EnvironmentThreadShell) => void;
  readonly onCreate: () => void;
}

/** The tablet sidebar. It keeps its updates card, and the map opens with the Atlas look. */
export function SidebarWorkspaceOverview(props: WorkspaceOverviewProps) {
  const { mobileLook } = useAppearancePreferences();
  return <SidebarWorkspace key={mobileLook} {...props} look={mobileLook} />;
}

function SidebarWorkspace(props: WorkspaceOverviewProps & { readonly look: MobileLook }) {
  const [map, setMap] = useState(props.look === "atlas");
  const summary = useMemo(() => summarizeWorkspace(props.sections), [props.sections]);
  const digests = useAtomValue(pendingDigestsAtom);
  const digest = digests.length > 0 ? <UpdateDigest updates={[]} onOpen={props.onOpen} /> : null;
  if (summary.count === 0) return digest ? <View className="android:px-5">{digest}</View> : null;
  return (
    <View className="px-3">
      {map || props.look === "proof" ? digest : null}
      {map ? null : <Requests look={props.look} summary={summary} onOpen={props.onOpen} compact />}
      <WorkspaceSwitch
        view={map ? "nexus" : "threads"}
        showsGroups={false}
        decisionCount={summary.decisions.length}
        onSelect={(view) => setMap(view === "nexus")}
        onCreate={props.onCreate}
        compact
      />
      {map ? <Nexus sections={props.sections} onOpen={props.onOpen} /> : null}
      <WorkingCount count={summary.working} />
    </View>
  );
}

/** The top of Home on the phone. The switch comes first, so it stays in place in every view. */
export function WorkspaceOverview(
  props: WorkspaceOverviewProps & {
    readonly view: HomeView;
    readonly showsGroups: boolean;
    /** The rows that the tiles count as "needs you". Only `Groups` reads them. */
    readonly needsYou: ReadonlyArray<EnvironmentThreadShell>;
    readonly onSelectView: (view: HomeView) => void;
  },
) {
  const { mobileLook } = useAppearancePreferences();
  const { view, onOpen } = props;
  const summary = useMemo(() => summarizeWorkspace(props.sections), [props.sections]);
  if (summary.count === 0) return null;
  return (
    <View className="px-5">
      <WorkspaceSwitch
        view={view}
        showsGroups={props.showsGroups}
        decisionCount={summary.decisions.length}
        onSelect={props.onSelectView}
        onCreate={props.onCreate}
        compact={false}
      />
      {view === "groups" ? <NeedsYouLine threads={props.needsYou} onOpen={onOpen} /> : null}
      {view === "threads" ? (
        <Requests look={mobileLook} summary={summary} onOpen={onOpen} compact={false} />
      ) : null}
      {view === "nexus" ? (
        <Nexus key={mobileLook} sections={props.sections} onOpen={onOpen} />
      ) : null}
      {view === "groups" ? null : <WorkingCount count={summary.working} />}
    </View>
  );
}

function Requests(props: {
  readonly look: MobileLook;
  readonly summary: WorkspaceSummary;
  readonly onOpen: WorkspaceOverviewProps["onOpen"];
  readonly compact: boolean;
}) {
  const { look, ...card } = props;
  return look === "proof" ? <Proof {...card} /> : <Dispatch {...card} />;
}

function WorkingCount({ count }: { readonly count: number }) {
  const gt = useGT();
  return count > 0 ? (
    <Text textRole="caption" className="pb-2 text-foreground-muted">
      {gt`${{ count }} working`}
    </Text>
  ) : null;
}

function ViewTab(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly hint?: string | undefined;
  readonly compact: boolean;
  readonly onPress: () => void;
  readonly children?: ReactNode;
}) {
  const { label, selected } = props;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      accessibilityHint={props.hint}
      className={cn(
        "min-h-11 min-w-11 flex-row items-center gap-1 pr-2",
        // An opacity takes the muted text of the phone below a readable contrast.
        props.compact ? "active:opacity-70" : "rounded-lg active:bg-card",
      )}
      onPress={props.onPress}
    >
      <Text
        textRole={selected ? "headline" : "footnote"}
        className={
          selected ? "font-t3-semibold tracking-tight" : "font-t3-medium text-foreground-muted"
        }
      >
        {label}
      </Text>
      {props.children}
    </Pressable>
  );
}

function WorkspaceSwitch(props: {
  readonly view: HomeView;
  readonly showsGroups: boolean;
  readonly decisionCount: number;
  readonly onSelect: (view: HomeView) => void;
  readonly onCreate: () => void;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const { decisionCount, onSelect } = props;
  const map = props.view === "nexus";
  return (
    <View className="min-h-14 flex-row flex-wrap items-center justify-between gap-2">
      <View accessibilityRole="tablist" className="flex-row items-center gap-1">
        {props.showsGroups ? (
          <ViewTab
            label={gt({ context: "view of Home with one tile for each thread group" })`Groups`}
            selected={props.view === "groups"}
            compact={props.compact}
            onPress={() => onSelect("groups")}
          />
        ) : null}
        <ViewTab
          label={gt`Threads`}
          selected={props.view === "threads"}
          compact={props.compact}
          hint={map && decisionCount > 0 ? gt`Needs you · ${{ count: decisionCount }}` : undefined}
          onPress={() => onSelect("threads")}
        >
          {decisionCount > 0 && map ? (
            <View className="flex-row items-center gap-0.5">
              <SymbolView
                name="exclamationmark.circle"
                size={14}
                tintColorClassName="accent-warning-foreground"
              />
              <Text textRole="caption" className="font-t3-medium text-warning-foreground">
                {decisionCount}
              </Text>
            </View>
          ) : null}
        </ViewTab>
        <Pressable
          accessibilityRole="tab"
          accessibilityLabel={gt`Nexus`}
          accessibilityHint={gt`Explore the reporting map`}
          accessibilityState={{ selected: map }}
          className="min-h-11 min-w-11 justify-center active:opacity-70"
          onPress={() => onSelect("nexus")}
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
  );
}

/** The quiet line under the phone's threads: it stands in for the updates card in every look. */
export function HomeUpdatesLine(
  props: Pick<WorkspaceOverviewProps, "sections" | "onOpen"> & { readonly onExpanded: () => void },
) {
  const { updates } = useMemo(() => summarizeWorkspace(props.sections), [props.sections]);
  return <UpdatesLine updates={updates} onOpen={props.onOpen} onExpanded={props.onExpanded} />;
}
