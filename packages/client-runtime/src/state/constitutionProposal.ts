import type {
  CoordinatorNeedsYouConstitutionProposal,
  CoordinatorNeedsYouItem,
  CoordinatorQueuesAnswerNeedsYouBatchInput,
  CoordinatorQueuesRetrySteerInput,
  CoordinatorQueuesRetrySteerResult,
  CoordinatorQueueSnapshot,
  EnvironmentId,
  ThreadConstitutionSummary,
  ThreadId,
} from "@deva/contracts";
import { diffArrays } from "diff";
import { Atom, type AtomRegistry } from "effect/reactivity";
import emojiRegex from "emoji-regex";
import { msg } from "gt-i18n";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { isCoordinatorQueueConflictError } from "./coordinatorQueueItems.ts";
import { queueItemKey, runExclusive } from "./queueItemsInFlight.ts";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "./runtime.ts";

export type ConstitutionProposalItem = CoordinatorNeedsYouItem & {
  readonly constitutionProposal: CoordinatorNeedsYouConstitutionProposal;
};

export function hasConstitutionProposal(
  item: CoordinatorNeedsYouItem,
): item is ConstitutionProposalItem {
  return item.constitutionProposal !== undefined;
}

export type ConstitutionChangeLine =
  | { readonly kind: "added" | "removed" | "same"; readonly text: string }
  /** Unchanged lines that the card leaves out. */
  | { readonly kind: "gap"; readonly count: number };

export interface ConstitutionChange {
  readonly lines: ReadonlyArray<ConstitutionChangeLine>;
  /** The texts differ too much to compare, so all old lines are removed and all new ones added. */
  readonly whole: boolean;
}

const CONTEXT_LINES = 2;
/** The time of a comparison grows with the square of its edits. */
const MAX_EDITS = 1_500;
const MAX_COMPARE_MS = 300;

// An agent wrote the text. These characters can hide a part of it or show it in another order.
const HIDDEN =
  "[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\u3164\\ufe00-\\ufe0f\\ufeff\\uffa0\\ufff9-\\ufffb\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e0fff}]";
const HAS_HIDDEN = new RegExp(HIDDEN, "u");
/** Scripts whose letters take another shape with one joiner or non-joiner between them. */
const JOINING = `[${"Arabic Syriac Nko Mongolian Devanagari Bengali Gurmukhi Gujarati Oriya Tamil Telugu Kannada Malayalam Sinhala Khmer Myanmar"
  .split(" ")
  .map((script) => `\\p{Script=${script}}`)
  .join("")}]`;
const NEEDED_OR_HIDDEN = new RegExp(
  `(?<=${JOINING})([\\u200c\\u200d])(?=${JOINING})|${HIDDEN}`,
  "gu",
);

const markOutsideEmoji = (text: string) =>
  text.replace(
    NEEDED_OR_HIDDEN,
    (character, needed?: string) =>
      needed ?? `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`,
  );

/** Shows hidden characters as text. A real emoji and a joined word keep the ones they need. */
export function markHiddenCharacters(text: string): string {
  if (!HAS_HIDDEN.test(text)) return text;
  const emoji = text.match(emojiRegex()) ?? [];
  return text
    .split(emojiRegex())
    .map((part, index) => markOutsideEmoji(part) + (emoji[index] ?? ""))
    .join("");
}

const linesOf = (text: string) => (text === "" ? [] : text.split("\n"));

/** The lines of one changed text: removed, added, and a little unchanged text around them. */
export function constitutionChange(before: string, after: string): ConstitutionChange {
  const oldLines = linesOf(before);
  const newLines = linesOf(after);
  const parts = diffArrays(oldLines, newLines, {
    maxEditLength: MAX_EDITS,
    timeout: MAX_COMPARE_MS,
  });
  const all = parts ?? [
    { removed: true, added: false, value: oldLines, count: oldLines.length },
    { removed: false, added: true, value: newLines, count: newLines.length },
  ];
  const lines = all.flatMap((part, index): ConstitutionChangeLine[] => {
    const kind = part.added ? "added" : part.removed ? "removed" : "same";
    const rows = part.value.map((text) => ({ kind, text: markHiddenCharacters(text) }) as const);
    if (kind !== "same") return rows;
    const head = index === 0 ? 0 : CONTEXT_LINES;
    const tail = index === all.length - 1 ? 0 : CONTEXT_LINES;
    const count = rows.length - head - tail;
    if (count <= 1) return rows;
    return [
      ...rows.slice(0, head),
      { kind: "gap", count },
      ...(tail === 0 ? [] : rows.slice(-tail)),
    ];
  });
  return { lines, whole: parts === undefined };
}

