import {
  OrchestratorMcpFailure,
  type KiokuFactEdgeType,
  type MemorySirkeGetResult,
  type MemorySirkeListResult,
  type SirkeStatus,
} from "@deva/contracts";
import * as Effect from "effect/Effect";

import type { KiokuMemoryError } from "../../../memory/KiokuMemoryError.ts";
import * as KiokuMemoryService from "../../../memory/KiokuMemoryService.ts";
import * as SirkeEngineService from "../../../memory/SirkeEngineService.ts";
import { factLinkKey } from "../../../memory/kiokuFold.ts";
import { resolveProblemAlias, type FoldedKiokuState } from "../../../memory/kiokuState.ts";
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

interface ScopeArguments {
  readonly account?: string | undefined;
  readonly repo?: string | undefined;
}

const noAccount = new OrchestratorMcpFailure({
  code: "invalid_request",
  message:
    "No Kioku account resolves for this session. Pass account, or add an account rule for this checkout.",
});

/**
 * The calling thread's own scope, or `null` when no account resolves.
 * An explicit `account` argument wins. The account and the repo default independently, so the
 * repo still comes from the caller's checkout unless `repo` is passed.
 */
const callerScope = Effect.fn("MemoryHandlers.callerScope")(function* (args: ScopeArguments) {
  const invocation = yield* McpInvocationContext.McpInvocationContext;
  const memory = yield* KiokuMemoryService.KiokuMemoryService;
  const session = invocation.kiokuSession;
  return yield* memory
    .resolveSessionScope({
      account: args.account,
      repo: args.repo,
      envAccount: session?.envAccount ?? null,
      configDir: session?.configDir ?? null,
      cwd: session?.cwd ?? null,
    })
    .pipe(Effect.mapError(toFailure));
});

const applyScope = <I extends ScopeArguments>(
  input: I,
  scope: KiokuMemoryService.KiokuSessionScope,
): I => ({
  ...input,
  account: scope.account,
  ...(scope.repo === undefined ? {} : { repo: scope.repo }),
});

/** A write that creates a record needs an account. It never falls back to the server default. */
const withCallerScope = <I extends ScopeArguments, A, R>(
  input: I,
  run: (scoped: I) => Effect.Effect<A, OrchestratorMcpFailure, R>,
) =>
  kiokuMemoryOn.pipe(
    Effect.andThen(callerScope(input)),
    Effect.flatMap((scope) =>
      scope === null ? Effect.fail(noAccount) : run(applyScope(input, scope)),
    ),
  );

/**
 * A read lists the calling thread's own account and repo. `allScopes` opts out.
 * With no resolved account the read returns `empty`, so it never searches every account.
 */
const withReadScope = <
  I extends ScopeArguments & { readonly allScopes?: boolean | undefined },
  A,
  R,
>(
  input: I,
  empty: A,
  run: (scoped: I) => Effect.Effect<A, OrchestratorMcpFailure, R>,
) =>
  kiokuMemoryOn.pipe(
    Effect.andThen(input.allScopes === true ? Effect.succeed(null) : callerScope(input)),
    Effect.flatMap((scope) => {
      if (input.allScopes === true) return run(input);
      return scope === null ? Effect.succeed(empty) : run(applyScope(input, scope));
    }),
  );

const foreignRecord = (kind: string, id: string) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `${kind} ${id} belongs to another Kioku account than this session.`,
  });

/**
 * Blocks accidental cross-account writes by id (an explicit `account` still wins per `scope.py`).
 * Missing ids pass through so the service reports its own `not_found`.
 */
const withOwnedRecords = <A, R>(
  args: ScopeArguments,
  owned: (state: FoldedKiokuState) => ReadonlyArray<{
    readonly kind: string;
    readonly id: string;
    readonly account: string | undefined;
  }>,
  run:
    | Effect.Effect<A, OrchestratorMcpFailure, R>
    | ((
        scope: KiokuMemoryService.KiokuSessionScope,
      ) => Effect.Effect<A, OrchestratorMcpFailure, R>),
) =>
  kiokuMemoryOn.pipe(
    Effect.andThen(callerScope(args)),
    Effect.flatMap((scope) =>
      scope === null
        ? Effect.fail(noAccount)
        : KiokuMemoryService.KiokuMemoryService.pipe(
            Effect.flatMap((memory) => memory.loadFoldedState()),
            Effect.mapError(toFailure),
            Effect.flatMap((loaded) => {
              const foreign = (loaded === null ? [] : owned(loaded.state)).find(
                (record) => record.account !== undefined && record.account !== scope.account,
              );
              return foreign === undefined
                ? typeof run === "function"
                  ? run(scope)
                  : run
                : Effect.fail(foreignRecord(foreign.kind, foreign.id));
            }),
          ),
    ),
  );

const factOwner = (state: FoldedKiokuState, id: string) => {
  const trimmed = id.trim();
  return {
    kind: "Fact",
    id: trimmed,
    account: state.facts.get(trimmed)?.account,
  };
};

