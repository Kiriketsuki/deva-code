import {
  computeHandheldTriggerThreshold,
  getHandheldCompactionProviderCapability,
  HANDHELD_COMPACTION_MAX_THRESHOLD_RATIO,
  HANDHELD_COMPACTION_MIN_THRESHOLD_RATIO,
  resolveEffectiveAutoCompactThreshold,
  type HandheldCompactionChecklistCategory,
  type HandheldCompactionChecklistItem,
  type HandheldCompactionSession,
  type ProviderDriverKind,
} from "@deva/contracts";
import {
  countSelectedChecklistItems,
  type HandheldCompactionCategoryGroup,
} from "@deva/client-runtime/state/handheld-compaction";

import { isElementOfAnyWindow } from "~/lib/ownerWindow";

/**
 * Handheld compaction clears via fresh context on any provider whose capability supports manual
 * triggering, independent of whether the provider exposes a native `/compact` slash command.
 */
export function providerSupportsHandheldCompaction(input: {
  readonly freshContextSupported: boolean;
  readonly driverKind: ProviderDriverKind | string | null | undefined;
}): boolean {
  if (!input.freshContextSupported || !input.driverKind) return false;
  return getHandheldCompactionProviderCapability(input.driverKind).supportsManualTrigger;
}

/** Percent position (0..100) for the handheld pre-compaction threshold tick on the context bar. */
export function computeHandheldThresholdTickPercent(input: {
  readonly enabled: boolean;
  readonly ratio: number;
  readonly maxTokens: number | null | undefined;
  readonly autoCompactThreshold: number | null | undefined;
  readonly driverKind?: ProviderDriverKind | string | null | undefined;
}): { readonly thresholdTokens: number; readonly tickPercent: number } | null {
  if (!input.enabled || input.maxTokens == null || input.maxTokens <= 0) {
    return null;
  }
  // Mirrors the server resolver so the tick matches where the pause fires. The model manifest stays server-side.
  const nativeThreshold = input.driverKind
    ? resolveEffectiveAutoCompactThreshold({
        driverKind: input.driverKind,
        maxTokens: input.maxTokens,
        reportedAutoCompactThreshold: input.autoCompactThreshold,
      })
    : input.autoCompactThreshold;
  const thresholdTokens = computeHandheldTriggerThreshold(
    {
      maxTokens: input.maxTokens,
      autoCompactThreshold: nativeThreshold,
    },
    input.ratio,
  );
  if (thresholdTokens === null || thresholdTokens <= 0 || thresholdTokens >= input.maxTokens) {
    return null;
  }
  return {
    thresholdTokens,
    tickPercent: (thresholdTokens / input.maxTokens) * 100,
  };
}

/** Requires at least one checked checklist item, optional included section, or non-empty note. */
export function hasSelectedReseedContent(
  session: Pick<HandheldCompactionSession, "items" | "sections" | "userNotes"> | null | undefined,
): boolean {
  if (session == null) return false;
  if (countSelectedChecklistItems(session.items) > 0) return true;
  if (session.userNotes.trim().length > 0) return true;
  return session.sections.some((section) => section.included && section.required !== true);
}

export function flattenVisibleChecklistItems(
  groups: ReadonlyArray<HandheldCompactionCategoryGroup>,
  collapsedCategories: ReadonlySet<HandheldCompactionChecklistCategory>,
): ReadonlyArray<HandheldCompactionChecklistItem> {
  const visible: Array<HandheldCompactionChecklistItem> = [];
  for (const group of groups) {
    if (collapsedCategories.has(group.category)) continue;
    for (const item of group.items) {
      visible.push(item);
    }
  }
  return visible;
}

export function moveChecklistFocusIndex(
  currentIndex: number,
  delta: 1 | -1,
  totalCount: number,
): number {
  if (totalCount <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= totalCount) {
    return delta > 0 ? 0 : totalCount - 1;
  }
  return (currentIndex + delta + totalCount) % totalCount;
}

export function isInteractiveKeyboardTarget(target: EventTarget | null): boolean {
  if (!isElementOfAnyWindow(target)) return false;
  return (
    target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']") !== null
  );
}

export function thresholdPercentFromRatio(ratio: number): number {
  const clamped = Math.max(
    HANDHELD_COMPACTION_MIN_THRESHOLD_RATIO,
    Math.min(HANDHELD_COMPACTION_MAX_THRESHOLD_RATIO, ratio),
  );
  return Math.round(clamped * 100);
}

export function ratioFromThresholdPercent(percent: number): number {
  const clamped = Math.max(
    Math.round(HANDHELD_COMPACTION_MIN_THRESHOLD_RATIO * 100),
    Math.min(Math.round(HANDHELD_COMPACTION_MAX_THRESHOLD_RATIO * 100), Math.round(percent)),
  );
  return Number((clamped / 100).toFixed(2));
}
