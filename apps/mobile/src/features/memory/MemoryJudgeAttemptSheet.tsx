import { useAtomValue } from "@effect/atom-react";
import { memoryAttemptLabel, memoryProblemLabel } from "@deva/client-runtime/state/memoryGraph";
import {
  KiokuAttemptId,
  KiokuProblemId,
  type EnvironmentId,
  type KiokuAttempt,
  type MemoryGraphProblem,
} from "@deva/contracts";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { memoryGraph } from "../../state/memoryGraph";
import { useAtomCommand } from "../../state/use-atom-command";
import { extractMemoryCommandError, validateJudgeSubmission } from "./memoryHelpers";

export interface MemoryJudgeAttemptSheetProps {
  readonly environmentId: EnvironmentId;
  readonly attempt: KiokuAttempt;
  readonly problem: MemoryGraphProblem | undefined;
  readonly onClose: () => void;
}

export function MemoryJudgeAttemptSheet(props: MemoryJudgeAttemptSheetProps) {
  const gt = useGT();
  const m = useMessages();
  const canObserve = useAtomValue(memoryGraph.observeAttempt.permissionAtom(props.environmentId));
  const observeAttempt = useAtomCommand(memoryGraph.observeAttempt, { reportFailure: false });

  const [judge, setJudge] = useState("human");
  const [evidence, setEvidence] = useState("");
  const [passedRaw, setPassedRaw] = useState("");
  const [totalRaw, setTotalRaw] = useState("");
  const [fixedRaw, setFixedRaw] = useState("");
  const [missedRaw, setMissedRaw] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (!canObserve || submitting) return;
    const validation = validateJudgeSubmission({
      attemptAuthor: props.attempt.author,
      judge,
      evidence,
      passedRaw,
      totalRaw,
      fixedRaw,
      missedRaw,
    });
    if (!validation.ok) {
      switch (validation.issue) {
        case "empty_judge":
          setError(gt`An independent judge name is required.`);
          return;
        case "self_judge":
          setError(
            gt`The judge cannot be the same as the attempt author (${{ author: props.attempt.author }}).`,
          );
          return;
        case "empty_evidence":
          setError(gt`Observation evidence is required.`);
          return;
        case "invalid_passed":
          setError(gt`Passed checks are required and must be a non-negative whole number.`);
          return;
        case "invalid_total":
          setError(gt`Total checks are required and must be a non-negative whole number.`);
          return;
        case "passed_exceeds_total":
          setError(gt`Passed checks cannot exceed total checks.`);
          return;
      }
    }
    setError(null);
    setSubmitting(true);
    const result = await observeAttempt({
      environmentId: props.environmentId,
      input: {
        attempt: KiokuAttemptId.make(props.attempt.id),
        judge: validation.judge,
        evidence: validation.evidence,
        passed: validation.passed,
        total: validation.total,
        ...(validation.fixed.length === 0 ? {} : { fixed: [...validation.fixed] }),
        ...(validation.missed.length === 0 ? {} : { missed: [...validation.missed] }),
      },
    });
    setSubmitting(false);
    const errorMessage = extractMemoryCommandError(
      result,
      m,
      gt`Could not record the observation.`,
    );
    if (errorMessage !== null) {
      setError(errorMessage);
      return;
    }
    props.onClose();
  };

  return (
    <Sheet title={gt`Judge SIM attempt`} onClose={props.onClose} dismissDisabled={submitting}>
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-3"
      >
        {!canObserve ? (
          <Notice
            icon="exclamationmark.shield"
            message={gt`Read-only session: you do not have permission to judge SIM attempts.`}
          />
        ) : null}

        {error !== null ? <ErrorBanner message={error} /> : null}

        <View className="gap-1.5 rounded-[22px] bg-grouped-card px-4 py-3.5">
          <Text textRole="caption" className="font-mono text-foreground-muted">
            {props.attempt.id} · {props.attempt.problem}
          </Text>
          {props.problem ? (
            <Text textRole="headline" className="font-t3-medium text-foreground">
              {memoryProblemLabel(props.problem)}
            </Text>
          ) : null}
          <Text textRole="footnote" className="text-foreground">
            {memoryAttemptLabel(props.attempt)}
          </Text>
          <Text textRole="caption" className="text-foreground-muted">
            <T>
              Attempt author: <Var>{props.attempt.author}</Var>
            </T>
          </Text>
          {props.attempt.files.length > 0 ? (
            <Text textRole="caption" className="font-mono text-foreground-muted">
              {props.attempt.files.join(", ")}
            </Text>
          ) : null}
        </View>

        <View className="overflow-hidden rounded-[22px] bg-grouped-card">
          <View className="gap-1.5 px-4 py-3">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>Judge name</T>
            </Text>
            <TextInput
              accessibilityLabel={gt`Judge name`}
              value={judge}
              readOnly={!canObserve || submitting}
              onChangeText={setJudge}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={gt`human`}
              placeholderTextColorClassName="accent-placeholder"
              className="min-h-9 font-sans text-base text-foreground"
            />
            <Text textRole="caption" className="text-foreground-muted">
              <T>
                Must differ from attempt author <Var>{props.attempt.author}</Var>.
              </T>
            </Text>
          </View>

          <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>Evidence</T>
            </Text>
            <TextInput
              accessibilityLabel={gt`Evidence`}
              value={evidence}
              readOnly={!canObserve || submitting}
              onChangeText={setEvidence}
              multiline
              textAlignVertical="top"
              placeholder={gt`Observed commands, metrics, or test outcomes…`}
              placeholderTextColorClassName="accent-placeholder"
              className="min-h-24 font-sans text-base text-foreground"
            />
          </View>

          <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>Fixed (comma separated, optional)</T>
            </Text>
            <TextInput
              accessibilityLabel={gt`Fixed items`}
              value={fixedRaw}
              readOnly={!canObserve || submitting}
              onChangeText={setFixedRaw}
              autoCapitalize="none"
              autoCorrect={false}
              placeholderTextColorClassName="accent-placeholder"
              className="min-h-9 font-sans text-base text-foreground"
            />
          </View>

          <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              <T>Missed (comma separated, optional)</T>
            </Text>
            <TextInput
              accessibilityLabel={gt`Missed items`}
              value={missedRaw}
              readOnly={!canObserve || submitting}
              onChangeText={setMissedRaw}
              autoCapitalize="none"
              autoCorrect={false}
              placeholderTextColorClassName="accent-placeholder"
              className="min-h-9 font-sans text-base text-foreground"
            />
          </View>

          <View className="flex-row border-t border-border-subtle">
            <View className="flex-1 gap-1.5 px-4 py-3">
              <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                <T>Passed</T>
              </Text>
              <TextInput
                accessibilityLabel={gt`Passed checks`}
                value={passedRaw}
                readOnly={!canObserve || submitting}
                onChangeText={setPassedRaw}
                keyboardType="number-pad"
                placeholder={gt`e.g. 4`}
                placeholderTextColorClassName="accent-placeholder"
                className="min-h-8 font-sans text-base text-foreground"
              />
            </View>
            <View className="flex-1 gap-1.5 border-l border-border-subtle px-4 py-3">
              <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                <T>Total</T>
              </Text>
              <TextInput
                accessibilityLabel={gt`Total checks`}
                value={totalRaw}
                readOnly={!canObserve || submitting}
                onChangeText={setTotalRaw}
                keyboardType="number-pad"
                placeholder={gt`e.g. 4`}
                placeholderTextColorClassName="accent-placeholder"
                className="min-h-8 font-sans text-base text-foreground"
              />
            </View>
          </View>
        </View>

        <Button
          label={gt`Submit judgment`}
          icon="checkmark.circle"
          tone="primary"
          fullWidth
          disabled={!canObserve || submitting}
          loading={submitting}
          onPress={() => void handleSubmit()}
        />
      </SheetScrollView>
    </Sheet>
  );
}

