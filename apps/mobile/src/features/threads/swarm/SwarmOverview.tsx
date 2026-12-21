import type { SwarmBoardMember, SwarmBoardPlanThread, SwarmBoardSnapshot } from "@deva/contracts";
import { part, plural, T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { LIST_SECTION_RADIUS } from "../../../components/ui/ListSection";
import { cn } from "../../../lib/cn";
import { SwarmStateDot, useSwarmStateLabel } from "./SwarmMemberPills";

const CARD_CLASS = "gap-2 border-continuous border border-border bg-grouped-card p-3";
const CARD_STYLE = { borderRadius: LIST_SECTION_RADIUS };

function SectionTitle(props: { readonly children: string }) {
  return (
    <Text
      textRole="label"
      className="px-1 pt-2 font-t3-medium uppercase tracking-wide text-foreground-muted"
    >
      {props.children}
    </Text>
  );
}

export function SwarmOverview(props: {
  readonly snapshot: SwarmBoardSnapshot;
  readonly members: ReadonlyArray<SwarmBoardMember>;
}) {
  const gt = useGT();
  const [showKilled, setShowKilled] = useState(false);
  const { snapshot } = props;
  const membersByName = new Map(props.members.map((member) => [member.name, member]));
  const killedCount = props.members.filter((member) => member.state === "killed").length;
  const rosterMembers = showKilled
    ? props.members
    : props.members.filter((member) => member.state !== "killed");

  return (
    <View className="gap-3">
      {snapshot.goal !== null ? (
        <View className={CARD_CLASS} style={CARD_STYLE}>
          <Text textRole="body" className="font-t3-medium text-foreground">
            {snapshot.goal.title}
          </Text>
          {snapshot.goal.line ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {snapshot.goal.line}
            </Text>
          ) : null}
        </View>
      ) : null}

      {snapshot.planThreads.length > 0 ? (
        <>
          <SectionTitle>{gt`Outcome threads`}</SectionTitle>
          {snapshot.planThreads.map((thread) => (
            <PlanThreadCard key={thread.id} thread={thread} membersByName={membersByName} />
          ))}
        </>
      ) : null}

      <SectionTitle>{gt`Workers`}</SectionTitle>
      {killedCount > 0 ? (
        <View className="overflow-hidden border-continuous bg-grouped-card" style={CARD_STYLE}>
          <ListToggleRow
            label={gt`Show killed workers`}
            value={showKilled}
            onValueChange={setShowKilled}
          />
        </View>
      ) : null}
      {rosterMembers.map((member) => (
        <MemberCard key={member.name} member={member} />
      ))}
    </View>
  );
}

function PlanThreadCard(props: {
  readonly thread: SwarmBoardPlanThread;
  readonly membersByName: ReadonlyMap<string, SwarmBoardMember>;
}) {
  const { thread } = props;
  return (
    <View className={CARD_CLASS} style={CARD_STYLE}>
      <Text textRole="footnote" className="font-t3-medium text-foreground">
        {thread.title}
      </Text>
      {thread.goal ? (
        <Text textRole="label" className="text-foreground-muted">
          {thread.goal}
        </Text>
      ) : null}
      {thread.tasks.map((name) => {
        const member = props.membersByName.get(name);
        return (
          <View key={name} className="flex-row items-start gap-2">
            <View className="flex-row items-center gap-1.5 rounded-full border border-border-subtle px-2 py-0.5">
              {member !== undefined ? <SwarmStateDot state={member.state} /> : null}
              <Text textRole="caption" className="font-t3-medium text-foreground">
                {name}
              </Text>
            </View>
            {member?.taskSummary ? (
              <Text textRole="label" numberOfLines={2} className="flex-1 text-foreground-muted">
                {member.taskSummary}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function MemberCard(props: { readonly member: SwarmBoardMember }) {
  const { member } = props;
  const gt = useGT();
  const stateLabel = useSwarmStateLabel();
  const count = member.stepCount;
  const unread = member.unreadCount;
  // A list of facts, not a sentence, so each fact is its own message.
  const details = [
    stateLabel(member.state),
    ...(member.model ? [member.model] : []),
    ...(member.wakeMode ? [gt`wakes on ${{ wakeMode: member.wakeMode }}`] : []),
    gt`${plural({ count }, { one: part`${{ count }} step`, other: part`${{ count }} steps` })}`,
    ...(unread > 0 ? [gt`${{ unread }} unread`] : []),
  ];
  return (
    <View className={cn(CARD_CLASS, member.state === "killed" && "opacity-60")} style={CARD_STYLE}>
      <View className="flex-row items-center gap-2">
        <SwarmStateDot state={member.state} />
        <Text
          textRole="footnote"
          numberOfLines={1}
          className="shrink font-t3-medium text-foreground"
        >
          {member.name}
        </Text>
        {member.role ? (
          <Text textRole="label" numberOfLines={1} className="shrink text-foreground-muted">
            {member.role}
          </Text>
        ) : null}
      </View>
      <Text textRole="label" numberOfLines={2} className="text-foreground-muted">
        {details.join(" · ")}
      </Text>
      {member.state === "working" && member.activity ? (
        <Text textRole="label" numberOfLines={2} className="text-foreground">
          {member.activity}
        </Text>
      ) : null}
      {member.lastStepFailed ? (
        <Text textRole="label" numberOfLines={3} className="text-danger-foreground">
          {member.failureText === "" ? (
            member.failureKind === "quota" ? (
              <T>Last step hit a quota limit</T>
            ) : (
              <T>Last step failed</T>
            )
          ) : member.failureKind === "quota" ? (
            <T>
              Last step hit a quota limit: <Var>{member.failureText}</Var>
            </T>
          ) : (
            <T>
              Last step failed: <Var>{member.failureText}</Var>
            </T>
          )}
        </Text>
      ) : null}
    </View>
  );
}
