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
  HANDHELD_COMPACTION_CHECKLIST_CATEGORIES,
  HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS,
  HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS,
  type HandheldCompactionChecklistCategory,
  type HandheldCompactionChecklistItem,
  type HandheldCompactionMutation,
  type HandheldCompactionSession,
  type HandheldCompactionStatus,
} from "@deva/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import {
  flattenVisibleChecklistItems,
  hasSelectedReseedContent,
  isInteractiveKeyboardTarget,
  moveChecklistFocusIndex,
} from "./handheldCompaction.logic";

export interface HandheldCompactionSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly session: HandheldCompactionSession | null;
  readonly canOperate: boolean;
  readonly isSubmitting?: boolean;
  readonly isCancelling?: boolean;
  readonly isRetrying?: boolean;
  readonly onMutate: (mutation: HandheldCompactionMutation) => Promise<void> | void;
  readonly onRetryExtract: () => Promise<void> | void;
  readonly onConfirmReseed: (options?: { readonly userNotes?: string }) => Promise<void> | void;
  readonly onCancel: () => Promise<void> | void;
}

function statusBadgeVariant(status: HandheldCompactionStatus) {
  switch (status) {
    case "paused_for_compaction":
      return "warning" as const;
    case "extracting":
    case "reseeding":
      return "info" as const;
    case "failed":
      return "error" as const;
  }
}

