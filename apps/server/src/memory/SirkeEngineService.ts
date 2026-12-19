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
    readonly assertBranchAllowedForPush: (branch: string) => Effect.Effect<void, KiokuMemoryError>;
    readonly escalationEvents: Stream.Stream<SirkeRecord>;
  }
>()("deva/memory/SirkeEngineService") {}

function isValidDepth(depth: number): depth is SirkeDepth {
  return Number.isInteger(depth) && depth >= 0 && depth <= 3;
}

const make = Effect.gen(function* () {
  const memory = yield* KiokuMemoryService.KiokuMemoryService;
  const escalationPubSub = yield* PubSub.unbounded<SirkeRecord>();

  const requireLoop = Effect.fn("SirkeEngineService.requireLoop")(function* (
    sirkeId: string,
    operation: string,
  ) {
    const { state } = yield* memory.loadFoldedState();
    const loop = state.sirkeLoops.get(sirkeId);
    if (!loop) {
      return yield* new KiokuMemoryError({
        code: "not_found",
        operation,
        entityId: sirkeId,
        reason: "Sirke loop was not found.",
      });
    }
    return { state, loop };
  });

  const requireNonBlankEvidence = Effect.fn("SirkeEngineService.requireNonBlankEvidence")(
    function* (evidence: ReadonlyArray<string>, operation: string, sirkeId: string) {
      if (!hasValidEvidenceList(evidence)) {
        return yield* new KiokuMemoryError({
          code: "sirke_invariant",
          operation,
          entityId: sirkeId,
          reason: "Evidence must be a non-empty list of non-blank entries.",
        });
      }
    },
  );

  const open: SirkeEngineService["Service"]["open"] = Effect.fn("SirkeEngineService.open")(
    function* (input) {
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
        return yield* new KiokuMemoryError({
          code: "sirke_invariant",
          operation: "sirke.open",
          reason: "Sirke maxDepth must be an integer between 0 and 3.",
        });
      }
      const budget = input.budget ?? DEFAULT_BUDGET;
      if (!Number.isInteger(budget) || budget < 1) {
        return yield* new KiokuMemoryError({
          code: "sirke_invariant",
          operation: "sirke.open",
          reason: "Sirke spoke budget must be an integer >= 1.",
        });
      }

      const sirkeId = newKiokuId("S");
      const account = normalizeKiokuAccount(input.account);
      const repo = input.repo?.trim() || GLOBAL_REPO;
      const actor = input.actor?.trim() || defaultKiokuActor();

      const event = makeKiokuEvent<SirkeOpenEvent>(
        "sirke.open",
        { actor, account, repo },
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
          ...(input.threadId !== undefined ? { thread_id: input.threadId } : {}),
        },
      );

      const state = yield* memory.appendEvents([event]);
      const loop = state.sirkeLoops.get(sirkeId);
      if (!loop) {
        return yield* new KiokuMemoryError({
          code: "storage",
          operation: "sirke.open",
          entityId: sirkeId,
          reason: "Sirke loop did not materialize after append.",
        });
      }
      return loop;
    },
  );

  const verdict: SirkeEngineService["Service"]["verdict"] = Effect.fn("SirkeEngineService.verdict")(
    function* (input) {
      const { loop } = yield* requireLoop(input.sirkeId, "sirke.verdict");
      yield* requireNonBlankEvidence(input.evidence, "sirke.verdict", loop.sirkeId);
      if (!isValidDepth(input.depth) || input.depth > loop.maxDepth) {
        return yield* new KiokuMemoryError({
          code: "sirke_invariant",
          operation: "sirke.verdict",
          entityId: loop.sirkeId,
          reason: `Verdict depth ${input.depth} exceeds allowed range 0..${loop.maxDepth}.`,
        });
      }

      const recordId = newKiokuId("R");
      const event = makeKiokuEvent<SirkeVerdictEvent>(
        "sirke.verdict",
        {
          actor: input.actor?.trim() || defaultKiokuActor(),
          account: input.account ? normalizeKiokuAccount(input.account) : loop.account,
          repo: input.repo?.trim() || loop.repo,
        },
        {
          id: recordId,
          sirke_id: loop.sirkeId,
          status: input.status,
          depth: input.depth,
          author: input.author.trim(),
          summary: input.summary,
          findings: [...input.findings],
          evidence: [...input.evidence],
          ...(input.parentRecordId !== undefined ? { parent_record_id: input.parentRecordId } : {}),
          ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
          ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
          ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
          ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
        },
      );

      const state = yield* memory.appendEvents([event]);
      const record = state.sirkeRecords.get(recordId);
      if (!record) {
        return yield* new KiokuMemoryError({
          code: "storage",
          operation: "sirke.verdict",
          entityId: recordId,
          reason: "Sirke verdict record did not materialize after append.",
        });
      }
      return record;
    },
  );

  const spoke: SirkeEngineService["Service"]["spoke"] = Effect.fn("SirkeEngineService.spoke")(
    function* (input) {
      const { loop } = yield* requireLoop(input.sirkeId, "sirke.spoke");
      const kind = input.kind ?? "spoke";

      if (!isValidDepth(input.depth)) {
        return yield* new KiokuMemoryError({
          code: "sirke_invariant",
          operation: "sirke.spoke",
          entityId: loop.sirkeId,
          reason: "Spoke depth must be an integer between 0 and 3.",
        });
      }

      // Depth cap: block new spokes at depth >= maxDepth (default 3); depth 3 must escalate.
      if (kind === "spoke" && input.depth >= loop.maxDepth) {
        return yield* new KiokuMemoryError({
          code: "sirke_invariant",
          operation: "sirke.spoke",
          entityId: loop.sirkeId,
          reason: `New spokes are blocked at depth ${input.depth} (maxDepth=${loop.maxDepth}); escalate instead.`,
        });
      }

      // Distinct orthogonal axes A..F per (sirkeId, depth).
      if (input.axis !== "") {
        const usedAxes = loop.axesUsedByDepth[String(input.depth)] ?? [];
        if (usedAxes.includes(input.axis)) {
          return yield* new KiokuMemoryError({
            code: "sirke_invariant",
            operation: "sirke.spoke",
            entityId: loop.sirkeId,
            reason: `Axis ${input.axis} is already used at depth ${input.depth} in this Sirke loop.`,
          });
        }
      }

      // Spoke budget cap per loop.
      if (kind === "spoke" && loop.spokes.length >= loop.budget) {
        return yield* new KiokuMemoryError({
          code: "sirke_invariant",
          operation: "sirke.spoke",
          entityId: loop.sirkeId,
          reason: `Spoke budget exhausted (${loop.spokes.length}/${loop.budget}).`,
        });
      }

      const recordId = newKiokuId("R");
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
          ...(input.parentRecordId !== undefined ? { parent_record_id: input.parentRecordId } : {}),
          ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
          ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
          ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
          ...(input.findings !== undefined ? { findings: [...input.findings] } : {}),
          ...(input.evidence !== undefined ? { evidence: [...input.evidence] } : {}),
          ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
          ...(input.branch !== undefined ? { branch: input.branch.trim() } : {}),
          ...(input.threadId !== undefined ? { thread_id: input.threadId } : {}),
        },
      );

      const state = yield* memory.appendEvents([event]);
      const record = state.sirkeRecords.get(recordId);
      if (!record) {
        return yield* new KiokuMemoryError({
          code: "storage",
          operation: "sirke.spoke",
          entityId: recordId,
          reason: "Sirke spoke record did not materialize after append.",
        });
      }
      return record;
    },
  );

  const compare: SirkeEngineService["Service"]["compare"] = Effect.fn("SirkeEngineService.compare")(
    function* (input) {
      const { loop } = yield* requireLoop(input.sirkeId, "sirke.compare");
      yield* requireNonBlankEvidence(input.evidence, "sirke.compare", loop.sirkeId);
      if (!isValidDepth(input.depth) || input.depth > loop.maxDepth) {
        return yield* new KiokuMemoryError({
          code: "sirke_invariant",
          operation: "sirke.compare",
          entityId: loop.sirkeId,
          reason: `Compare depth ${input.depth} exceeds allowed range 0..${loop.maxDepth}.`,
        });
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
          ...(input.parentRecordId !== undefined ? { parent_record_id: input.parentRecordId } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.findings !== undefined ? { findings: [...input.findings] } : {}),
          ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
          ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
          ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
          ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
        },
      );

      const state = yield* memory.appendEvents([event]);
      const record = state.sirkeRecords.get(recordId);
      if (!record) {
        return yield* new KiokuMemoryError({
          code: "storage",
          operation: "sirke.compare",
          entityId: recordId,
          reason: "Sirke comparison record did not materialize after append.",
        });
      }
      return record;
    },
  );

  const decide: SirkeEngineService["Service"]["decide"] = Effect.fn("SirkeEngineService.decide")(
    function* (input) {
      const { state: currentState, loop } = yield* requireLoop(input.sirkeId, "sirke.decide");
      yield* requireNonBlankEvidence(input.evidence, "sirke.decide", loop.sirkeId);
      if (!isValidDepth(input.depth) || input.depth > loop.maxDepth) {
        return yield* new KiokuMemoryError({
          code: "sirke_invariant",
          operation: "sirke.decide",
          entityId: loop.sirkeId,
          reason: `Decision depth ${input.depth} exceeds allowed range 0..${loop.maxDepth}.`,
        });
      }
      if (input.winnerRecordId !== undefined) {
        const winner = currentState.sirkeRecords.get(input.winnerRecordId);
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
          ...(input.parentRecordId !== undefined ? { parent_record_id: input.parentRecordId } : {}),
          ...(input.winnerRecordId !== undefined ? { winner_record_id: input.winnerRecordId } : {}),
          ...(input.scores !== undefined ? { scores: { ...input.scores } } : {}),
          ...(input.findings !== undefined ? { findings: [...input.findings] } : {}),
          ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
          ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
          ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
          ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
        },
      );

      const state = yield* memory.appendEvents([event]);
      const record = state.sirkeRecords.get(recordId);
      if (!record) {
        return yield* new KiokuMemoryError({
          code: "storage",
          operation: "sirke.decide",
          entityId: recordId,
          reason: "Sirke decision record did not materialize after append.",
        });
      }
      return record;
    },
  );

  const escalate: SirkeEngineService["Service"]["escalate"] = Effect.fn(
    "SirkeEngineService.escalate",
  )(function* (input) {
    const { state: currentState, loop } = yield* requireLoop(input.sirkeId, "sirke.escalate");
    yield* requireNonBlankEvidence(input.evidence, "sirke.escalate", loop.sirkeId);
    if (!isValidDepth(input.depth)) {
      return yield* new KiokuMemoryError({
        code: "sirke_invariant",
        operation: "sirke.escalate",
        entityId: loop.sirkeId,
        reason: "Escalation depth must be an integer between 0 and 3.",
      });
    }
    if (input.bestRecordId !== undefined) {
      const best = currentState.sirkeRecords.get(input.bestRecordId);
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
        ...(input.parentRecordId !== undefined ? { parent_record_id: input.parentRecordId } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.bestRecordId !== undefined ? { best_record_id: input.bestRecordId } : {}),
        ...(input.findings !== undefined ? { findings: [...input.findings] } : {}),
        ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
        ...(input.problemId !== undefined ? { problem_id: input.problemId } : {}),
        ...(input.attemptId !== undefined ? { attempt_id: input.attemptId } : {}),
        ...(input.legacyId !== undefined ? { legacy_id: input.legacyId } : {}),
      },
    );

    const state = yield* memory.appendEvents([event]);
    const record = state.sirkeRecords.get(recordId);
    if (!record) {
      return yield* new KiokuMemoryError({
        code: "storage",
        operation: "sirke.escalate",
        entityId: recordId,
        reason: "Sirke escalation record did not materialize after append.",
      });
    }
    yield* PubSub.publish(escalationPubSub, record);
    return record;
  });

  const list: SirkeEngineService["Service"]["list"] = Effect.fn("SirkeEngineService.list")(
    function* (input = {}) {
      const { state } = yield* memory.loadFoldedState();
      const loops = [...state.sirkeLoops.values()]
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
      const { state, loop } = yield* requireLoop(input.sirkeId, "sirke.get");
      const records = [...state.sirkeRecords.values()]
        .filter((record) => record.sirkeId === loop.sirkeId)
        .toSorted((a, b) => a.at.localeCompare(b.at) || a.eid.localeCompare(b.eid));
      return { loop, records } satisfies MemorySirkeGetResult;
    },
  );

  const assertBranchAllowedForPush: SirkeEngineService["Service"]["assertBranchAllowedForPush"] =
    Effect.fn("SirkeEngineService.assertBranchAllowedForPush")(function* (branch) {
      const normalized = branch.trim();
      if (!normalized) return;

      const loaded = yield* memory.loadFoldedState().pipe(
        Effect.catchTags({
          KiokuMemoryError: (error) =>
            error.code === "not_configured" ? Effect.succeed(null) : Effect.fail(error),
        }),
      );
      if (loaded === null) return;

      for (const loop of loaded.state.sirkeLoops.values()) {
        for (const spokeItem of loop.spokes) {
          if (spokeItem.branch !== normalized) continue;
          const isWinner =
            spokeItem.status === "winner" ||
            spokeItem.status === "merged-in" ||
            loop.winnerRecordId === spokeItem.id;
          if (!isWinner) {
            return yield* new KiokuMemoryError({
              code: "sirke_invariant",
              operation: "assertBranchAllowedForPush",
              entityId: loop.sirkeId,
              reason: `Branch '${normalized}' belongs to non-winner Sirke spoke '${spokeItem.id}' and cannot be pushed directly.`,
            });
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
