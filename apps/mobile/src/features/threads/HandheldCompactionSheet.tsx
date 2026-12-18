import {
  handheldCompactionCategoryLabel,
  handheldCompactionStatusLabel,
} from "@deva/client-runtime/contract-labels";
import {
  countSelectedChecklistItems,
  estimatePostReseedSavings,
  groupChecklistItemsByCategory,
} from "@deva/client-runtime/state/handheld-compaction";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import {
  HANDHELD_COMPACTION_CHECKLIST_CATEGORIES,
  HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS,
  HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS,
  type EnvironmentId,
  type HandheldCompactionChecklistCategory,
  type HandheldCompactionMutation,
  type HandheldCompactionSession,
  type ThreadId,
} from "@deva/contracts";
import { formatTokens } from "@deva/shared/usageFormat";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import {
  handheldCompactionEnvironment,
  useCanRunHandheldCompaction,
} from "../../state/handheldCompaction";
import { useAtomCommand } from "../../state/use-atom-command";

function hasSelectedContent(session: HandheldCompactionSession): boolean {
  if (countSelectedChecklistItems(session.items) > 0) return true;
  if (session.userNotes.trim().length > 0) return true;
  return session.sections.some((section) => section.included && section.required !== true);
}

export function HandheldCompactionSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly session: HandheldCompactionSession;
  readonly onClose: () => void;
}) {
  const { environmentId, threadId, session, onClose } = props;
  const gt = useGT();
  const m = useMessages();
  const canOperate = useCanRunHandheldCompaction(environmentId);
  const mutate = useAtomCommand(handheldCompactionEnvironment.mutate, { reportFailure: false });
  const retryExtract = useAtomCommand(handheldCompactionEnvironment.retryExtract, {
    reportFailure: false,
  });
  const confirmReseed = useAtomCommand(handheldCompactionEnvironment.confirmReseed, {
    reportFailure: false,
  });
  const cancel = useAtomCommand(handheldCompactionEnvironment.cancel, { reportFailure: false });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [addingNote, setAddingNote] = useState(false);
  const [newNoteCategory, setNewNoteCategory] =
    useState<HandheldCompactionChecklistCategory>("active_work");
  const [newNoteText, setNewNoteText] = useState("");
  const [notesDraft, setNotesDraft] = useState<{
    readonly sessionId: string;
    readonly baseNotes: string;
    readonly value: string;
  } | null>(null);

  const canEdit =
    canOperate && session.status === "paused_for_compaction" && !isSubmitting && !isCancelling;
  const currentNotes =
    notesDraft !== null &&
    notesDraft.sessionId === session.id &&
    notesDraft.baseNotes === session.userNotes
      ? notesDraft.value
      : session.userNotes;
  const effectiveSession =
    currentNotes === session.userNotes ? session : { ...session, userNotes: currentNotes };

  const groups = groupChecklistItemsByCategory(session.items);
  const selectedCount = countSelectedChecklistItems(session.items);
  const totalCount = session.items.length;
  const savings = estimatePostReseedSavings(effectiveSession);
  const canConfirm = canEdit && hasSelectedContent(effectiveSession);
  const errorText = session.reseedError ?? session.extractionError;

  const runMutate = async (mutation: HandheldCompactionMutation) => {
    const result = await mutate({
      environmentId,
      input: { threadId, pauseId: session.id, mutation },
    });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not update checklist`,
      failure instanceof Error ? failure.message : gt`Try again.`,
    );
  };

  const commitDirtyNotes = () => {
    if (
      notesDraft === null ||
      notesDraft.sessionId !== session.id ||
      notesDraft.baseNotes !== session.userNotes ||
      notesDraft.value === session.userNotes ||
      !canEdit
    ) {
      return;
    }
    void runMutate({ type: "setUserNotes", userNotes: notesDraft.value });
  };

  const handleConfirmReseed = async () => {
    if (!canConfirm) return;
    const dirtyNotes = currentNotes !== session.userNotes ? currentNotes : undefined;
    setIsSubmitting(true);
    const result = await confirmReseed({
      environmentId,
      input: {
        threadId,
        pauseId: session.id,
        ...(dirtyNotes === undefined ? {} : { userNotes: dirtyNotes }),
      },
    });
    setIsSubmitting(false);
    if (result._tag === "Success") {
      onClose();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not reseed context`,
        failure instanceof Error ? failure.message : gt`Try again.`,
      );
    }
  };

  const handleCancel = async () => {
    setIsCancelling(true);
    const result = await cancel({
      environmentId,
      input: { threadId, pauseId: session.id, resumeQueuedRuns: true },
    });
    setIsCancelling(false);
    if (result._tag === "Success") {
      onClose();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not resume thread`,
        failure instanceof Error ? failure.message : gt`Try again.`,
      );
    }
  };

  const handleRetryExtract = async () => {
    setIsRetrying(true);
    const result = await retryExtract({
      environmentId,
      input: { threadId, pauseId: session.id },
    });
    setIsRetrying(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not retry extraction`,
      failure instanceof Error ? failure.message : gt`Try again.`,
    );
  };

  const handleAddNote = () => {
    const trimmed = newNoteText.trim();
    if (!canEdit || trimmed.length === 0) return;
    void runMutate({
      type: "addItem",
      category: newNoteCategory,
      text: trimmed,
      checked: true,
    });
    setNewNoteText("");
    setAddingNote(false);
  };

  return (
    <Sheet title={gt`Pre-compaction handoff`} dismissDisabled={isSubmitting} onClose={onClose}>
      <SheetScrollView className="flex-1" contentContainerClassName="gap-4 px-4 pt-4">
        <View className="gap-1.5 rounded-xl border border-border-subtle bg-screen p-3">
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Text className="text-sm font-t3-bold text-foreground">
              {handheldCompactionStatusLabel(session.status, m)}
            </Text>
            <Text className="text-xs text-foreground-secondary">
              {gt`${{ selected: selectedCount }} of ${{ total: totalCount }} selected`}
            </Text>
          </View>
          {session.awayModePaused ? (
            <Text className="text-xs text-warning-foreground">{gt`Paused while away`}</Text>
          ) : null}
          <Text className="text-xs text-foreground-secondary">
            {gt`${{ current: formatTokens(savings.currentTokens) }} → ~${{ reseed: formatTokens(savings.estimatedReseedTokens) }} (${{ percent: savings.savedPercent }}% saved)`}
          </Text>
          <View className="mt-1 flex-row gap-2">
            <Button
              label={gt`Select all`}
              size="compact"
              tone="secondary"
              disabled={!canEdit || totalCount === 0 || selectedCount === totalCount}
              onPress={() => void runMutate({ type: "setAllChecked", checked: true })}
            />
            <Button
              label={gt`Select none`}
              size="compact"
              tone="secondary"
              disabled={!canEdit || selectedCount === 0}
              onPress={() => void runMutate({ type: "setAllChecked", checked: false })}
            />
          </View>
        </View>

        {errorText !== null ? (
          <View className="gap-2 rounded-xl border border-danger-border bg-danger-surface p-3">
            <Text className="text-sm text-danger-foreground">{errorText}</Text>
            {canOperate && (session.extractionError !== null || session.status === "failed") ? (
              <Button
                label={gt`Retry extraction`}
                size="compact"
                tone="secondary"
                loading={isRetrying}
                onPress={() => void handleRetryExtract()}
              />
            ) : null}
          </View>
        ) : null}

        {groups.map((group) => (
          <View
            key={group.category}
            className="gap-2 rounded-xl border border-border-subtle bg-screen p-3"
          >
            <View className="flex-row items-center justify-between">
              <Text className="text-sm font-t3-bold text-foreground">
                {handheldCompactionCategoryLabel(group.category, m)}
              </Text>
              <Text className="text-xs text-foreground-secondary">
                {group.checkedCount}/{group.totalCount}
              </Text>
            </View>
            {group.items.length === 0 ? (
              <Text className="text-xs text-foreground-muted">{gt`No items in this category.`}</Text>
            ) : (
              group.items.map((item) => (
                <View key={item.id} className="flex-row items-start gap-2.5 py-1">
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: item.checked, disabled: !canEdit }}
                    accessibilityLabel={item.text}
                    disabled={!canEdit}
                    onPress={() =>
                      void runMutate({
                        type: "toggleItem",
                        itemId: item.id,
                        checked: !item.checked,
                      })
                    }
                    className="flex-1 flex-row items-start gap-2"
                  >
                    <SymbolView
                      name={item.checked ? "checkmark.circle.fill" : "circle"}
                      size={18}
                      tintColorClassName={
                        item.checked ? "accent-primary-text" : "accent-foreground-muted"
                      }
                    />
                    <Text
                      className={cn(
                        "flex-1 text-sm",
                        item.checked ? "text-foreground" : "text-foreground-muted line-through",
                      )}
                    >
                      {item.text}
                    </Text>
                  </Pressable>
                  {canEdit ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Delete item`}
                      onPress={() => void runMutate({ type: "removeItem", itemId: item.id })}
                      className="p-1"
                    >
                      <SymbolView
                        name="trash"
                        size={15}
                        tintColorClassName="accent-foreground-muted"
                      />
                    </Pressable>
                  ) : null}
                </View>
              ))
            )}
          </View>
        ))}

        {session.sections.length > 0 ? (
          <View className="gap-2 rounded-xl border border-border-subtle bg-screen p-3">
            <Text className="text-sm font-t3-bold text-foreground">
              {gt`Additional context sections`}
            </Text>
            {session.sections.map((section) => {
              const checked = section.included || section.required === true;
              const disabled = !canEdit || section.required === true;
              return (
                <Pressable
                  key={section.providerKey}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked, disabled }}
                  disabled={disabled}
                  onPress={() =>
                    void runMutate({
                      type: "toggleSection",
                      providerKey: section.providerKey,
                      included: !section.included,
                    })
                  }
                  className="flex-row items-center justify-between gap-2 py-1"
                >
                  <View className="flex-1 flex-row items-center gap-2">
                    <SymbolView
                      name={checked ? "checkmark.circle.fill" : "circle"}
                      size={18}
                      tintColorClassName={
                        checked ? "accent-primary-text" : "accent-foreground-muted"
                      }
                    />
                    <Text className="flex-1 text-sm text-foreground">{section.title}</Text>
                  </View>
                  {section.required ? (
                    <Text className="text-xs text-foreground-muted">{gt`Required`}</Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}

        <View className="gap-2">
          {addingNote ? (
            <View className="gap-2 rounded-xl border border-border-subtle bg-screen p-3">
              <View className="flex-row flex-wrap gap-1.5">
                {HANDHELD_COMPACTION_CHECKLIST_CATEGORIES.map((category) => (
                  <Pressable
                    key={category}
                    onPress={() => setNewNoteCategory(category)}
                    className={cn(
                      "rounded-full border px-2.5 py-1",
                      newNoteCategory === category
                        ? "border-primary bg-primary/15"
                        : "border-border-subtle",
                    )}
                  >
                    <Text className="text-xs text-foreground">
                      {handheldCompactionCategoryLabel(category, m)}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <TextInput
                value={newNoteText}
                onChangeText={setNewNoteText}
                maxLength={HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS}
                placeholder={gt`Add a decision, file, or constraint…`}
                className="rounded-lg border border-border-subtle px-3 py-2 text-sm text-foreground"
              />
              <View className="flex-row justify-end gap-2">
                <Button
                  label={gt`Cancel`}
                  size="compact"
                  tone="text"
                  onPress={() => {
                    setAddingNote(false);
                    setNewNoteText("");
                  }}
                />
                <Button
                  label={gt`Add`}
                  size="compact"
                  tone="primary"
                  disabled={!canEdit || newNoteText.trim().length === 0}
                  onPress={handleAddNote}
                />
              </View>
            </View>
          ) : (
            <Button
              label={gt`Add manual note`}
              size="compact"
              tone="secondary"
              disabled={!canEdit}
              onPress={() => setAddingNote(true)}
            />
          )}
        </View>

        <View className="gap-1.5">
          <Text className="text-sm font-t3-medium text-foreground">{gt`Extra handoff notes`}</Text>
          <TextInput
            multiline
            editable={canEdit}
            maxLength={HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS}
            value={currentNotes}
            onChangeText={(value) =>
              setNotesDraft({ sessionId: session.id, baseNotes: session.userNotes, value })
            }
            onBlur={commitDirtyNotes}
            placeholder={gt`Optional instructions for the fresh context window…`}
            className="min-h-20 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
          />
        </View>

        <View className="gap-2 pt-2">
          <Button
            label={gt`Clear & Reseed`}
            tone="primary"
            fullWidth
            loading={isSubmitting || session.status === "reseeding"}
            disabled={!canConfirm}
            onPress={() => void handleConfirmReseed()}
          />
          <Button
            label={gt`Resume without compacting`}
            tone="secondary"
            fullWidth
            loading={isCancelling}
            disabled={!canOperate || isSubmitting || session.status === "reseeding"}
            onPress={() => void handleCancel()}
          />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}
