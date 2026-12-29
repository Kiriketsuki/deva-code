import {
  needsYouQuestions,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouAnswer,
  type CoordinatorNeedsYouQuestion,
  type EnvironmentId,
} from "@deva/contracts";
import { T, useGT } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";
import { CardLine } from "./CardText";
import { selectOption } from "./ThreadQuestionsDock.logic";
import { ImageArtifactPreview } from "./VisualArtifactPreview";

export function hasQuestionImage(question: CoordinatorNeedsYouQuestion) {
  return !!question.image || question.options.some((option) => !!option.image);
}

export function QuestionHistory({
  environmentId,
  item,
}: {
  environmentId: EnvironmentId;
  item: CoordinatorNeedsYouItem;
}) {
  return needsYouQuestions(item).map((question) => {
    if (!hasQuestionImage(question)) return null;
    const answer = item.questions
      ? item.answers?.find((entry) => entry.questionId === question.id)
      : undefined;
    return (
      <QuestionFields
        key={question.id}
        environmentId={environmentId}
        question={question}
        answer={
          answer ?? {
            questionId: question.id,
            optionIds: item.chosenOptionId ? [item.chosenOptionId] : [],
          }
        }
        disabled
        hidePrompt={question.prompt === item.title}
      />
    );
  });
}

export function QuestionFields({
  environmentId,
  question,
  answer,
  disabled,
  onChange,
  hidePrompt,
  actions,
}: {
  environmentId: EnvironmentId;
  question: CoordinatorNeedsYouQuestion;
  answer: CoordinatorNeedsYouAnswer;
  disabled: boolean;
  onChange?: (answer: CoordinatorNeedsYouAnswer) => void;
  hidePrompt: boolean;
  actions?: ReactNode;
}) {
  const gt = useGT();
  const promptId = useId();
  const textId = useId();
  const hasOptions = question.options.length > 0;
  const customOpen = !hasOptions || answer.customText !== undefined;
  const gallery = question.options.flatMap(({ id, label, image }) =>
    image ? [{ id, label, image }] : [],
  );
  const illustrated = gallery.length > 0;
  const chips = (
    <div className={illustrated ? "grid grid-cols-2 gap-2" : "flex flex-wrap items-center gap-2"}>
      {question.options.map((option) => {
        const checked = answer.optionIds.includes(option.id);
        const control = (
          <label
            key={option.id}
            className={cn(
              "flex min-h-8 min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1 text-xs has-data-disabled:cursor-default",
              illustrated
                ? "flex-1 items-start rounded-none border-0 py-2.5"
                : checked
                  ? "border-primary bg-primary/10"
                  : "border-input bg-card hover:bg-accent",
              option.tone === "danger" && "text-destructive-foreground",
            )}
          >
            {question.multiSelect ? (
              <Checkbox
                disabled={disabled}
                checked={checked}
                onCheckedChange={() => onChange?.(selectOption(answer, option.id, true))}
              />
            ) : (
              <Radio value={option.id} disabled={disabled} />
            )}
            <span className="min-w-0 wrap-anywhere">
              {option.label}
              {option.recommended && (
                <span className={illustrated ? "mt-1 block" : "ms-1.5 inline-block"}>
                  <Badge size="sm" variant="secondary">
                    <T>Recommended</T>
                  </Badge>
                </span>
              )}
              {option.description && (
                <span className="block text-muted-foreground">
                  <CardLine value={option.description} />
                </span>
              )}
            </span>
          </label>
        );
        if (!illustrated) return control;
        return (
          <div
            key={option.id}
            className={cn(
              "flex min-w-0 flex-col overflow-hidden rounded-xl border",
              checked ? "border-primary bg-primary/10" : "border-input bg-card hover:bg-accent",
              question.options.length === 1 && "col-span-2",
            )}
          >
            {option.image && (
              <ImageArtifactPreview
                key={`preview:${option.image.attachmentId}`}
                environmentId={environmentId}
                artifact={option.image}
                label={option.label}
                optionId={option.id}
                gallery={gallery}
              />
            )}
            {control}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className={hidePrompt ? "sr-only" : "flex flex-wrap items-baseline gap-2 text-sm"}>
        <span id={promptId} className="font-medium wrap-anywhere">
          <CardLine value={question.prompt} />
        </span>
        {question.multiSelect && (
          <span className="text-muted-foreground text-xs">
            <T>Choose any</T>
          </span>
        )}
        {actions}
      </div>
      {question.image && (
        <ImageArtifactPreview
          key={question.image.attachmentId}
          environmentId={environmentId}
          artifact={question.image}
          label={question.prompt}
        />
      )}
      {hasOptions && (
        <div
          className={
            illustrated
              ? "flex min-w-0 flex-col items-stretch gap-2"
              : "flex flex-wrap items-center gap-2"
          }
        >
          {question.multiSelect ? (
            <div role="group" aria-labelledby={promptId}>
              {chips}
            </div>
          ) : (
            <RadioGroup
              aria-labelledby={promptId}
              value={answer.optionIds[0] ?? null}
              onValueChange={(value) => onChange?.(selectOption(answer, String(value), false))}
            >
              {chips}
            </RadioGroup>
          )}
          {onChange && question.allowCustomAnswer !== false && (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={disabled}
              aria-expanded={customOpen}
              aria-controls={textId}
              onClick={() =>
                onChange(
                  customOpen
                    ? { questionId: answer.questionId, optionIds: answer.optionIds }
                    : { ...answer, customText: "" },
                )
              }
            >
              {customOpen ? <MinusIcon /> : <PlusIcon />}
              <T>Other</T>
            </Button>
          )}
        </div>
      )}
      {!onChange && answer.customText && (
        <p className="whitespace-pre-wrap text-xs">{answer.customText}</p>
      )}
      {onChange && customOpen && question.allowCustomAnswer !== false && (
        <Textarea
          id={textId}
          size="sm"
          rows={1}
          disabled={disabled}
          aria-labelledby={promptId}
          placeholder={gt`Custom reply or note`}
          value={answer.customText ?? ""}
          onChange={(event) => onChange({ ...answer, customText: event.target.value })}
        />
      )}
    </div>
  );
}