const problemOwner = (state: FoldedKiokuState, id: string) => {
  const trimmed = id.trim();
  const resolved = resolveProblemAlias(state.aliases, trimmed);
  return { kind: "Problem", id: trimmed, account: state.problems.get(resolved)?.account };
};

const nodeOwner = (state: FoldedKiokuState, id: string) => {
  const trimmed = id.trim();
  const fact = state.facts.get(trimmed);
  return fact !== undefined
    ? { kind: "Fact", id: trimmed, account: fact.account }
    : problemOwner(state, trimmed);
};

const linkOwner = (
  state: FoldedKiokuState,
  fromId: string,
  toId: string,
  edgeType: KiokuFactEdgeType,
) => {
  const trimmedFrom = fromId.trim();
  const trimmedTo = toId.trim();
  const resolvedFrom = state.facts.has(trimmedFrom)
    ? trimmedFrom
    : resolveProblemAlias(state.aliases, trimmedFrom);
  const resolvedTo = state.facts.has(trimmedTo)
    ? trimmedTo
    : resolveProblemAlias(state.aliases, trimmedTo);
  const link = state.factLinks.get(factLinkKey(resolvedFrom, resolvedTo, edgeType));
  return { kind: "Fact link", id: `${trimmedFrom}->${trimmedTo}`, account: link?.account };
};

const sirkeOwner = (state: FoldedKiokuState, id: string) => {
  const trimmed = id.trim();
  return {
    kind: "Sirke loop",
    id: trimmed,
    account: state.sirkeLoops.get(trimmed)?.account,
  };
};

const withSirkeOwner = <A, R>(sirkeId: string, run: Effect.Effect<A, OrchestratorMcpFailure, R>) =>
  withOwnedRecords({}, (state) => [sirkeOwner(state, sirkeId)], run);

const sirkeNotFound = (sirkeId: string) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `Sirke loop ${sirkeId} was not found in this session's account.`,
  });

interface SirkeStatusArguments extends ScopeArguments {
  readonly sirkeId?: string | undefined;
  readonly allScopes?: boolean | undefined;
  readonly status?: SirkeStatus | undefined;
  readonly threadId?: string | undefined;
}

/**
 * Lists the session's loops, or reads one by id. A loop read by id is checked against the
 * session account too, or its id would reach into another account.
 */
function sirkeStatus(
  input: SirkeStatusArguments,
): Effect.Effect<
  MemorySirkeGetResult | MemorySirkeListResult,
  OrchestratorMcpFailure,
  | McpInvocationContext.McpInvocationContext
  | KiokuMemoryService.KiokuMemoryService
  | SirkeEngineService.SirkeEngineService
> {
  const everyAccount = input.allScopes === true;
  return kiokuMemoryOn.pipe(
    Effect.andThen(everyAccount ? Effect.succeed(null) : callerScope(input)),
    Effect.flatMap((scope) => {
      if (!everyAccount && scope === null) {
        return input.sirkeId === undefined
          ? Effect.succeed<MemorySirkeGetResult | MemorySirkeListResult>({ loops: [] })
          : Effect.fail(sirkeNotFound(input.sirkeId));
      }
      const scoped = scope === null ? input : applyScope(input, scope);
      return withSirke<MemorySirkeGetResult | MemorySirkeListResult>((sirke) =>
        scoped.sirkeId !== undefined
          ? sirke.get({ sirkeId: scoped.sirkeId })
          : sirke.list({
              ...(scoped.account !== undefined ? { account: scoped.account } : {}),
              ...(scoped.repo !== undefined ? { repo: scoped.repo } : {}),
              ...(scoped.status !== undefined ? { status: scoped.status } : {}),
              ...(scoped.threadId !== undefined ? { threadId: scoped.threadId } : {}),
            }),
      ).pipe(
        Effect.filterOrFail(
          (result) => everyAccount || !("loop" in result) || result.loop.account === scope?.account,
          () => sirkeNotFound(scoped.sirkeId ?? ""),
        ),
      );
    }),
  );
}