/** The open proposal of a helper thread, or the last closed one. */
export function currentConstitutionProposal(
  items: ReadonlyArray<CoordinatorNeedsYouItem>,
  threadId: ThreadId,
): ConstitutionProposalItem | null {
  const own = items.filter(hasConstitutionProposal).filter((item) => item.threadId === threadId);
  return (
    own.find((item) => item.status === "open") ??
    own.reduce<ConstitutionProposalItem | null>(
      (last, item) => (last === null || item.createdAt > last.createdAt ? item : last),
      null,
    )
  );
}

interface TuneThread {
  readonly id: ThreadId;
  readonly archivedAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
  readonly constitutionSummary?: ThreadConstitutionSummary | null | undefined;
}

const isClosed = (thread: Pick<TuneThread, "archivedAt" | "settledOverride">) =>
  thread.archivedAt !== null || thread.settledOverride === "settled";

/** What the Constitution page offers for a helper. Null shows no button. */
export function constitutionTuneOffer(
  thread: TuneThread | null,
  threads: ReadonlyArray<TuneThread>,
): "start" | "open" | "closed" | null {
  if (thread === null || thread.constitutionSummary?.tunesThreadId !== undefined) return null;
  if (isClosed(thread)) return "closed";
  return threads.some(
    (helper) => helper.constitutionSummary?.tunesThreadId === thread.id && !isClosed(helper),
  )
    ? "open"
    : "start";
}

export type ConstitutionProposalChoice = "apply" | "change" | "discard";

/** What a person does with the proposals of one helper. It outlives the cards on each surface. */
export interface ConstitutionProposalWork {
  /** The words of "Change it". They stay until the server has them, also for a newer proposal. */
  readonly words: string;
  /** The card on which the person wrote or sent the words last. */
  readonly wordsCard: CoordinatorNeedsYouItem["id"] | null;
  readonly editing: boolean;
  /** `checking` lost the reply and reads the state of the server. `unconfirmed` read an open card. */
  readonly command: {
    readonly choice: ConstitutionProposalChoice;
    readonly phase: "running" | "checking" | "unconfirmed";
  } | null;
  readonly refusal: { readonly card: string; readonly text: string } | null;
  /** The closed card of a reply that arrived before the list. */
  readonly closed: ConstitutionProposalItem | null;
}

const NO_WORK: ConstitutionProposalWork = {
  words: "",
  wordsCard: null,
  editing: false,
  command: null,
  refusal: null,
  closed: null,
};

export const constitutionProposalWorkAtom = Atom.family((threadKey: string) =>
  Atom.make(NO_WORK).pipe(Atom.keepAlive, Atom.withLabel(`constitution-proposal:${threadKey}`)),
);

/** One version of one card. A newer proposal has another one. */
export const constitutionProposalVersion = (item: CoordinatorNeedsYouItem): string =>
  `${item.id}:${item.revision ?? 1}`;

const holdsWords = (item: CoordinatorNeedsYouItem, words: string) =>
  item.chosenOptionId === "change" && item.humanNote?.trim() === words.trim();

/** The lines that a card shows before the person opens more, and the most that one step adds. */
export const PROPOSAL_FOLDED_LINES = 30;
export const PROPOSAL_LINE_STEP = 200;

/** The lines of one version. A card keeps them, because the time limit can change a second try. */
export function compareConstitutionProposal(item: ConstitutionProposalItem) {
  const { promptSnapshot, threadDoc } = item.constitutionProposal;
  return {
    version: constitutionProposalVersion(item),
    prompt: promptSnapshot ? constitutionChange(promptSnapshot.before, promptSnapshot.after) : null,
    doc: threadDoc ? constitutionChange(threadDoc.before, threadDoc.after) : null,
  };
}