export interface MemoryMergeProblemSheetProps {
  readonly environmentId: EnvironmentId;
  readonly sourceProblem: MemoryGraphProblem;
  readonly candidateTargets: readonly MemoryGraphProblem[];
  readonly onClose: () => void;
}

export function MemoryMergeProblemSheet(props: MemoryMergeProblemSheetProps) {
  const gt = useGT();
  const m = useMessages();
  const canMerge = useAtomValue(memoryGraph.mergeProblems.permissionAtom(props.environmentId));
  const mergeProblems = useAtomCommand(memoryGraph.mergeProblems, { reportFailure: false });

  const [targetId, setTargetId] = useState(props.candidateTargets[0]?.id ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleMerge = async () => {
    if (!canMerge || submitting) return;
    if (targetId.trim().length === 0) {
      setError(gt`Choose a canonical target problem.`);
      return;
    }
    setError(null);
    setSubmitting(true);
    const result = await mergeProblems({
      environmentId: props.environmentId,
      input: {
        from: KiokuProblemId.make(props.sourceProblem.id),
        into: KiokuProblemId.make(targetId),
      },
    });
    setSubmitting(false);
    const errorMessage = extractMemoryCommandError(result, m, gt`Could not merge problems.`);
    if (errorMessage !== null) {
      setError(errorMessage);
      return;
    }
    props.onClose();
  };

  return (
    <Sheet title={gt`Merge duplicate problem`} onClose={props.onClose} dismissDisabled={submitting}>
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-3"
      >
        {!canMerge ? (
          <Notice
            icon="exclamationmark.shield"
            message={gt`Read-only session: you do not have permission to merge problems.`}
          />
        ) : null}

        {error !== null ? <ErrorBanner message={error} /> : null}

        <View className="gap-1 rounded-[22px] bg-grouped-card px-4 py-3.5">
          <Text textRole="caption" className="text-foreground-muted">
            <T>Duplicate problem being folded into alias</T>
          </Text>
          <Text textRole="headline" className="font-t3-medium text-foreground">
            {props.sourceProblem.id} · {memoryProblemLabel(props.sourceProblem)}
          </Text>
          {props.sourceProblem.notes?.trim() ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {props.sourceProblem.notes}
            </Text>
          ) : null}
        </View>

        <View className="gap-2.5 rounded-[22px] bg-grouped-card px-4 py-3.5">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            <T>Canonical target problem</T>
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {props.candidateTargets.map((candidate) => (
              <Chip
                key={candidate.id}
                label={`${candidate.id} · ${memoryProblemLabel(candidate)}`}
                selected={targetId === candidate.id}
                disabled={!canMerge || submitting}
                onPress={() => setTargetId(candidate.id)}
              />
            ))}
          </View>
        </View>

        <Button
          label={gt`Merge problem`}
          icon="point.topleft.down.curvedto.point.bottomright.up"
          tone="primary"
          fullWidth
          disabled={!canMerge || submitting || targetId.trim().length === 0}
          loading={submitting}
          onPress={() => void handleMerge()}
        />
      </SheetScrollView>
    </Sheet>
  );
}
