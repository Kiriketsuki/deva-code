import { thrownErrorMessage } from "@deva/client-runtime/errors";
import { squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import {
  isKiokuSelfJudge,
  KiokuAttemptId,
  type EnvironmentId,
  type KiokuAttempt,
} from "@deva/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ScaleIcon } from "lucide-react";
import { useId, useState } from "react";

import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { parseRequiredCount, splitCommaList, type MemoryGraphState } from "./memoryDisplay";

interface MemoryJudgeFormProps {
  readonly environmentId: EnvironmentId;
  readonly attempt: KiokuAttempt;
  readonly canObserve: boolean;
  readonly memoryState: MemoryGraphState;
}

/** Records the one observation a pending attempt accepts. kioku refuses a judge who is the author. */
export function MemoryJudgeForm({
  environmentId,
  attempt,
  canObserve,
  memoryState,
}: MemoryJudgeFormProps) {
  const gt = useGT();
  const messages = useMessages();
  const idPrefix = useId();
  const observeAttempt = useAtomCommand(memoryState.observeAttempt, { reportFailure: false });

  const [judge, setJudge] = useState("human");
  const [evidence, setEvidence] = useState("");
  const [fixedInput, setFixedInput] = useState("");
  const [missedInput, setMissedInput] = useState("");
  const [passedInput, setPassedInput] = useState("");
  const [totalInput, setTotalInput] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async () => {
    const trimmedJudge = judge.trim();
    const trimmedEvidence = evidence.trim();
    if (trimmedJudge.length === 0) {
      setErrorMessage(gt`An independent judge name is required.`);
      return;
    }
    if (isKiokuSelfJudge(attempt.author, trimmedJudge)) {
      setErrorMessage(gt`The judge cannot be the same as the attempt author.`);
      return;
    }
    if (trimmedEvidence.length === 0) {
      setErrorMessage(gt`Observation evidence cannot be empty.`);
      return;
    }
    const passed = parseRequiredCount(passedInput);
    const total = parseRequiredCount(totalInput);
    if (passed === null || total === null || passed > total) {
      setErrorMessage(gt`Passed and total must be whole numbers, and passed cannot exceed total.`);
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);
    const result = await observeAttempt({
      environmentId,
      input: {
        attempt: KiokuAttemptId.make(attempt.id),
        judge: trimmedJudge,
        evidence: trimmedEvidence,
        fixed: [...splitCommaList(fixedInput)],
        missed: [...splitCommaList(missedInput)],
        passed,
        total,
      },
    });
    setIsSubmitting(false);

    if (result._tag === "Failure") {
      setErrorMessage(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Failed to submit attempt judgment.`,
      );
    }
  };

  const disabled = !canObserve || isSubmitting;

  return (
    <div
      data-testid={`human-judge-form-${attempt.id}`}
      className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <ScaleIcon className="size-3.5 text-muted-foreground" />
          <T>Human judge</T>
        </div>
        {!canObserve ? (
          <Badge variant="secondary" size="sm">
            <T>Read-only</T>
          </Badge>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${idPrefix}-judge`} className="text-xs text-muted-foreground">
          <T>Judge</T>
        </label>
        <Input
          id={`${idPrefix}-judge`}
          size="sm"
          value={judge}
          disabled={disabled}
          onChange={(event) => setJudge(event.target.value)}
          placeholder={gt`human`}
        />
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${idPrefix}-evidence`} className="text-xs text-muted-foreground">
          <T>Evidence</T>
        </label>
        <Textarea
          id={`${idPrefix}-evidence`}
          size="sm"
          rows={3}
          value={evidence}
          disabled={disabled}
          onChange={(event) => setEvidence(event.target.value)}
          placeholder={gt`Record concrete verification output or observations…`}
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-fixed`} className="text-xs text-muted-foreground">
            <T>Fixed (comma separated)</T>
          </label>
          <Input
            id={`${idPrefix}-fixed`}
            size="sm"
            value={fixedInput}
            disabled={disabled}
            onChange={(event) => setFixedInput(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-missed`} className="text-xs text-muted-foreground">
            <T>Missed (comma separated)</T>
          </label>
          <Input
            id={`${idPrefix}-missed`}
            size="sm"
            value={missedInput}
            disabled={disabled}
            onChange={(event) => setMissedInput(event.target.value)}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-passed`} className="text-xs text-muted-foreground">
            <T>Passed</T>
          </label>
          <Input
            id={`${idPrefix}-passed`}
            size="sm"
            type="number"
            min={0}
            value={passedInput}
            disabled={disabled}
            onChange={(event) => setPassedInput(event.target.value)}
            placeholder="0"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-total`} className="text-xs text-muted-foreground">
            <T>Total</T>
          </label>
          <Input
            id={`${idPrefix}-total`}
            size="sm"
            type="number"
            min={0}
            value={totalInput}
            disabled={disabled}
            onChange={(event) => setTotalInput(event.target.value)}
            placeholder="0"
          />
        </div>
      </div>

      {errorMessage !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button size="sm" disabled={disabled} onClick={() => void handleSubmit()}>
          {isSubmitting ? <T>Submitting…</T> : <T>Submit judgment</T>}
        </Button>
      </div>
    </div>
  );
}