export function constitutionProposalHeading({ constitutionProposal }: ConstitutionProposalItem) {
  const { promptSnapshot, threadDoc, targetTitle: title } = constitutionProposal;
  if (promptSnapshot && threadDoc) return msg`New role prompt and rules for ${{ title }}`;
  return promptSnapshot ? msg`New role prompt for ${{ title }}` : msg`New rules for ${{ title }}`;
}

/** How a closed proposal ended. `continues`: the helper still works on a next proposal. */
export function constitutionProposalResult(item: ConstitutionProposalItem) {
  const title = item.constitutionProposal.targetTitle;
  switch (item.chosenOptionId) {
    case "apply":
      return { result: msg("Applied"), reason: msg`${{ title }} has the new text.` };
    case "change":
      if (item.steerStatus === "failed" || item.steerStatus === "pending") {
        return {
          result: msg("You asked for a change"),
          reason:
            item.steerStatus === "failed"
              ? msg("The helper did not get your words.")
              : msg("Sending your words to the helper."),
          continues: true,
        };
      }
      return {
        result: msg("You asked for a change"),
        reason: msg("Nothing was saved. The helper makes a new proposal."),
        continues: true,
      };
    case "discard":
      return { result: msg("Discarded"), reason: msg("Nothing was saved.") };
    case "outdated":
      return {
        result: msg("Not applied"),
        reason: msg(
          "The Constitution changed after this proposal, so nothing was saved. The helper makes a new proposal.",
        ),
        continues: true,
      };
    default:
      return {
        result: msg("Ended"),
        reason: msg(
          "Nobody applied this proposal in time, or one of the threads closed. Nothing was saved.",
        ),
      };
  }
}

/** The list, the thread and the reply can arrive in any order. A closed card never opens again. */
export function latestConstitutionProposal(
  listed: ConstitutionProposalItem,
  ...updates: Array<CoordinatorNeedsYouItem | null | undefined>
) {
  let latest = listed;
  for (const next of updates) {
    if (!next || next.id !== listed.id || !hasConstitutionProposal(next)) continue;
    if (latest.status === "open") {
      if (next.status !== "open" || (next.revision ?? 1) > (latest.revision ?? 1)) latest = next;
    } else if (
      next.status !== "open" &&
      latest.steerStatus !== "sent" &&
      (next.steerStatus === "sent" ||
        next.updatedAt > latest.updatedAt ||
        (next.updatedAt === latest.updatedAt && latest.steerStatus === "pending"))
    ) {
      latest = next;
    }
  }
  return latest;
}

/** A lost reply can leave the saved words in the editor. Identical words on a new card are a new draft. */
export function constitutionProposalDraft(
  item: ConstitutionProposalItem,
  { words, wordsCard, closed }: ConstitutionProposalWork,
  items: ReadonlyArray<CoordinatorNeedsYouItem>,
) {
  const own = wordsCard === item.id;
  const source = own
    ? item
    : closed?.id === wordsCard
      ? closed
      : items.find((entry) => entry.id === wordsCard && hasConstitutionProposal(entry));
  const draft = source && holdsWords(source, words) ? "" : words;
  // The list can show the next card before we know whether the server saved these words.
  const canSend =
    draft.trim() !== "" && (own || (source !== undefined && source.status !== "open"));
  return { draft, canSend };
}

/** A retry belongs to the saved answer, even when a new card has a draft of its own. */
export const constitutionDeliveryAtom = Atom.family((key: string) =>
  Atom.make<{ item?: CoordinatorNeedsYouItem; error?: string }>({}).pipe(
    Atom.withLabel(`constitution-delivery:${key}`),
  ),
);

