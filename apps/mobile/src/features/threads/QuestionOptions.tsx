import type { CoordinatorNeedsYouQuestion } from "@deva/contracts";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { PillAction } from "../../components/ui/PillAction";
import { cn } from "../../lib/cn";
import { QuestionPicture } from "../queues/QuestionPicture";
import { useVisualFold } from "../queues/visualLoading";
import { AgentText, agentTextLabel, type AgentTextSource } from "./AgentText";

export function hasPictures(question: CoordinatorNeedsYouQuestion) {
  return !!question.image || question.options.some((option) => option.image);
}

export function QuestionOptions(props: OptionsProps) {
  return hasPictures(props.question) ? (
    <PictureOptions {...props} />
  ) : (
    <Options {...props} showPictures={false} />
  );
}

function PictureOptions(props: OptionsProps) {
  const gt = useGT();
  const fold = useVisualFold(true);
  const name = gt`picture`;
  return (
    <>
      {fold ? (
        <View className="flex-row">
          <PillAction
            label={fold.open ? gt`Hide ${{ name }}` : gt`Show ${{ name }}`}
            expanded={fold.open}
            onPress={fold.toggle}
          />
        </View>
      ) : null}
      <Options {...props} showPictures={fold?.open ?? true} />
    </>
  );
}

type OptionsProps = {
  readonly question: CoordinatorNeedsYouQuestion;
  readonly thread: AgentTextSource;
  readonly selectedIds: readonly string[];
  readonly editable?: boolean;
  readonly onChoose?: (id: string) => void;
};

function Options({
  question,
  thread,
  selectedIds,
  editable = false,
  onChoose,
  showPictures,
}: OptionsProps & { readonly showPictures: boolean }) {
  const gt = useGT();
  const pictures = question.options.flatMap((option) =>
    option.image ? [{ id: option.id, title: option.label, image: option.image }] : [],
  );
  const grid = showPictures && pictures.length > 0;
  return (
    <>
      {showPictures && question.image ? (
        <QuestionPicture
          environmentId={thread.environmentId}
          pictures={[{ id: question.id, title: question.prompt, image: question.image }]}
          index={0}
          fullWidth
        />
      ) : null}
      <View className="flex-row flex-wrap gap-1.5">
        {question.options.map((option) => {
          const pictured = showPictures && !!option.image;
          const selected = selectedIds.includes(option.id);
          const choice = (
            <Pressable
              key={option.id}
              accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
              accessibilityState={{ checked: selected, disabled: !editable }}
              accessibilityLabel={agentTextLabel([
                option.label,
                option.recommended ? gt`Recommended` : null,
                option.description,
              ])}
              disabled={!editable}
              onPress={() => onChoose?.(option.id)}
              className={cn(
                pictured
                  ? "min-h-[48px] grow flex-row items-start gap-1.5 border-t border-border px-2 py-2 active:opacity-70"
                  : "min-h-[44px] min-w-[44px] max-w-full flex-row items-center gap-1.5 rounded-xl border px-2 py-1 active:opacity-70",
                grid && !pictured && "w-full",
                !pictured &&
                  (selected ? "border-primary-text bg-primary/15" : "border-border bg-input"),
              )}
            >
              <View
                className={cn(
                  "size-4 items-center justify-center border",
                  question.multiSelect ? "rounded" : "rounded-full",
                  selected ? "border-primary bg-primary" : "border-foreground-muted",
                )}
              >
                {selected ? (
                  <SymbolView
                    name="checkmark"
                    size={12}
                    tintColorClassName="accent-primary-foreground"
                  />
                ) : null}
              </View>
              <View className="shrink">
                <Text
                  textRole="footnote"
                  className={option.tone === "danger" ? "text-danger-foreground" : "font-t3-medium"}
                >
                  {option.label}
                </Text>
                {option.recommended ? (
                  <Text className="text-xs text-primary-text">{gt`Recommended`}</Text>
                ) : null}
                {option.description ? (
                  <AgentText look="description" value={option.description} thread={thread} />
                ) : null}
              </View>
            </Pressable>
          );
          if (!pictured) return choice;
          return (
            <View
              key={option.id}
              className={cn(
                "grow basis-[46%] overflow-hidden rounded-xl border",
                selected ? "border-primary-text bg-primary/15" : "border-border bg-input",
              )}
            >
              <QuestionPicture
                environmentId={thread.environmentId}
                pictures={pictures}
                index={pictures.findIndex((picture) => picture.id === option.id)}
                fullWidth={pictures.length === 1}
              />
              {choice}
            </View>
          );
        })}
      </View>
    </>
  );
}
