import {
  CONSTITUTION_PROPOSAL_OPTION,
  type CoordinatorNeedsYouConstitutionProposal,
  type CoordinatorNeedsYouItem,
  CoordinatorQueueConflictError,
  type CoordinatorQueuesAnswerNeedsYouBatchInput,
  CoordinatorQueueValidationError,
  renderThreadConstitutionPrompt,
  type RoleDefinition,
  type ThreadConstitution,
  type ThreadConstitutionUpdateInput,
  type ThreadId,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { endTunes } from "./constitutionTune.ts";
import type { ThreadConstitutionService } from "./ThreadConstitutionService.ts";

export type ConstitutionProposalInput = Omit<ThreadConstitutionUpdateInput, "threadId">;

/** Checks a helper's texts and gives the content of the card, or the reason of a refusal. */
export function buildConstitutionProposal(
  target: { readonly id: ThreadId; readonly title: string },
  current: ThreadConstitution,
  input: ConstitutionProposalInput,
  customRole: RoleDefinition | null,
) {
  if (input.threadRole !== undefined || (input.promptSnapshot ?? input.threadDoc) === undefined) {
    return {
      refuse:
        "A helper proposes only the role prompt (promptSnapshot) and the rules (threadDoc). It cannot propose a role, a right or a merge rule.",
    };
  }
  if (input.expectedRevision !== current.revision) {
    return {
      refuse: `Pass expectedRevision ${current.revision}. Read the Constitution again first, because your text must contain its last change.`,
    };
  }
  const { promptSnapshot = current.promptSnapshot, threadDoc = current.threadDoc } = input;
  const promptChanged = promptSnapshot !== current.promptSnapshot;
  const docChanged = threadDoc !== current.threadDoc;
  if (!promptChanged && !docChanged) return { refuse: "This proposal changes nothing." };
  const next = { ...current, promptSnapshot, threadDoc };
  const rendered = renderThreadConstitutionPrompt(next, { customRole });
  if (rendered.truncated) return { refuse: "The new texts are too long. Propose shorter texts." };
  const proposal: CoordinatorNeedsYouConstitutionProposal = {
    targetThreadId: target.id,
    targetTitle: target.title,
    baseRevision: current.revision,
    ...(promptChanged && {
      promptSnapshot: { before: current.promptSnapshot, after: promptSnapshot },
    }),
    ...(docChanged && { threadDoc: { before: current.threadDoc, after: threadDoc } }),
  };
  return { proposal, rendered };
}

const { apply, change, discard, outdated } = CONSTITUTION_PROPOSAL_OPTION;
export const PROPOSAL_RESULT = {
  apply: "Apply",
  change: "Change it",
  discard: "Discard",
  outdated: "Apply. Nothing was saved, because the Constitution changed.",
};

export type ProposalCard = CoordinatorNeedsYouItem &
  Required<Pick<CoordinatorNeedsYouItem, "constitutionProposal">>;
type ProposalAnswer = CoordinatorQueuesAnswerNeedsYouBatchInput["items"][number];

/** Reads the choice of a person. An answer in words, as from an older app, is a change. */
export const readProposalAnswer = Effect.fnUntraced(function* (
  input: ProposalAnswer,
  makerKind: string | undefined,
) {
  const invalid = (field: string, reason: string) =>
    new CoordinatorQueueValidationError({ field, reason });
  if (makerKind !== "user") {
    return yield* invalid("maker", "Only a person can decide a proposed Constitution.");
  }
  const note = (input.humanNote ?? input.answers?.[0]?.customText)?.trim() || null;
  const choice = input.chosenOptionId ?? (note === null ? undefined : change);
  if (choice !== apply && choice !== change && choice !== discard) {
    return yield* invalid("chosenOptionId", "Choose Apply, Change it or Discard.");
  }
  if (choice === change && note === null) {
    return yield* invalid("humanNote", "Write what the helper must change.");
  }
  if (choice === apply && input.expectedRevision === undefined) {
    return yield* invalid("expectedRevision", "Update this app to apply the proposal.");
  }
  return { choice, note };
});

/** Closes the card, saves the two texts and ends the helper. Run it in one transaction. */
export const saveProposalAnswer = Effect.fn("constitutionProposal.saveAnswer")(function* (
  sql: SqlClient.SqlClient,
  constitutions: Pick<ThreadConstitutionService["Service"], "update">,
  card: ProposalCard,
  input: ProposalAnswer,
  { choice, note }: Effect.Success<ReturnType<typeof readProposalAnswer>>,
) {
  const conflict = (reason: string) =>
    new CoordinatorQueueConflictError({ entity: "needs_you", id: card.id, reason });
  if (card.status !== "open") {
    const result = card.chosenOptionId ?? card.status;
    return yield* conflict(`This proposal is already closed. Result: ${result}.`);
  }
  if (input.expectedRevision !== undefined && input.expectedRevision !== card.revision) {
    return yield* conflict("The helper sent a newer proposal. Read it first.");
  }
  const proposal = card.constitutionProposal;
  const texts = {
    threadId: proposal.targetThreadId,
    expectedRevision: proposal.baseRevision,
    promptSnapshot: proposal.promptSnapshot?.after,
    threadDoc: proposal.threadDoc?.after,
  };
  const constitution =
    choice !== apply
      ? undefined
      : yield* constitutions
          .update(texts, { kind: "user" })
          .pipe(
            Effect.catchTags({ ThreadConstitutionRevisionConflictError: () => Effect.undefined }),
          );
  const outcome = choice === apply && constitution === undefined ? outdated : choice;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    UPDATE coordinator_needs_you_items
    SET status = ${outcome === apply || outcome === change ? "resolved" : "dismissed"},
      chosen_option_id = ${outcome}, human_note = ${note},
      steer_status = ${outcome === change ? "pending" : "none"}, updated_at = ${now}, resolved_at = ${now}
    WHERE item_id = ${card.id}`;
  if (outcome === apply || outcome === discard) yield* endTunes(sql, now, card.threadId);
  return { outcome, constitution };
});
