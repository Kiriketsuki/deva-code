import {
  type MemorySirkeCompareInput,
  type MemorySirkeDecideInput,
  type MemorySirkeEscalateInput,
  type MemorySirkeGetInput,
  type MemorySirkeGetResult,
  type MemorySirkeListInput,
  type MemorySirkeListResult,
  type MemorySirkeOpenInput,
  type MemorySirkeSpokeInput,
  type MemorySirkeVerdictInput,
  type SirkeDepth,
  type SirkeLoop,
  type SirkeRecord,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import { KiokuMemoryError } from "./KiokuMemoryError.ts";
import * as KiokuMemoryService from "./KiokuMemoryService.ts";
import {
  makeKiokuEvent,
  type SirkeCompareEvent,
  type SirkeDecideEvent,
  type SirkeEscalateEvent,
  type SirkeOpenEvent,
  type SirkeSpokeEvent,
  type SirkeVerdictEvent,
} from "./kiokuEvents.ts";
import { cleanText, hasValidEvidenceList } from "./kiokuGate.ts";
import {
  defaultKiokuActor,
  newKiokuId,
  normalizeKiokuAccount,
  slugifyKiokuName,
} from "./kiokuIds.ts";
import type { KiokuMetaLine } from "./kiokuMeta.ts";
import type { FoldedKiokuState } from "./kiokuState.ts";

const DEFAULT_MAX_DEPTH: SirkeDepth = 3;
const DEFAULT_BUDGET = 6;
const GLOBAL_REPO = "*";

export class SirkeEngineService extends Context.Service<
  SirkeEngineService,
  {
    readonly open: (input: MemorySirkeOpenInput) => Effect.Effect<SirkeLoop, KiokuMemoryError>;
    readonly verdict: (
      input: MemorySirkeVerdictInput,
    ) => Effect.Effect<SirkeRecord, KiokuMemoryError>;
    readonly spoke: (input: MemorySirkeSpokeInput) => Effect.Effect<SirkeRecord, KiokuMemoryError>;
    readonly compare: (
      input: MemorySirkeCompareInput,
    ) => Effect.Effect<SirkeRecord, KiokuMemoryError>;
    readonly decide: (
      input: MemorySirkeDecideInput,
    ) => Effect.Effect<SirkeRecord, KiokuMemoryError>;
    readonly escalate: (
      input: MemorySirkeEscalateInput,
    ) => Effect.Effect<SirkeRecord, KiokuMemoryError>;
    readonly list: (
      input?: MemorySirkeListInput,
    ) => Effect.Effect<MemorySirkeListResult, KiokuMemoryError>;
    readonly get: (
      input: MemorySirkeGetInput,
    ) => Effect.Effect<MemorySirkeGetResult, KiokuMemoryError>;
    /**
     * Fail when `branch` belongs to a non-winner spoke of a loop that is still open.
     * With `repo`, only loops of that repo (and global loops) count.
     */
    readonly assertBranchAllowedForPush: (
      branch: string,
      repo?: string,
    ) => Effect.Effect<void, KiokuMemoryError>;
    readonly escalationEvents: Stream.Stream<SirkeRecord>;
  }
>()("deva/memory/SirkeEngineService") {}

function isValidDepth(depth: number): depth is SirkeDepth {
  return Number.isInteger(depth) && depth >= 0 && depth <= 3;
}

const invariant = (operation: string, entityId: string, reason: string) =>
  new KiokuMemoryError({ code: "sirke_invariant", operation, entityId, reason });

const requireLoopIn = (state: FoldedKiokuState, sirkeId: string, operation: string) => {
  const loop = state.sirkeLoops.get(sirkeId);
  return loop === undefined
    ? Effect.fail(
        new KiokuMemoryError({
          code: "not_found",
          operation,
          entityId: sirkeId,
          reason: "Sirke loop was not found.",
        }),
      )
    : Effect.succeed(loop);
};

const recordAfterAppend = (
  state: FoldedKiokuState,
  recordId: string,
  operation: string,
  label: string,
) => {
  const record = state.sirkeRecords.get(recordId);
  return record === undefined
    ? Effect.fail(
        new KiokuMemoryError({
          code: "storage",
          operation,
          entityId: recordId,
          reason: `Sirke ${label} record did not materialize after append.`,
        }),
      )
    : Effect.succeed(record);
};

const make = Effect.gen(function* () {
  const memory = yield* KiokuMemoryService.KiokuMemoryService;
  const escalationPubSub = yield* PubSub.unbounded<SirkeRecord>();

  const requireNonBlankEvidence = (
    evidence: ReadonlyArray<string>,
    operation: string,
    sirkeId: string,
  ) =>
    hasValidEvidenceList(evidence)
      ? Effect.void
      : Effect.fail(
          invariant(operation, sirkeId, "Evidence must be a non-empty list of non-blank entries."),
        );

  const open: SirkeEngineService["Service"]["open"] = (input) =>
    memory.transact("sirke.open", ({ append }) =>
      Effect.gen(function* () {
        if (!cleanText(input.title)) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "sirke.open",
            reason: "Sirke loop title must not be blank.",
          });
        }
        if (!cleanText(input.author)) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "sirke.open",
            reason: "Sirke loop author must not be blank.",
          });
        }
        const maxDepth = input.maxDepth ?? DEFAULT_MAX_DEPTH;
        if (!isValidDepth(maxDepth)) {
          return yield* invariant(
            "sirke.open",
            "",
            "Sirke maxDepth must be an integer between 0 and 3.",
          );
        }
        const budget = input.budget ?? DEFAULT_BUDGET;
        if (!Number.isInteger(budget) || budget < 1) {
          return yield* invariant("sirke.open", "", "Sirke spoke budget must be an integer >= 1.");
        }

        const sirkeId = newKiokuId("S");
        const event = makeKiokuEvent<SirkeOpenEvent>(
          "sirke.open",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: normalizeKiokuAccount(input.account),
            repo: input.repo?.trim() || GLOBAL_REPO,
          },
          {
            sirke_id: sirkeId,
            title: input.title.trim(),
            author: input.author.trim(),
            summary: input.summary,
            slug: input.slug?.trim() || slugifyKiokuName(input.title),
            depth: 0,
            status: "open",
            max_depth: maxDepth,
            budget,
            ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
            ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
            ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
            ...(input.findings !== undefined ? { findings: [...input.findings] } : {}),
            ...(input.evidence !== undefined ? { evidence: [...input.evidence] } : {}),
            ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
          },
        );
        // Python kioku has no thread field, so the thread link stays in the local overlay.
        const meta: ReadonlyArray<KiokuMetaLine> =
          input.threadId !== undefined
            ? [{ v: 1, kind: "sirke_loop", id: sirkeId, thread_id: input.threadId }]
            : [];

        const next = yield* append([event], { meta });
        const loop = next.sirkeLoops.get(sirkeId);
        if (!loop) {
          return yield* new KiokuMemoryError({
            code: "storage",
            operation: "sirke.open",
            entityId: sirkeId,
            reason: "Sirke loop did not materialize after append.",
          });
        }
        return loop;
      }),
    );

  const verdict: SirkeEngineService["Service"]["verdict"] = (input) =>
    memory
      .transact("sirke.verdict", ({ state, append }) =>
        Effect.gen(function* () {
          const loop = yield* requireLoopIn(state, input.sirkeId, "sirke.verdict");
          yield* requireNonBlankEvidence(input.evidence, "sirke.verdict", loop.sirkeId);
          if (!isValidDepth(input.depth) || input.depth > loop.maxDepth) {
            return yield* invariant(
              "sirke.verdict",
              loop.sirkeId,
              `Verdict depth ${input.depth} exceeds allowed range 0..${loop.maxDepth}.`,
            );
          }

          const scope = {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account ? normalizeKiokuAccount(input.account) : loop.account,
            repo: input.repo?.trim() || loop.repo,
          };
          const recordId = newKiokuId("R");
          const verdictEvent = makeKiokuEvent<SirkeVerdictEvent>("sirke.verdict", scope, {
            id: recordId,
            sirke_id: loop.sirkeId,
            status: input.status,
            depth: input.depth,
            author: input.author.trim(),
            summary: input.summary,
            findings: [...input.findings],
            evidence: [...input.evidence],
            ...(input.parentRecordId !== undefined
              ? { parent_record_id: input.parentRecordId }
              : {}),
            ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
            ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
            ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
            ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
          });

          // A no-go at the depth cap leaves no spoke to run, so the loop must escalate.
          // Both events share one append, so the verdict never lands without its escalation.
          const mustEscalate =
            input.status === "no-go" && input.depth >= loop.maxDepth && !loop.escalated;
          const escalationId = newKiokuId("R");
          const escalateEvent = mustEscalate
            ? makeKiokuEvent<SirkeEscalateEvent>("sirke.escalate", scope, {
                id: escalationId,
                sirke_id: loop.sirkeId,
                depth: input.depth,
                author: input.author.trim(),
                summary: `Auto-escalated after a no-go verdict at depth ${input.depth} (maxDepth=${loop.maxDepth}).`,
                evidence: [...input.evidence],
                parent_record_id: recordId,
              })
            : null;

          const next = yield* append(
            escalateEvent === null ? [verdictEvent] : [verdictEvent, escalateEvent],
          );
          const record = yield* recordAfterAppend(next, recordId, "sirke.verdict", "verdict");
          const escalation =
            escalateEvent === null
              ? null
              : yield* recordAfterAppend(next, escalationId, "sirke.verdict", "escalation");
          return { record, escalation };
        }),
      )
      .pipe(
        Effect.tap(({ escalation }) =>
          escalation === null ? Effect.void : PubSub.publish(escalationPubSub, escalation),
        ),
        Effect.map(({ record }) => record),
      );

  const spoke: SirkeEngineService["Service"]["spoke"] = (input) =>
    memory.transact("sirke.spoke", ({ state, append }) =>
      Effect.gen(function* () {
        const loop = yield* requireLoopIn(state, input.sirkeId, "sirke.spoke");
        const kind = input.kind ?? "spoke";

        if (!isValidDepth(input.depth)) {
          return yield* invariant(
            "sirke.spoke",
            loop.sirkeId,
            "Spoke depth must be an integer between 0 and 3.",
          );
        }

        // Depth cap: block new spokes at depth >= maxDepth (default 3). The loop must escalate.
        if (kind === "spoke" && input.depth >= loop.maxDepth) {
          return yield* invariant(
            "sirke.spoke",
            loop.sirkeId,
            `New spokes are blocked at depth ${input.depth} (maxDepth=${loop.maxDepth}); escalate instead.`,
          );
        }

        // Distinct orthogonal axes A..F per (sirkeId, depth).
        if (input.axis !== "") {
          const usedAxes = loop.axesUsedByDepth[String(input.depth)] ?? [];
          if (usedAxes.includes(input.axis)) {
            return yield* invariant(
              "sirke.spoke",
              loop.sirkeId,
              `Axis ${input.axis} is already used at depth ${input.depth} in this Sirke loop.`,
            );
          }
        }

        if (kind === "spoke" && loop.spokes.length >= loop.budget) {
          return yield* invariant(
            "sirke.spoke",
            loop.sirkeId,
            `Spoke budget exhausted (${loop.spokes.length}/${loop.budget}).`,
          );
        }

        const recordId = newKiokuId("R");
        const branch = input.branch?.trim();
        const event = makeKiokuEvent<SirkeSpokeEvent>(
          "sirke.spoke",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account ? normalizeKiokuAccount(input.account) : loop.account,
            repo: input.repo?.trim() || loop.repo,
          },
          {
            id: recordId,
            sirke_id: loop.sirkeId,
            depth: input.depth,
            axis: input.axis,
            status: input.status,
            author: input.author.trim(),
            summary: input.summary,
            ...(input.kind !== undefined ? { kind: input.kind } : {}),
            ...(input.parentRecordId !== undefined
              ? { parent_record_id: input.parentRecordId }
              : {}),
            ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
            ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
            ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
            ...(input.findings !== undefined ? { findings: [...input.findings] } : {}),
            ...(input.evidence !== undefined ? { evidence: [...input.evidence] } : {}),
            ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
          },
        );
        // Python kioku rejects `branch` and `thread_id` on events, so both live in the local overlay.
        const meta: ReadonlyArray<KiokuMetaLine> =
          branch !== undefined || input.threadId !== undefined
            ? [
                {
                  v: 1,
                  kind: "sirke_record",
                  id: recordId,
                  ...(branch !== undefined ? { branch } : {}),
                  ...(input.threadId !== undefined ? { thread_id: input.threadId } : {}),
                },
              ]
            : [];

        const next = yield* append([event], { meta });
        return yield* recordAfterAppend(next, recordId, "sirke.spoke", "spoke");
      }),
    );

  const compare: SirkeEngineService["Service"]["compare"] = (input) =>
    memory.transact("sirke.compare", ({ state, append }) =>
      Effect.gen(function* () {
        const loop = yield* requireLoopIn(state, input.sirkeId, "sirke.compare");
        yield* requireNonBlankEvidence(input.evidence, "sirke.compare", loop.sirkeId);
        if (!isValidDepth(input.depth) || input.depth > loop.maxDepth) {
          return yield* invariant(
            "sirke.compare",
            loop.sirkeId,
            `Compare depth ${input.depth} exceeds allowed range 0..${loop.maxDepth}.`,
          );
        }

        const recordId = newKiokuId("R");
        const event = makeKiokuEvent<SirkeCompareEvent>(
          "sirke.compare",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account ? normalizeKiokuAccount(input.account) : loop.account,
            repo: input.repo?.trim() || loop.repo,
          },
          {
            id: recordId,
            sirke_id: loop.sirkeId,
            depth: input.depth,
            author: input.author.trim(),
            summary: input.summary,
            evidence: [...input.evidence],
            scores: { ...input.scores },
            ...(input.parentRecordId !== undefined
              ? { parent_record_id: input.parentRecordId }
              : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.findings !== undefined ? { findings: [...input.findings] } : {}),
            ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
            ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
            ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
            ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
          },
        );

        const next = yield* append([event]);
        return yield* recordAfterAppend(next, recordId, "sirke.compare", "comparison");
      }),
    );

  const decide: SirkeEngineService["Service"]["decide"] = (input) =>
    memory.transact("sirke.decide", ({ state, append }) =>
      Effect.gen(function* () {
        const loop = yield* requireLoopIn(state, input.sirkeId, "sirke.decide");
        yield* requireNonBlankEvidence(input.evidence, "sirke.decide", loop.sirkeId);
        if (!isValidDepth(input.depth) || input.depth > loop.maxDepth) {
          return yield* invariant(
            "sirke.decide",
            loop.sirkeId,
            `Decision depth ${input.depth} exceeds allowed range 0..${loop.maxDepth}.`,
          );
        }
        if (input.winnerRecordId !== undefined) {
          const winner = state.sirkeRecords.get(input.winnerRecordId);
          if (!winner || winner.sirkeId !== loop.sirkeId) {
            return yield* new KiokuMemoryError({
              code: "not_found",
              operation: "sirke.decide",
              entityId: input.winnerRecordId,
              reason: "Winner record does not exist in this Sirke loop.",
            });
          }
        }

        const recordId = newKiokuId("R");
        const event = makeKiokuEvent<SirkeDecideEvent>(
          "sirke.decide",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account ? normalizeKiokuAccount(input.account) : loop.account,
            repo: input.repo?.trim() || loop.repo,
          },
          {
            id: recordId,
            sirke_id: loop.sirkeId,
            depth: input.depth,
            status: input.status,
            author: input.author.trim(),
            summary: input.summary,
            evidence: [...input.evidence],
            ...(input.parentRecordId !== undefined
              ? { parent_record_id: input.parentRecordId }
              : {}),
            ...(input.winnerRecordId !== undefined
              ? { winner_record_id: input.winnerRecordId }
              : {}),
            ...(input.scores !== undefined ? { scores: { ...input.scores } } : {}),
            ...(input.findings !== undefined ? { findings: [...input.findings] } : {}),
            ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
            ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
            ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
            ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
          },
        );

        const next = yield* append([event]);
        return yield* recordAfterAppend(next, recordId, "sirke.decide", "decision");
      }),
    );

  const escalate: SirkeEngineService["Service"]["escalate"] = (input) =>
    memory
      .transact("sirke.escalate", ({ state, append }) =>
        Effect.gen(function* () {
          const loop = yield* requireLoopIn(state, input.sirkeId, "sirke.escalate");
          yield* requireNonBlankEvidence(input.evidence, "sirke.escalate", loop.sirkeId);
          if (!isValidDepth(input.depth)) {
            return yield* invariant(
              "sirke.escalate",
              loop.sirkeId,
              "Escalation depth must be an integer between 0 and 3.",
            );
          }
          if (input.bestRecordId !== undefined) {
            const best = state.sirkeRecords.get(input.bestRecordId);
            if (!best || best.sirkeId !== loop.sirkeId) {
              return yield* new KiokuMemoryError({
                code: "not_found",
                operation: "sirke.escalate",
                entityId: input.bestRecordId,
                reason: "Best candidate record does not exist in this Sirke loop.",
              });
            }
          }

          const recordId = newKiokuId("R");
          const event = makeKiokuEvent<SirkeEscalateEvent>(
            "sirke.escalate",
            {
              actor: input.actor?.trim() || defaultKiokuActor(),
              account: input.account ? normalizeKiokuAccount(input.account) : loop.account,
              repo: input.repo?.trim() || loop.repo,
            },
            {
              id: recordId,
              sirke_id: loop.sirkeId,
              depth: input.depth,
              author: input.author.trim(),
              summary: input.summary,
              evidence: [...input.evidence],
              ...(input.parentRecordId !== undefined
                ? { parent_record_id: input.parentRecordId }
                : {}),
              ...(input.status !== undefined ? { status: input.status } : {}),
              ...(input.bestRecordId !== undefined ? { best_record_id: input.bestRecordId } : {}),
              ...(input.findings !== undefined ? { findings: [...input.findings] } : {}),
              ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
              ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
              ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
              ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
            },
          );

          const next = yield* append([event]);
          return yield* recordAfterAppend(next, recordId, "sirke.escalate", "escalation");
        }),
      )
      .pipe(Effect.tap((record) => PubSub.publish(escalationPubSub, record)));

  const list: SirkeEngineService["Service"]["list"] = Effect.fn("SirkeEngineService.list")(
    function* (input = {}) {
      const loaded = yield* memory.loadFoldedState();
      if (loaded === null) return { loops: [] } satisfies MemorySirkeListResult;
      const loops = [...loaded.state.sirkeLoops.values()]
        .filter((loop) => {
          if (input.account !== undefined && loop.account !== input.account) return false;
          if (input.repo !== undefined && loop.repo !== input.repo && loop.repo !== GLOBAL_REPO) {
            return false;
          }
          if (input.status !== undefined && loop.status !== input.status) return false;
          if (input.threadId !== undefined && loop.threadId !== input.threadId) return false;
          return true;
        })
        .toSorted(
          (a, b) => b.updated.localeCompare(a.updated) || a.sirkeId.localeCompare(b.sirkeId),
        );
      return { loops } satisfies MemorySirkeListResult;
    },
  );

  const get: SirkeEngineService["Service"]["get"] = Effect.fn("SirkeEngineService.get")(
    function* (input) {
      const loaded = yield* memory.loadFoldedState();
      if (loaded === null) {
        return yield* new KiokuMemoryError({
          code: "not_configured",
          operation: "sirke.get",
          reason: "Kioku memory is turned off.",
        });
      }
      const loop = yield* requireLoopIn(loaded.state, input.sirkeId, "sirke.get");
      const records = [...loaded.state.sirkeRecords.values()]
        .filter((record) => record.sirkeId === loop.sirkeId)
        .toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
      return { loop, records } satisfies MemorySirkeGetResult;
    },
  );

  const assertBranchAllowedForPush: SirkeEngineService["Service"]["assertBranchAllowedForPush"] =
    Effect.fn("SirkeEngineService.assertBranchAllowedForPush")(function* (branch, repo) {
      const normalized = branch.trim();
      if (!normalized) {
        return yield* new KiokuMemoryError({
          code: "validation",
          operation: "assertBranchAllowedForPush",
          reason: "Branch name must not be blank.",
        });
      }

      const loaded = yield* memory.loadFoldedState().pipe(
        Effect.catchTags({
          KiokuMemoryError: (error) =>
            error.code === "not_configured" ? Effect.succeed(null) : Effect.fail(error),
        }),
      );
      if (loaded === null) return;

      for (const loop of loaded.state.sirkeLoops.values()) {
        if (loop.status === "closed") continue;
        if (repo !== undefined && loop.repo !== repo && loop.repo !== GLOBAL_REPO) continue;
        for (const spokeItem of loop.spokes) {
          if (spokeItem.branch !== normalized) continue;
          const isWinner =
            spokeItem.status === "winner" ||
            spokeItem.status === "merged-in" ||
            loop.winnerRecordId === spokeItem.id;
          if (!isWinner) {
            return yield* invariant(
              "assertBranchAllowedForPush",
              loop.sirkeId,
              `Branch '${normalized}' belongs to non-winner Sirke spoke '${spokeItem.id}' and cannot be pushed directly.`,
            );
          }
        }
      }
    });

  return SirkeEngineService.of({
    open,
    verdict,
    spoke,
    compare,
    decide,
    escalate,
    list,
    get,
    assertBranchAllowedForPush,
    get escalationEvents() {
      return Stream.fromPubSub(escalationPubSub);
    },
  });
});

export const layer = Layer.effect(SirkeEngineService, make);