export function HandheldCompactionSheet(props: HandheldCompactionSheetProps) {
  const {
    open,
    onOpenChange,
    session,
    canOperate,
    isSubmitting = false,
    isCancelling = false,
    isRetrying = false,
    onMutate,
    onRetryExtract,
    onConfirmReseed,
    onCancel,
  } = props;
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const ownerWindow = useOwnerWindow();

  const [collapsedCategories, setCollapsedCategories] = useState<
    ReadonlySet<HandheldCompactionChecklistCategory>
  >(() => new Set());
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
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
    canOperate &&
    session !== null &&
    session.status === "paused_for_compaction" &&
    !isSubmitting &&
    !isCancelling;

  const groups = session ? groupChecklistItemsByCategory(session.items) : [];
  const effectiveCollapsed = new Set<HandheldCompactionChecklistCategory>(collapsedCategories);
  const visibleItems = flattenVisibleChecklistItems(groups, effectiveCollapsed);
  const selectedCount = session ? countSelectedChecklistItems(session.items) : 0;
  const totalCount = session ? session.items.length : 0;

  const currentNotesValue =
    session === null
      ? ""
      : notesDraft !== null &&
          notesDraft.sessionId === session.id &&
          notesDraft.baseNotes === session.userNotes
        ? notesDraft.value
        : session.userNotes;

  const effectiveSession =
    session === null
      ? null
      : currentNotesValue === session.userNotes
        ? session
        : { ...session, userNotes: currentNotesValue };

  const savings = effectiveSession ? estimatePostReseedSavings(effectiveSession) : null;
  const canConfirm =
    canOperate &&
    effectiveSession !== null &&
    effectiveSession.status === "paused_for_compaction" &&
    !isSubmitting &&
    !isCancelling &&
    hasSelectedReseedContent(effectiveSession);

  const commitDirtyNotes = () => {
    if (
      session === null ||
      notesDraft === null ||
      notesDraft.sessionId !== session.id ||
      notesDraft.baseNotes !== session.userNotes ||
      notesDraft.value === session.userNotes ||
      !canEdit
    ) {
      return;
    }
    void onMutate({ type: "setUserNotes", userNotes: notesDraft.value });
  };

  const startEditingItem = (item: HandheldCompactionChecklistItem) => {
    if (!canEdit) return;
    setFocusedItemId(item.id);
    setEditingItemId(item.id);
    setEditingText(item.text);
  };

  const commitEditingItem = (item: HandheldCompactionChecklistItem) => {
    const trimmed = editingText.trim();
    setEditingItemId(null);
    setEditingText("");
    if (!canEdit || trimmed.length === 0 || trimmed === item.text) return;
    void onMutate({ type: "editItem", itemId: item.id, text: trimmed });
  };

  const cancelEditingItem = () => {
    setEditingItemId(null);
    setEditingText("");
  };

  const commitNewNote = () => {
    const trimmed = newNoteText.trim();
    if (!canEdit || trimmed.length === 0) return;
    void onMutate({
      type: "addItem",
      category: newNoteCategory,
      text: trimmed,
      checked: true,
    });
    setNewNoteText("");
    setAddingNote(false);
    if (collapsedCategories.has(newNoteCategory)) {
      setCollapsedCategories((current) => {
        const next = new Set(current);
        next.delete(newNoteCategory);
        return next;
      });
    }
  };

  const handleConfirmClick = () => {
    if (!canConfirm || session === null) return;
    const dirtyNotes = currentNotesValue !== session.userNotes ? currentNotesValue : undefined;
    void onConfirmReseed(dirtyNotes !== undefined ? { userNotes: dirtyNotes } : undefined);
  };

  const toggleCategoryCollapsed = (
    category: HandheldCompactionChecklistCategory,
    isOpen: boolean,
  ) => {
    setCollapsedCategories((current) => {
      const next = new Set(current);
      if (isOpen) next.delete(category);
      else next.add(category);
      return next;
    });
  };

  const handleWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!open || session === null) return;

    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      if (canConfirm) {
        event.preventDefault();
        handleConfirmClick();
      }
      return;
    }

    if (event.key === "Escape") {
      if (editingItemId !== null) {
        event.preventDefault();
        event.stopPropagation();
        cancelEditingItem();
        return;
      }
      if (addingNote) {
        event.preventDefault();
        event.stopPropagation();
        setAddingNote(false);
        setNewNoteText("");
        return;
      }
      event.preventDefault();
      onOpenChange(false);
      return;
    }

    if (isInteractiveKeyboardTarget(event.target)) return;

    const currentIndex =
      focusedItemId === null
        ? -1
        : visibleItems.findIndex((candidate) => candidate.id === focusedItemId);
    const focusedItem = currentIndex >= 0 ? (visibleItems[currentIndex] ?? null) : null;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (visibleItems.length === 0) return;
      event.preventDefault();
      const nextIndex = moveChecklistFocusIndex(
        currentIndex,
        event.key === "ArrowDown" ? 1 : -1,
        visibleItems.length,
      );
      const nextItem = visibleItems[nextIndex];
      if (nextItem) setFocusedItemId(nextItem.id);
      return;
    }

    if (!focusedItem || !canEdit) return;

    if (event.key === " ") {
      event.preventDefault();
      void onMutate({
        type: "toggleItem",
        itemId: focusedItem.id,
        checked: !focusedItem.checked,
      });
      return;
    }

    if (event.key === "Enter" || event.key === "e" || event.key === "E") {
      event.preventDefault();
      startEditingItem(focusedItem);
      return;
    }

    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      void onMutate({ type: "removeItem", itemId: focusedItem.id });
    }
  });

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- attaches pop-out-safe keyboard navigation listener to ownerWindow while the sheet is open
  useEffect(() => {
    if (!open) return;
    const listener = (event: KeyboardEvent) => handleWindowKeyDown(event);
    ownerWindow.addEventListener("keydown", listener, true);
    return () => {
      ownerWindow.removeEventListener("keydown", listener, true);
    };
  }, [open, ownerWindow]);

  if (session === null) {
    return null;
  }

  const errorText = session.reseedError ?? session.extractionError;
  const barPercent = savings
    ? Math.min(100, Math.max(0, Math.round(savings.reseedRatio * 100)))
    : 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right" variant="inset">
        <SheetHeader>
          <div className="flex flex-wrap items-center gap-2 pe-8">
            <SheetTitle>
              <T>Pre-compaction handoff</T>
            </SheetTitle>
            <Badge variant={statusBadgeVariant(session.status)} size="sm">
              {handheldCompactionStatusLabel(session.status, m)}
            </Badge>
            {session.awayModePaused ? (
              <Badge variant="secondary" size="sm">
                <T>Paused while away</T>
              </Badge>
            ) : null}
          </div>
          <SheetDescription>
            <T>Curate the checklist that carries into a fresh context window.</T>
          </SheetDescription>

          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {gt`${{ selected: selectedCount }} of ${{ total: totalCount }} selected`}
            </span>
            <div className="flex items-center gap-1">
              <Button
                size="xs"
                variant="ghost"
                disabled={!canEdit || totalCount === 0 || selectedCount === totalCount}
                onClick={() => void onMutate({ type: "setAllChecked", checked: true })}
              >
                <T>Select all</T>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={!canEdit || selectedCount === 0}
                onClick={() => void onMutate({ type: "setAllChecked", checked: false })}
              >
                <T>Select none</T>
              </Button>
            </div>
          </div>

          {savings !== null ? (
            <div className="mt-1 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
              <div className="flex items-center justify-between gap-2 tabular-nums">
                <span className="text-muted-foreground">
                  <T>Estimated post-reseed context</T>
                </span>
                <span className="font-medium text-foreground">
                  {gt`${{ current: formatContextWindowTokens(savings.currentTokens, locale) }} → ~${{ reseed: formatContextWindowTokens(savings.estimatedReseedTokens, locale) }} (${{ percent: savings.savedPercent }}% saved)`}
                </span>
              </div>
              <div
                aria-hidden
                className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-primary/70"
                  style={{ width: `${barPercent}%` }}
                />
              </div>
            </div>
          ) : null}

          {errorText !== null ? (
            <div
              role="alert"
              className="mt-1 flex items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground"
            >
              <div className="flex min-w-0 items-start gap-2">
                <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 wrap-anywhere">{errorText}</span>
              </div>
              {session.extractionError !== null || session.status === "failed" ? (
                <div className="shrink-0">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canOperate || isRetrying || isSubmitting}
                    onClick={() => void onRetryExtract()}
                  >
                    {isRetrying ? <Spinner size="xs" /> : <RefreshCwIcon aria-hidden />}
                    <T>Retry extraction</T>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-hidden border-y border-border/60">
          <ScrollArea scrollFade>
            <div className="flex flex-col gap-3 px-6 py-4">
              {session.status === "extracting" && session.items.length === 0 ? (
                <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-4 text-sm text-muted-foreground">
                  <Spinner size="sm" />
                  <span>
                    <T>Extracting handoff checklist…</T>
                  </span>
                </div>
              ) : null}

              {groups.map((group) => {
                const isExpanded = !collapsedCategories.has(group.category);
                const allChecked = group.totalCount > 0 && group.checkedCount === group.totalCount;
                const indeterminate =
                  group.checkedCount > 0 && group.checkedCount < group.totalCount;
                const categoryTitle = handheldCompactionCategoryLabel(group.category, m);

                return (
                  <div
                    key={group.category}
                    className="rounded-lg border border-border/70 bg-card/40"
                  >
                    <Collapsible
                      open={isExpanded}
                      onOpenChange={(nextOpen) => toggleCategoryCollapsed(group.category, nextOpen)}
                    >
                      <div className="flex items-center gap-2 px-3 py-2">
                        <Checkbox
                          checked={allChecked}
                          indeterminate={indeterminate}
                          disabled={!canEdit || group.totalCount === 0}
                          aria-label={gt`Toggle all in ${{ category: categoryTitle }}`}
                          onCheckedChange={(checked) =>
                            void onMutate({
                              type: "setAllChecked",
                              checked: Boolean(checked),
                              category: group.category,
                            })
                          }
                        />
                        <div className="min-w-0 flex-1">
                          <CollapsibleTrigger
                            render={
                              <button
                                type="button"
                                className="flex w-full items-center justify-between gap-2 text-start text-xs font-medium text-foreground outline-none focus-visible:underline"
                              />
                            }
                          >
                            <span className="truncate">{categoryTitle}</span>
                            <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground tabular-nums">
                              <span>
                                {group.checkedCount}/{group.totalCount}
                              </span>
                              <ChevronDownIcon
                                aria-hidden
                                className={cn(
                                  "size-3.5 transition-transform motion-reduce:transition-none",
                                  !isExpanded && "-rotate-90",
                                )}
                              />
                            </span>
                          </CollapsibleTrigger>
                        </div>
                      </div>

                      <CollapsiblePanel>
                        <div className="flex flex-col gap-1 border-t border-border/50 px-2 py-1.5">
                          {group.items.length === 0 ? (
                            <p className="px-2 py-1 text-xs text-muted-foreground">
                              <T>No items in this category.</T>
                            </p>
                          ) : (
                            group.items.map((item) => {
                              const isFocused = focusedItemId === item.id;
                              const isEditing = editingItemId === item.id;
                              return (
                                <div
                                  key={item.id}
                                  data-checklist-item-id={item.id}
                                  data-focused={isFocused ? "true" : undefined}
                                  onClick={() => setFocusedItemId(item.id)}
                                  className={cn(
                                    "flex items-start gap-2 rounded-md px-2 py-1.5 text-xs",
                                    isFocused && "bg-accent/60 ring-1 ring-ring/50",
                                  )}
                                >
                                  <div className="pt-0.5">
                                    <Checkbox
                                      checked={item.checked}
                                      disabled={!canEdit}
                                      aria-label={item.text}
                                      onCheckedChange={(checked) => {
                                        setFocusedItemId(item.id);
                                        void onMutate({
                                          type: "toggleItem",
                                          itemId: item.id,
                                          checked: Boolean(checked),
                                        });
                                      }}
                                    />
                                  </div>
                                  {isEditing ? (
                                    <div className="flex min-w-0 flex-1 items-center gap-1">
                                      <div className="min-w-0 flex-1">
                                        <Input
                                          size="compact"
                                          aria-label={gt`Edit checklist item`}
                                          maxLength={HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS}
                                          value={editingText}
                                          autoFocus
                                          onChange={(event) => setEditingText(event.target.value)}
                                          onKeyDown={(event) => {
                                            if (event.key === "Enter") {
                                              event.preventDefault();
                                              commitEditingItem(item);
                                            } else if (event.key === "Escape") {
                                              event.preventDefault();
                                              event.stopPropagation();
                                              cancelEditingItem();
                                            }
                                          }}
                                        />
                                      </div>
                                      <Button
                                        size="icon-xs"
                                        variant="ghost"
                                        aria-label={gt`Save edit`}
                                        onClick={() => commitEditingItem(item)}
                                      >
                                        <CheckIcon aria-hidden />
                                      </Button>
                                      <Button
                                        size="icon-xs"
                                        variant="ghost"
                                        aria-label={gt`Cancel edit`}
                                        onClick={cancelEditingItem}
                                      >
                                        <XIcon aria-hidden />
                                      </Button>
                                    </div>
                                  ) : (
                                    <>
                                      <div className="min-w-0 flex-1">
                                        <p
                                          className={cn(
                                            "wrap-anywhere leading-snug text-foreground",
                                            !item.checked && "text-muted-foreground line-through",
                                          )}
                                        >
                                          {item.text}
                                        </p>
                                        {item.filePath && item.filePath !== item.text ? (
                                          <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground">
                                            {item.filePath}
                                          </p>
                                        ) : null}
                                      </div>
                                      <span className="shrink-0 pt-0.5 text-2xs text-muted-foreground tabular-nums">
                                        ~{formatContextWindowTokens(item.tokenEstimate, locale)}
                                      </span>
                                      <div className="flex shrink-0 items-center gap-0.5">
                                        <Button
                                          size="icon-xs"
                                          variant="ghost"
                                          disabled={!canEdit}
                                          aria-label={gt`Edit item`}
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            startEditingItem(item);
                                          }}
                                        >
                                          <PencilIcon aria-hidden />
                                        </Button>
                                        <Button
                                          size="icon-xs"
                                          variant="ghost"
                                          disabled={!canEdit}
                                          aria-label={gt`Delete item`}
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            void onMutate({
                                              type: "removeItem",
                                              itemId: item.id,
                                            });
                                          }}
                                        >
                                          <Trash2Icon aria-hidden />
                                        </Button>
                                      </div>
                                    </>
                                  )}
                                </div>
                              );
                            })
                          )}
                        </div>
                      </CollapsiblePanel>
                    </Collapsible>
                  </div>
                );
              })}

              {session.sections.length > 0 ? (
                <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card/40 p-3">
                  <span className="text-xs font-medium text-foreground">
                    <T>Additional context sections</T>
                  </span>
                  {session.sections.map((section) => (
                    <div
                      key={section.providerKey}
                      className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Checkbox
                          checked={section.included || section.required === true}
                          disabled={!canEdit || section.required === true}
                          aria-label={section.title}
                          onCheckedChange={(checked) =>
                            void onMutate({
                              type: "toggleSection",
                              providerKey: section.providerKey,
                              included: Boolean(checked),
                            })
                          }
                        />
                        <span className="truncate text-foreground">{section.title}</span>
                        {section.required ? (
                          <Badge variant="outline" size="sm">
                            <T>Required</T>
                          </Badge>
                        ) : null}
                      </div>
                      <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                        ~{formatContextWindowTokens(section.tokenEstimate, locale)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-col gap-2">
                {addingNote ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-border bg-card/60 p-3">
                    <div className="flex items-center gap-2">
                      <div className="w-40 shrink-0">
                        <Select
                          value={newNoteCategory}
                          onValueChange={(value) => {
                            if (
                              value &&
                              HANDHELD_COMPACTION_CHECKLIST_CATEGORIES.includes(
                                value as HandheldCompactionChecklistCategory,
                              )
                            ) {
                              setNewNoteCategory(value as HandheldCompactionChecklistCategory);
                            }
                          }}
                        >
                          <SelectTrigger size="sm" aria-label={gt`Category`}>
                            <SelectValue>
                              {(value: string | null) =>
                                value
                                  ? handheldCompactionCategoryLabel(
                                      value as HandheldCompactionChecklistCategory,
                                      m,
                                    )
                                  : undefined
                              }
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="start">
                            {HANDHELD_COMPACTION_CHECKLIST_CATEGORIES.map((category) => (
                              <SelectItem key={category} value={category}>
                                {handheldCompactionCategoryLabel(category, m)}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                      <div className="min-w-0 flex-1">
                        <Input
                          size="sm"
                          aria-label={gt`Manual checklist note`}
                          placeholder={gt`Add a decision, file, or constraint…`}
                          maxLength={HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS}
                          value={newNoteText}
                          autoFocus
                          onChange={(event) => setNewNoteText(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              commitNewNote();
                            } else if (event.key === "Escape") {
                              event.preventDefault();
                              event.stopPropagation();
                              setAddingNote(false);
                              setNewNoteText("");
                            }
                          }}
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setAddingNote(false);
                          setNewNoteText("");
                        }}
                      >
                        <T>Cancel</T>
                      </Button>
                      <Button
                        size="xs"
                        variant="default"
                        disabled={!canEdit || newNoteText.trim().length === 0}
                        onClick={commitNewNote}
                      >
                        <T>Add</T>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canEdit}
                      onClick={() => setAddingNote(true)}
                    >
                      <PlusIcon aria-hidden />
                      <T>Add manual note</T>
                    </Button>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="handheld-compaction-user-notes"
                  className="text-xs font-medium text-foreground"
                >
                  <T>Extra handoff notes</T>
                </label>
                <Textarea
                  id="handheld-compaction-user-notes"
                  size="sm"
                  rows={3}
                  disabled={!canEdit}
                  maxLength={HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS}
                  placeholder={gt`Optional instructions for the fresh context window…`}
                  value={currentNotesValue}
                  onChange={(event) =>
                    setNotesDraft({
                      sessionId: session.id,
                      baseNotes: session.userNotes,
                      value: event.target.value,
                    })
                  }
                  onBlur={(event) => {
                    if (
                      isElementOfAnyWindow(event.relatedTarget) &&
                      event.relatedTarget.closest("[data-handheld-confirm-reseed]") !== null
                    ) {
                      return;
                    }
                    commitDirtyNotes();
                  }}
                />
              </div>
            </div>
          </ScrollArea>
        </div>

        <div
          data-slot="sheet-footer"
          className="flex flex-wrap items-center justify-between gap-2 px-6 py-4"
        >
          <Button
            variant="outline"
            size="sm"
            disabled={!canOperate || isCancelling || isSubmitting || session.status === "reseeding"}
            onClick={() => void onCancel()}
          >
            {isCancelling ? <Spinner size="xs" /> : null}
            <T>Resume without compacting</T>
          </Button>
          <Button
            variant="default"
            size="sm"
            data-handheld-confirm-reseed="true"
            disabled={!canConfirm}
            onClick={handleConfirmClick}
          >
            {isSubmitting || session.status === "reseeding" ? <Spinner size="xs" /> : null}
            <T>Clear &amp; Reseed</T>
          </Button>
        </div>
        {!canOperate ? (
          <div className="border-t border-border/50 px-6 py-2 text-xs text-muted-foreground">
            <T>This connection is read-only and cannot edit or reseed this thread.</T>
          </div>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
