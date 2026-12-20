import {
  memoryAttemptLabel,
  memoryAttemptState,
  memoryProblemLabel,
} from "@deva/client-runtime/state/memoryGraph";
import type { KiokuAttempt, MemoryGraphProblem } from "@deva/contracts";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  ATTEMPT_STATE_LABELS,
  formatSirkeScores,
  memoryEnumLabel,
  PROBLEM_STATUS_LABELS,
  SIRKE_AXIS_LABELS,
  SIRKE_STATUS_LABELS,
  type PendingAttemptItem,
  type ProblemWithAttempts,
  type SirkeLoopWithRecords,
} from "./memoryHelpers";

function sirkeStatusBadgeClasses(status: string): {
  readonly container: string;
  readonly text: string;
} {
  switch (status) {
    case "winner":
    case "go":
    case "passed":
    case "merged-in":
      return { container: "bg-primary/15", text: "text-primary-text" };
    case "no-go":
    case "failed":
    case "escalated":
      return { container: "bg-danger", text: "text-danger-foreground" };
    case "running":
    case "open":
      return { container: "bg-subtle-strong", text: "text-foreground" };
    case "pruned":
    case "parked":
    case "closed":
    default:
      return { container: "bg-subtle", text: "text-foreground-muted" };
  }
}

export function PendingAndSirkeTabContent(props: {
  readonly pendingAttempts: readonly PendingAttemptItem[];
  readonly problems: readonly ProblemWithAttempts[];
  readonly totalProblemCount: number;
  readonly sirkeLoops: readonly SirkeLoopWithRecords[];
  readonly canObserve: boolean;
  readonly canMerge: boolean;
  readonly onJudgeAttempt: (attempt: KiokuAttempt) => void;
  readonly onMergeProblem: (problem: MemoryGraphProblem) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  return (
    <View className="gap-5">
      <SettingsSection title={gt`Pending SIM attempts`}>
        {props.pendingAttempts.length === 0 ? (
          <View className="px-4 py-4">
            <Text textRole="footnote" className="text-foreground-muted">
              <T>No pending attempts awaiting human judgment.</T>
            </Text>
          </View>
        ) : (
          <View className="gap-2.5 p-3">
            {props.pendingAttempts.map(({ attempt, problem }) => (
              <View
                key={attempt.id}
                className="gap-2 rounded-2xl border border-primary/30 bg-card p-3.5"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text textRole="caption" className="font-mono text-foreground-muted">
                    {attempt.id} · {attempt.problem}
                  </Text>
                  <View className="rounded-full bg-primary/15 px-2.5 py-0.5">
                    <Text textRole="caption" className="font-t3-medium text-primary-text">
                      <T>Needs judge</T>
                    </Text>
                  </View>
                </View>
                {problem ? (
                  <Text textRole="footnote" className="font-t3-medium text-foreground">
                    {memoryProblemLabel(problem)}
                  </Text>
                ) : null}
                <Text textRole="footnote" className="text-foreground">
                  {memoryAttemptLabel(attempt)}
                </Text>
                <Text textRole="caption" className="text-foreground-muted">
                  <T>
                    Author: <Var>{attempt.author}</Var>
                  </T>
                </Text>
                <Button
                  label={gt`Judge attempt`}
                  icon="checkmark.circle"
                  tone="primary"
                  size="compact"
                  disabled={!props.canObserve}
                  onPress={() => props.onJudgeAttempt(attempt)}
                />
              </View>
            ))}
          </View>
        )}
      </SettingsSection>

      <SettingsSection title={gt`Canonical problems`}>
        {props.problems.length === 0 ? (
          <View className="px-4 py-4">
            <Text textRole="footnote" className="text-foreground-muted">
              <T>No canonical problems match these filters.</T>
            </Text>
          </View>
        ) : (
          <View className="gap-3 p-3">
            {props.problems.map(({ problem, attempts }) => (
              <View
                key={problem.id}
                className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5"
              >
                <View className="flex-row items-start justify-between gap-2">
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text textRole="caption" className="font-mono text-foreground-muted">
                      {problem.id} · {problem.slug}
                    </Text>
                    <Text textRole="headline" className="font-t3-medium text-foreground">
                      {memoryProblemLabel(problem)}
                    </Text>
                  </View>
                  <View className="rounded-full bg-subtle px-2.5 py-0.5">
                    <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                      {memoryEnumLabel(PROBLEM_STATUS_LABELS, problem.status, m)}
                    </Text>
                  </View>
                </View>

                {problem.notes?.trim() ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {problem.notes}
                  </Text>
                ) : null}

                {problem.aliases.length > 0 ? (
                  <View className="flex-row flex-wrap items-center gap-1.5">
                    <Text textRole="caption" className="text-foreground-muted">
                      <T>Aliases:</T>
                    </Text>
                    {problem.aliases.map((alias) => (
                      <View key={alias} className="rounded-xl bg-subtle px-2 py-0.5">
                        <Text textRole="caption" className="font-mono text-foreground-muted">
                          {alias}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}

                {attempts.length > 0 ? (
                  <View className="gap-1.5 border-t border-border-subtle pt-2">
                    <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                      <T>Attempt history</T>
                    </Text>
                    {attempts.map((attempt) => (
                      <View key={attempt.id} className="gap-0.5 rounded-xl bg-screen px-2.5 py-2">
                        <View className="flex-row items-center justify-between gap-2">
                          <Text textRole="caption" className="font-mono text-foreground-muted">
                            {attempt.id} · {attempt.author}
                          </Text>
                          <Text textRole="caption" className="font-t3-medium text-foreground">
                            {memoryEnumLabel(ATTEMPT_STATE_LABELS, memoryAttemptState(attempt), m)}
                          </Text>
                        </View>
                        <Text textRole="caption" className="text-foreground">
                          {memoryAttemptLabel(attempt)}
                        </Text>
                        {attempt.observation ? (
                          <Text textRole="caption" className="text-foreground-muted">
                            {attempt.observation.passed !== null &&
                            attempt.observation.total !== null
                              ? gt`Judge: ${{ judge: attempt.observation.judge }} · ${{ passed: attempt.observation.passed }}/${{ total: attempt.observation.total }}`
                              : gt`Judge: ${{ judge: attempt.observation.judge }}`}
                          </Text>
                        ) : null}
                        {attempt.observation?.evidence ? (
                          <Text textRole="caption" className="text-foreground-muted">
                            {attempt.observation.evidence}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}

                {props.totalProblemCount >= 2 ? (
                  <Button
                    label={gt`Merge duplicate`}
                    icon="point.topleft.down.curvedto.point.bottomright.up"
                    tone="secondary"
                    size="compact"
                    disabled={!props.canMerge}
                    onPress={() => props.onMergeProblem(problem)}
                  />
                ) : null}
              </View>
            ))}
          </View>
        )}
      </SettingsSection>

      <SettingsSection title={gt`Sirke loops & spokes`}>
        {props.sirkeLoops.length === 0 ? (
          <View className="px-4 py-4">
            <Text textRole="footnote" className="text-foreground-muted">
              <T>No Sirke loops recorded in this scope.</T>
            </Text>
          </View>
        ) : (
          <View className="gap-3 p-3">
            {props.sirkeLoops.map(({ loop, records }) => (
              <View
                key={loop.id}
                className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5"
              >
                <View className="flex-row items-start justify-between gap-2">
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text textRole="caption" className="font-mono text-foreground-muted">
                      {loop.id} · {loop.slug}
                    </Text>
                    <Text textRole="headline" className="font-t3-medium text-foreground">
                      {loop.title}
                    </Text>
                  </View>
                  <View className="rounded-full bg-subtle px-2.5 py-0.5">
                    <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                      {memoryEnumLabel(SIRKE_STATUS_LABELS, loop.status, m)}
                    </Text>
                  </View>
                </View>

                {loop.summary.trim().length > 0 ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {loop.summary}
                  </Text>
                ) : null}

                <Text textRole="caption" className="text-foreground-muted">
                  {loop.winnerRecordId
                    ? gt`Depth ${{ depth: loop.maxDepthSeen }}/${{ maxDepth: loop.maxDepth }} · ${{ spokes: loop.spokeCount }} spokes · Winner ${{ winner: loop.winnerRecordId }}`
                    : gt`Depth ${{ depth: loop.maxDepthSeen }}/${{ maxDepth: loop.maxDepth }} · ${{ spokes: loop.spokeCount }} spokes`}
                </Text>

                {records.length > 0 ? (
                  <View className="gap-2 border-t border-border-subtle pt-2">
                    {records.map((record) => {
                      const scoresText = formatSirkeScores(record.scores);
                      const axisTitle =
                        record.axis !== ""
                          ? record.axisLabel !== ""
                            ? `${record.axis} · ${memoryEnumLabel(SIRKE_AXIS_LABELS, record.axisLabel, m)}`
                            : record.axis
                          : gt`Spoke 0`;
                      const badgeClasses = sirkeStatusBadgeClasses(record.status);
                      return (
                        <View key={record.id} className="gap-1 rounded-xl bg-screen px-3 py-2.5">
                          <View className="flex-row flex-wrap items-center justify-between gap-2">
                            <View className="flex-row items-center gap-1.5">
                              <Text textRole="caption" className="font-mono text-foreground-muted">
                                {record.id}
                              </Text>
                              <View className="rounded-lg bg-subtle px-2 py-0.5">
                                <Text textRole="caption" className="font-t3-medium text-foreground">
                                  {axisTitle}
                                </Text>
                              </View>
                            </View>
                            <View
                              className={cn("rounded-full px-2.5 py-0.5", badgeClasses.container)}
                            >
                              <Text
                                textRole="caption"
                                className={cn("font-t3-medium", badgeClasses.text)}
                              >
                                {memoryEnumLabel(SIRKE_STATUS_LABELS, record.status, m)}
                              </Text>
                            </View>
                          </View>

                          <Text textRole="footnote" className="text-foreground">
                            {record.summary}
                          </Text>

                          {scoresText.length > 0 ? (
                            <Text textRole="caption" className="font-mono text-foreground-muted">
                              {scoresText}
                            </Text>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        )}
      </SettingsSection>
    </View>
  );
}
