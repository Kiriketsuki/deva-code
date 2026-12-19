import {
  OrchestratorMcpFailure,
  type MemorySirkeGetResult,
  type MemorySirkeListResult,
} from "@deva/contracts";
import * as Effect from "effect/Effect";

import type { KiokuMemoryError } from "../../../memory/KiokuMemoryError.ts";
import * as KiokuMemoryService from "../../../memory/KiokuMemoryService.ts";
import * as SirkeEngineService from "../../../memory/SirkeEngineService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MemoryToolkit } from "./tools.ts";

const linkedCallers = { refused: "change this environment's Kioku memory" } as const;

// Tools are hidden while Kioku memory is off; a call that still arrives is refused here too.
const kiokuMemoryOn = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) =>
    scope.kiokuMemoryEnabled === true
      ? Effect.void
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Kioku memory is off on this machine. The user can turn it on in Settings → Memory.",
          }),
        ),
  ),
);

const toFailure = (error: KiokuMemoryError): OrchestratorMcpFailure => {
  switch (error.code) {
    case "not_configured":
    case "validation":
    case "gate_refused":
    case "not_found":
    case "sirke_invariant":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: error.message,
      });
    case "lock_busy":
    case "storage":
    case "git":
      return new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: error.message,
      });
  }
};

const withMemory = <A>(
  run: (
    memory: KiokuMemoryService.KiokuMemoryService["Service"],
  ) => Effect.Effect<A, KiokuMemoryError>,
) =>
  kiokuMemoryOn.pipe(
    Effect.andThen(KiokuMemoryService.KiokuMemoryService),
    Effect.flatMap((memory) => run(memory).pipe(Effect.mapError(toFailure))),
  );

const withSirke = <A>(
  run: (
    sirke: SirkeEngineService.SirkeEngineService["Service"],
  ) => Effect.Effect<A, KiokuMemoryError>,
) =>
  kiokuMemoryOn.pipe(
    Effect.andThen(SirkeEngineService.SirkeEngineService),
    Effect.flatMap((sirke) => run(sirke).pipe(Effect.mapError(toFailure))),
  );

export const layer = McpToolAccess.toLayer(MemoryToolkit, {
  deva_fact_add: McpToolAccess.writes(
    (input) =>
      withMemory((memory) => memory.upsertFact(input)).pipe(Effect.map((fact) => ({ fact }))),
    { linkedCallers },
  ),
  deva_fact_update: McpToolAccess.writes(
    (input) =>
      withMemory((memory) => memory.upsertFact(input)).pipe(Effect.map((fact) => ({ fact }))),
    { linkedCallers },
  ),
  deva_fact_search: McpToolAccess.reads((input) =>
    withMemory((memory) => memory.searchFacts(input)).pipe(Effect.map((facts) => ({ facts }))),
  ),
  deva_fact_list: McpToolAccess.reads((input) =>
    withMemory((memory) => memory.listFacts(input)).pipe(Effect.map((facts) => ({ facts }))),
  ),
  deva_fact_retire: McpToolAccess.writes(
    (input) =>
      withMemory((memory) => memory.retireFact(input)).pipe(Effect.map((fact) => ({ fact }))),
    { linkedCallers },
  ),
  deva_fact_link: McpToolAccess.writes(
    (input) =>
      withMemory((memory) => memory.linkFacts(input)).pipe(Effect.map((link) => ({ link }))),
    { linkedCallers },
  ),
  deva_fact_unlink: McpToolAccess.writes(
    (input) => withMemory((memory) => memory.unlinkFacts(input)),
    { linkedCallers },
  ),
  deva_sim_search: McpToolAccess.reads((input) =>
    withMemory((memory) => memory.searchProblems(input)).pipe(
      Effect.map((problems) => ({ problems })),
    ),
  ),
  deva_sim_cite: McpToolAccess.writes(
    (input) =>
      withMemory((memory) => memory.citeProblem(input)).pipe(
        Effect.map((problem) => ({ problem })),
      ),
    { linkedCallers },
  ),
  deva_sim_predict: McpToolAccess.writes(
    (input) =>
      withMemory((memory) => memory.predictAttempt(input)).pipe(
        Effect.map((attempt) => ({ attempt })),
      ),
    { linkedCallers },
  ),
  deva_sim_observe: McpToolAccess.writes(
    (input) =>
      withMemory((memory) => memory.observeAttempt(input)).pipe(
        Effect.map((attempt) => ({ attempt })),
      ),
    { linkedCallers },
  ),
  deva_sim_pending: McpToolAccess.reads((input) =>
    withMemory((memory) => memory.listPendingAttempts(input)).pipe(
      Effect.map((attempts) => ({ attempts })),
    ),
  ),
  deva_sim_merge: McpToolAccess.writes(
    (input) =>
      withMemory((memory) => memory.mergeProblems(input)).pipe(
        Effect.map((problem) => ({ problem })),
      ),
    { linkedCallers },
  ),
  deva_sirke_open: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        yield* kiokuMemoryOn;
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const sirke = yield* SirkeEngineService.SirkeEngineService;
        const loop = yield* sirke
          .open({
            ...input,
            ...(input.threadId === undefined && scope.thread?.threadId !== undefined
              ? { threadId: scope.thread.threadId }
              : {}),
          })
          .pipe(Effect.mapError(toFailure));
        return { loop };
      }),
    { linkedCallers },
  ),
  deva_sirke_verdict: McpToolAccess.writes(
    (input) =>
      withSirke((sirke) => sirke.verdict(input)).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_spoke: McpToolAccess.writes(
    (input) => withSirke((sirke) => sirke.spoke(input)).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_compare: McpToolAccess.writes(
    (input) =>
      withSirke((sirke) => sirke.compare(input)).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_decide: McpToolAccess.writes(
    (input) => withSirke((sirke) => sirke.decide(input)).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_escalate: McpToolAccess.writes(
    (input) =>
      withSirke((sirke) => sirke.escalate(input)).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_status: McpToolAccess.reads(({ sirkeId, account, repo, status, threadId }) =>
    withSirke<MemorySirkeGetResult | MemorySirkeListResult>((sirke) =>
      sirkeId !== undefined
        ? sirke.get({ sirkeId })
        : sirke.list({
            ...(account !== undefined ? { account } : {}),
            ...(repo !== undefined ? { repo } : {}),
            ...(status !== undefined ? { status } : {}),
            ...(threadId !== undefined ? { threadId } : {}),
          }),
    ),
  ),
});
