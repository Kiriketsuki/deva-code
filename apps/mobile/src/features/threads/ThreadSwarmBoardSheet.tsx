import {
  filterSwarmMessages,
  sortSwarmMembers,
  summarizeSwarmBoard,
} from "@deva/client-runtime/state/swarm-board";
import type { EnvironmentId, ThreadId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SheetPane } from "../../components/ui/SheetPane";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { usePreparedConnection } from "../../state/session";
import {
  swarmBoardAtoms,
  swarmBoardStreamAtom,
  useSwarmBoardEnabled,
} from "../../state/swarmBoard";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProofEvidence } from "./swarm/ProofEvidence";
import type { BoardSource, EvidenceSelection } from "./swarm/proof.logic";
import { SwarmFeed } from "./swarm/SwarmFeed";
import { SwarmMemberPills } from "./swarm/SwarmMemberPills";
import { SwarmOverview } from "./swarm/SwarmOverview";
import {
  resolveShownSnapshot,
  streamSnapshot,
  type RefreshedSwarmSnapshot,
} from "./swarm/swarmBoard.logic";

type SwarmBoardTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

type ThreadSwarmBoardSheetProps = StaticScreenProps<SwarmBoardTarget> & {
  readonly presentation?: "sheet" | "inspector";
};

type SwarmBoardTab = "overview" | "board";

export function ThreadSwarmBoardSheet(props: ThreadSwarmBoardSheetProps) {
  const target = props.route.params;
  const isInspector = props.presentation === "inspector";
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();

  const enabled = useSwarmBoardEnabled(target.environmentId);
  const live = streamSnapshot(useAtomValue(swarmBoardStreamAtom(target, enabled)));
  const connection = usePreparedConnection(target.environmentId);
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  const refreshBoard = useAtomCommand(swarmBoardAtoms.refreshCommand, {
    label: "Refresh swarm board",
  });
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState<RefreshedSwarmSnapshot | null>(null);
  const [tab, setTab] = useState<SwarmBoardTab>("overview");
  const [selection, setSelection] = useState<EvidenceSelection | null>(null);
  const [filter, setFilter] = useState<{ swarmId: string; source: BoardSource } | null>(null);

  const snapshot = resolveShownSnapshot(live, refreshed);
  const members = snapshot === null ? [] : sortSwarmMembers(snapshot.members);
  const source = filter && snapshot && filter.swarmId === snapshot.swarmId ? filter.source : null;
  const focusedPost =
    source && "seq" in source && snapshot
      ? snapshot.messages.find((post) => post.seq === source.seq)
      : undefined;
  const memberFilter = source && "agent" in source ? source.agent : null;
  // A filter on a member that left the board shows every post again.
  const activeFilter = members.some((member) => member.name === memberFilter) ? memberFilter : null;
  const summary = summarizeSwarmBoard(snapshot);
  const bottomInset = Math.max(insets.bottom, 16) + 8;

  const refresh = async () => {
    if (!enabled || refreshing) return;
    const baseEtag = live?.etag ?? null;
    setRefreshing(true);
    const outcome = await refreshBoard({
      environmentId: target.environmentId,
      input: { threadId: target.threadId },
    });
    setRefreshing(false);
    if (outcome._tag === "Success") setRefreshed({ baseEtag, snapshot: outcome.value.snapshot });
  };

  const showSource = (source: BoardSource | null) => {
    setFilter(source && snapshot ? { swarmId: snapshot.swarmId, source } : null);
    if (source !== null) setTab("board");
  };

  const title = snapshot?.title || gt`Swarm Board`;
  const working = summary.workingCount;
  const waiting = summary.waitingCount;
  const subtitle =
    snapshot === null ? undefined : gt`${{ working }} working, ${{ waiting }} waiting`;
  const actions: ReadonlyArray<AppBarAction> = [
    {
      accessibilityLabel: gt`Refresh swarm board`,
      icon: "arrow.clockwise",
      onPress: () => void refresh(),
      disabled: !enabled || refreshing,
      loading: refreshing,
    },
  ];

  const controls = (
    <View className="gap-3">
      <SwarmMemberPills
        members={members}
        selected={activeFilter}
        onSelect={(name) => showSource(name === null ? null : { agent: name })}
      />
      <View className="px-5">
        <SegmentedControl
          size="compact"
          role="tab"
          options={[
            { value: "overview", label: gt({ context: "swarm board tab" })`Overview` },
            { value: "board", label: gt({ context: "swarm board tab" })`Board` },
          ]}
          selected={tab}
          onSelect={(value) => {
            if (value === "overview" && focusedPost) setFilter(null);
            setTab(value);
          }}
        />
      </View>
    </View>
  );

  const content =
    snapshot === null ? (
      <NativeScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 24,
          paddingBottom: bottomInset,
        }}
      >
        <View className="gap-2">
          <Text className="text-center text-sm font-t3-medium text-foreground">
            <T>No swarm on this thread</T>
          </Text>
          <Text className="text-center text-sm text-foreground-muted">
            {enabled ? (
              <T>
                Start one with <Var>/swarm</Var> in an Antigravity thread. Its board appears here
                live.
              </T>
            ) : (
              <T>This environment does not serve swarm boards.</T>
            )}
          </Text>
        </View>
      </NativeScrollView>
    ) : tab === "board" ? (
      <SwarmFeed
        messages={
          focusedPost
            ? [focusedPost]
            : filterSwarmMessages(snapshot.messages, { agent: activeFilter })
        }
        sourceSeq={focusedPost?.seq ?? null}
        memberFilter={activeFilter}
        onClearFilter={() => setFilter(null)}
        header={controls}
        bottomInset={bottomInset}
      />
    ) : (
      <NativeScrollView
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingTop: 8, paddingBottom: bottomInset }}
      >
        <View className="gap-3">
          {controls}
          <View className="gap-3 px-5">
            <ProofEvidence
              key={snapshot.swarmId}
              environmentId={target.environmentId}
              snapshot={snapshot}
              selection={selection}
              onSelect={setSelection}
              onShowSource={showSource}
              httpBaseUrl={httpBaseUrl}
            />
            <SwarmOverview snapshot={snapshot} members={members} />
          </View>
        </View>
      </NativeScrollView>
    );

  if (isInspector) {
    return (
      <SheetPane surface="screen">
        <AppBar title={title} subtitle={subtitle} actions={actions} />
        <ScreenContent insetHorizontal>{content}</ScreenContent>
      </SheetPane>
    );
  }

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={title}
        subtitle={subtitle}
        actions={actions}
        onClose={() => navigation.goBack()}
      />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