export const layer = McpToolAccess.toLayer(MemoryToolkit, {
  deva_fact_add: McpToolAccess.writes(
    (input) =>
      withCallerScope(input, (scoped) => withMemory((memory) => memory.upsertFact(scoped))).pipe(
        Effect.map((fact) => ({ fact })),
      ),
    { linkedCallers },
  ),
  // An update keeps the scope of the fact it finds. A new id takes the session scope.
  deva_fact_update: McpToolAccess.writes(
    (input) =>
      withOwnedRecords(
        input,
        (state) => [factOwner(state, input.id)],
        (scope) =>
          withMemory((memory) =>
            memory.upsertFact(input, {
              account: scope.account,
              repo: scope.repo,
            }),
          ),
      ).pipe(Effect.map((fact) => ({ fact }))),
    { linkedCallers },
  ),
  deva_fact_search: McpToolAccess.reads((input) =>
    withReadScope(input, [], (scoped) => withMemory((memory) => memory.searchFacts(scoped))).pipe(
      Effect.map((facts) => ({ facts })),
    ),
  ),
  deva_fact_list: McpToolAccess.reads((input) =>
    withReadScope(input, [], (scoped) => withMemory((memory) => memory.listFacts(scoped))).pipe(
      Effect.map((facts) => ({ facts })),
    ),
  ),
  deva_fact_retire: McpToolAccess.writes(
    (input) =>
      withOwnedRecords(
        input,
        (state) => [factOwner(state, input.id)],
        withMemory((memory) => memory.retireFact(input)),
      ).pipe(Effect.map((fact) => ({ fact }))),
    { linkedCallers },
  ),
  deva_fact_link: McpToolAccess.writes(
    (input) =>
      withOwnedRecords(
        input,
        (state) => [nodeOwner(state, input.fromId), nodeOwner(state, input.toId)],
        withMemory((memory) => memory.linkFacts(input)),
      ).pipe(Effect.map((link) => ({ link }))),
    { linkedCallers },
  ),
  deva_fact_unlink: McpToolAccess.writes(
    (input) =>
      withOwnedRecords(
        input,
        (state) => [
          linkOwner(state, input.fromId, input.toId, input.edgeType),
          nodeOwner(state, input.fromId),
          nodeOwner(state, input.toId),
        ],
        (scope) => withMemory((memory) => memory.unlinkFacts(applyScope(input, scope))),
      ),
    { linkedCallers },
  ),
  deva_sim_search: McpToolAccess.reads((input) =>
    withReadScope(input, [], (scoped) =>
      withMemory((memory) => memory.searchProblems(scoped)),
    ).pipe(Effect.map((problems) => ({ problems }))),
  ),
  deva_sim_cite: McpToolAccess.writes(
    (input) =>
      withOwnedRecords(
        input,
        (state) => [problemOwner(state, input.problem)],
        (scope) => withMemory((memory) => memory.citeProblem(applyScope(input, scope))),
      ).pipe(Effect.map((problem) => ({ problem }))),
    { linkedCallers },
  ),
  deva_sim_predict: McpToolAccess.writes(
    (input) =>
      withOwnedRecords(
        input,
        (state) => [problemOwner(state, input.problem)],
        (scope) => withMemory((memory) => memory.predictAttempt(applyScope(input, scope))),
      ).pipe(Effect.map((attempt) => ({ attempt }))),
    { linkedCallers },
  ),
  deva_sim_observe: McpToolAccess.writes(
    (input) =>
      withOwnedRecords(
        input,
        (state) => {
          const trimmed = input.attempt.trim();
          return [
            {
              kind: "Attempt",
              id: trimmed,
              account: state.attempts.get(trimmed)?.account,
            },
          ];
        },
        withMemory((memory) => memory.observeAttempt(input)),
      ).pipe(Effect.map((attempt) => ({ attempt }))),
    { linkedCallers },
  ),
  deva_sim_pending: McpToolAccess.reads((input) =>
    withReadScope(input, [], (scoped) =>
      withMemory((memory) => memory.listPendingAttempts(scoped)),
    ).pipe(Effect.map((attempts) => ({ attempts }))),
  ),
  deva_sim_merge: McpToolAccess.writes(
    (input) =>
      withOwnedRecords(
        input,
        (state) => [problemOwner(state, input.from), problemOwner(state, input.into)],
        withMemory((memory) => memory.mergeProblems(input)),
      ).pipe(Effect.map((problem) => ({ problem }))),
    { linkedCallers },
  ),
  deva_sirke_open: McpToolAccess.writes(
    (input) =>
      withCallerScope(input, (scoped) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext.McpInvocationContext;
          const sirke = yield* SirkeEngineService.SirkeEngineService;
          const loop = yield* sirke
            .open({
              ...scoped,
              ...(scoped.threadId === undefined && invocation.thread?.threadId !== undefined
                ? { threadId: invocation.thread.threadId }
                : {}),
            })
            .pipe(Effect.mapError(toFailure));
          return { loop };
        }),
      ),
    { linkedCallers },
  ),
  deva_sirke_verdict: McpToolAccess.writes(
    (input) =>
      withSirkeOwner(
        input.sirkeId,
        withSirke((sirke) => sirke.verdict(input)),
      ).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_spoke: McpToolAccess.writes(
    (input) =>
      withSirkeOwner(
        input.sirkeId,
        withSirke((sirke) => sirke.spoke(input)),
      ).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_compare: McpToolAccess.writes(
    (input) =>
      withSirkeOwner(
        input.sirkeId,
        withSirke((sirke) => sirke.compare(input)),
      ).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_decide: McpToolAccess.writes(
    (input) =>
      withSirkeOwner(
        input.sirkeId,
        withSirke((sirke) => sirke.decide(input)),
      ).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_escalate: McpToolAccess.writes(
    (input) =>
      withSirkeOwner(
        input.sirkeId,
        withSirke((sirke) => sirke.escalate(input)),
      ).pipe(Effect.map((record) => ({ record }))),
    { linkedCallers },
  ),
  deva_sirke_status: McpToolAccess.reads(sirkeStatus),
});