export async function retryConstitutionDelivery<E>(
  registry: AtomRegistry.AtomRegistry,
  input: {
    readonly environmentId: EnvironmentId;
    readonly item: ConstitutionProposalItem;
    readonly retry: (
      target: CoordinatorQueuesRetrySteerInput,
    ) => Promise<AtomCommandResult<CoordinatorQueuesRetrySteerResult, E>>;
    readonly follow: (until: (snapshot: CoordinatorQueueSnapshot) => boolean) => Promise<unknown>;
    readonly formatError: (error: unknown) => string;
  },
) {
  const { item, environmentId } = input;
  const target = { targetKind: "needs_you", id: item.id } as const;
  const key = queueItemKey(environmentId, target);
  const delivery = constitutionDeliveryAtom(key);
  await runExclusive(registry, key, async () => {
    const current = latestConstitutionProposal(item, registry.get(delivery).item);
    if (current.chosenOptionId !== "change" || current.steerStatus !== "failed") return;
    registry.set(delivery, { item: current });
    const result = await input.retry(target);
    if (result._tag === "Success") {
      if (result.value.targetKind === "needs_you")
        registry.set(delivery, { item: result.value.item });
    } else if (isAtomCommandOutcomeUnknown(result)) {
      await input.follow((snapshot) => {
        const saved = snapshot.needsYou.find((entry) => entry.id === item.id);
        if (saved) registry.set(delivery, { item: saved });
        return true;
      });
    } else {
      registry.set(delivery, {
        item: current,
        error: input.formatError(squashAtomCommandFailure(result)),
      });
    }
  });
}

/**
 * Sends one decision for the version of the card that the person sees. It never sends again. After
 * a lost reply it reads the card from the server, so no surface says "Applied" before the server.
 */
export async function answerConstitutionProposal<E>(
  registry: AtomRegistry.AtomRegistry,
  input: {
    readonly environmentId: EnvironmentId;
    readonly item: ConstitutionProposalItem;
    readonly choice: ConstitutionProposalChoice;
    readonly send: (
      input: CoordinatorQueuesAnswerNeedsYouBatchInput,
    ) => Promise<AtomCommandResult<{ readonly items: ReadonlyArray<CoordinatorNeedsYouItem> }, E>>;
    /** Reads the queue of the helper on the next connection until `until` returns true. */
    readonly follow: (until: (snapshot: CoordinatorQueueSnapshot) => boolean) => Promise<unknown>;
    readonly formatError: (error: unknown) => string;
  },
): Promise<void> {
  const { environmentId, item, choice } = input;
  const work = constitutionProposalWorkAtom(
    scopedThreadKey(scopeThreadRef(environmentId, item.threadId)),
  );
  const change = (next: Partial<ConstitutionProposalWork>) =>
    registry.update(work, (current) => ({ ...current, ...next }));
  const words = registry.get(work).words.trim();
  if (choice === "change" && words === "") return;
  // The next card can already hold the same words again, and nobody sent those.
  const sent = (now: ConstitutionProposalWork) =>
    now.wordsCard === item.id && now.words.trim() === words;
  const finish = (closed: CoordinatorNeedsYouItem) =>
    change({
      command: null,
      ...(hasConstitutionProposal(closed) ? { closed } : {}),
      ...(holdsWords(closed, words) && sent(registry.get(work))
        ? { words: "", editing: false }
        : {}),
    });

  await runExclusive(
    registry,
    queueItemKey(environmentId, { targetKind: "needs_you", id: item.id }),
    async () => {
      change({
        command: { choice, phase: "running" },
        refusal: null,
        ...(choice === "change" ? { wordsCard: item.id } : {}),
      });
      const result = await input.send({
        threadId: item.threadId,
        items: [
          {
            id: item.id,
            expectedRevision: item.revision ?? 1,
            chosenOptionId: choice,
            ...(choice === "change" ? { humanNote: words } : {}),
          },
        ],
      });
      if (result._tag === "Success") {
        const [closed] = result.value.items;
        if (closed) finish(closed);
        else change({ command: null });
        return;
      }
      if (!isAtomCommandOutcomeUnknown(result)) {
        const error = squashAtomCommandFailure(result);
        const text = isCoordinatorQueueConflictError(error)
          ? error.reason
          : input.formatError(error);
        change({
          command: null,
          refusal: { card: constitutionProposalVersion(item), text },
        });
        return;
      }
      change({ command: { choice, phase: "checking" } });
      let read: CoordinatorNeedsYouItem | undefined;
      await input.follow((snapshot) => {
        read = snapshot.needsYou.find((entry) => entry.id === item.id);
        return true;
      });
      if (read !== undefined && read.status !== "open") finish(read);
      else change({ command: { choice, phase: "unconfirmed" } });
    },
  );
}
