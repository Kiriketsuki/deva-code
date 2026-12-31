import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CLIENT_GUARDED_RPC_SCOPES,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
  BotPrincipalId,
  BotRpcGroup,
  WS_METHODS,
  clientRpcRequiredScopes,
  type AuthEnvironmentScope,
  type BotDecisionPrincipal,
  type BotDecideInput,
  type BotError,
  type BotExecutionContext,
  type BotOwnerLink,
  type ThreadId,
  type BotRef,
  type BotRpcMethod,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { isInteractiveSession, sessionIssuance } from "../auth/SessionStore.ts";
import { AuthSessionRepository } from "../persistence/AuthSessions.ts";

type VerifiedDm = Extract<BotDecisionPrincipal, { kind: "verifiedDm" }>;
type BotInput = Rpc.Payload<RpcGroup.Rpcs<typeof BotRpcGroup>>;
type Call = {
  readonly method: BotRpcMethod;
  readonly input: unknown;
  readonly target?: BotRef;
  readonly owner?: BotOwnerLink;
};

const denied = { _tag: "BotError", reason: "source_denied" } as const satisfies BotError;

// Resolve against the exact request in the home database. Collection queries must
// apply visibility to each row before pagination and counts.
export interface BotAccess {
  readonly ref: BotRef | null;
  readonly methods: readonly BotRpcMethod[];
  readonly visible: boolean;
  readonly operator: boolean;
  readonly manager: boolean;
  readonly audienceAllowed: boolean;
  readonly resourcesAllowed: boolean;
  readonly targetAllowed?: boolean;
  readonly ownerGrant?: { readonly policyDigest: string; readonly expiresAt?: DateTime.Utc };
  readonly receiptOwner?: BotPrincipalId;
  readonly requiredScopes: readonly AuthEnvironmentScope[];
  readonly providerConfiguration?: boolean;
  readonly hostCommand?: boolean;
  readonly delegatedScopes?: readonly AuthEnvironmentScope[];
  readonly decision?: {
    readonly kind: "action" | "runtime";
    readonly originalRights: boolean;
    readonly dm?: { readonly action: VerifiedDm["actions"][number]; readonly destination: string };
  };
}

interface PolicySource {
  readonly resolve: (
    principalId: BotPrincipalId,
    method: BotRpcMethod,
    input: BotInput,
    target?: BotRef,
    owner?: BotOwnerLink,
  ) => Effect.Effect<BotAccess | undefined, BotError>;
  // Only the adapter can verify a callback and recover the frozen command and current grantor scopes.
  readonly verifyDm?: (callback: unknown) => Effect.Effect<
    {
      readonly principal: VerifiedDm;
      readonly input: BotDecideInput;
      readonly scopes: readonly AuthEnvironmentScope[];
    },
    BotError
  >;
}

export function isBotMethod(method: string): method is BotRpcMethod {
  return BotRpcGroup.requests.has(method);
}

const validators = new Map<BotRpcMethod, (value: unknown) => boolean>();
for (const rpc of BotRpcGroup.requests.values()) {
  validators.set(rpc._tag, Schema.is(rpc.payloadSchema));
}

function validInput(method: BotRpcMethod, input: unknown): input is BotInput {
  return validators.get(method)?.(input) === true;
}

function permits(
  grant: BotAccess,
  principalId: BotPrincipalId,
  scopes: readonly AuthEnvironmentScope[],
  method: BotRpcMethod,
  input: BotInput,
) {
  if (
    !grant.visible ||
    !grant.methods.includes(method) ||
    !grant.audienceAllowed ||
    !grant.resourcesAllowed
  )
    return false;
  if ("botId" in input && grant.ref?.botId !== input.botId) return false;
  const required = clientRpcRequiredScopes(method, input);
  if (required.includes(AuthOrchestrationOperateScope) && !grant.operator) return false;
  if (required.includes(AuthSettingsWriteScope) && !grant.manager) return false;
  if (method === WS_METHODS.botsReceipt && grant.receiptOwner !== principalId) return false;
  if (
    (method === WS_METHODS.botsDirectOwner ||
      method === WS_METHODS.botsLinkOwner ||
      method === WS_METHODS.botsUnlinkOwner) &&
    !grant.targetAllowed
  )
    return false;
  if (method === WS_METHODS.botsDecide) {
    if (!grant.ref || !grant.decision?.originalRights) return false;
    if (grant.decision.kind !== "action" && grant.decision.kind !== "runtime") return false;
    if (grant.decision.kind === "action" && !scopes.includes(AuthSettingsWriteScope)) return false;
  }
  if (grant.providerConfiguration && !scopes.includes(AuthProvidersManageScope)) return false;
  if (grant.hostCommand && !scopes.includes(AuthTerminalOperateScope)) return false;
  if (grant.delegatedScopes && !scopes.includes(AuthAccessWriteScope)) return false;
  return [...required, ...grant.requiredScopes, ...(grant.delegatedScopes ?? [])].every((scope) =>
    scopes.includes(scope),
  );
}

export const make = Effect.fn("BotPolicy.make")(function* (source: PolicySource) {
  const sessions = yield* AuthSessionRepository;
  const sql = yield* SqlClient.SqlClient;

  // Execution checks use the durable invocation and target after v2 takes the message.
  const checkGrant = Effect.fn("BotPolicy.checkGrant")(function* (
    principalId: BotPrincipalId,
    scopes: readonly AuthEnvironmentScope[],
    method: BotRpcMethod,
    input: BotInput,
    target?: BotRef,
    owner?: BotOwnerLink,
  ) {
    const grant = yield* source.resolve(principalId, method, input, target, owner);
    if (
      target &&
      (grant?.ref?.homeEnvironmentId !== target.homeEnvironmentId ||
        grant.ref.botId !== target.botId)
    )
      return yield* Effect.fail(denied);
    if (!grant || !permits(grant, principalId, scopes, method, input))
      return yield* Effect.fail(denied);
    if (owner && !grant.targetAllowed) return yield* Effect.fail(denied);
    return grant;
  });

  const resolveCall = Effect.fn("BotPolicy.resolveCall")(function* (
    session: AuthenticatedSession,
    { method, input, target, owner }: Call,
  ) {
    if (!validInput(method, input)) return yield* Effect.fail(denied);
    const human = isInteractiveSession(session);
    const required = clientRpcRequiredScopes(method, input);
    if (
      !human &&
      (session.issuance !== "headless" || required.includes(AuthOrchestrationOperateScope))
    ) {
      return yield* Effect.fail(denied);
    }
    const route =
      "settings" in input
        ? input.settings.route
        : "patch" in input
          ? input.patch?.route
          : undefined;
    if (route && (route.mode !== "off" || route.candidates.length !== 0))
      return yield* Effect.fail(denied);

    const { sessionId } = session;
    const row = yield* sessions.getById({ sessionId }).pipe(Effect.mapError(() => denied));
    const now = yield* DateTime.now;
    if (
      Option.isNone(row) ||
      row.value.revokedAt !== null ||
      !DateTime.isGreaterThan(row.value.expiresAt, now) ||
      sessionIssuance(row.value.sessionId) !== session.issuance
    )
      return yield* Effect.fail(denied);
    const scopes = session.scopes.filter((scope) => row.value.scopes.includes(scope));
    if (!required.every((scope) => scopes.includes(scope))) return yield* Effect.fail(denied);
    const principalId = BotPrincipalId.make(sessionId);
    const grant = yield* checkGrant(principalId, scopes, method, input, target, owner);
    const principal = human
      ? ({
          kind: "nativeHuman",
          principalId,
          sessionId,
          issuance: "interactive",
          scopes,
        } as const satisfies BotDecisionPrincipal)
      : ({ kind: "agent", principalId } as const);
    return { principal, grant };
  });

  const authorize = Effect.fn("BotPolicy.authorize")(function* (
    session: AuthenticatedSession,
    call: Call,
  ) {
    return (yield* resolveCall(session, call)).principal;
  });

  const allowedActions = Effect.fn("BotPolicy.allowedActions")(function* (
    session: AuthenticatedSession,
    actions: readonly Call[],
  ) {
    return yield* Effect.filter(actions, (action) => Effect.isSuccess(authorize(session, action)));
  });

  const commit = Effect.fn("BotPolicy.commit")(function* <A, E, R>(
    session: AuthenticatedSession,
    call: Call,
    write: (
      principal: Extract<BotDecisionPrincipal, { kind: "nativeHuman" }>,
      grant: BotAccess,
    ) => Effect.Effect<A, E, R>,
  ) {
    const { principal, grant } = yield* resolveCall(session, call);
    if (
      principal.kind !== "nativeHuman" ||
      call.method === WS_METHODS.botsPreview ||
      CLIENT_GUARDED_RPC_SCOPES[call.method] === AuthOrchestrationReadScope
    )
      return yield* Effect.fail(denied);
    return yield* write(principal, grant);
  }, sql.withTransaction);

  const decideFromDm = Effect.fn("BotPolicy.decideFromDm")(function* <A, E, R>(
    callback: unknown,
    write: (principal: VerifiedDm, input: BotDecideInput) => Effect.Effect<A, E, R>,
  ) {
    if (!source.verifyDm) return yield* Effect.fail(denied);
    const { principal, input, scopes } = yield* source.verifyDm(callback);
    const method = WS_METHODS.botsDecide;
    if (
      !validInput(method, input) ||
      principal.kind !== "verifiedDm" ||
      !DateTime.isGreaterThan(principal.expiresAt, yield* DateTime.now)
    )
      return yield* Effect.fail(denied);
    const grant = yield* source.resolve(principal.grantor, method, input);
    const dm = grant?.decision?.dm;
    if (
      !dm ||
      !grant?.ref ||
      grant.ref.botId !== principal.ref.botId ||
      grant.ref.homeEnvironmentId !== principal.ref.homeEnvironmentId ||
      (grant.decision?.kind === "runtime") !== (dm.action === "runtime") ||
      !principal.actions.includes(dm.action) ||
      !principal.destinations.includes(dm.destination) ||
      !permits(grant, principal.grantor, scopes, method, input)
    )
      return yield* Effect.fail(denied);
    return yield* write(principal, input);
  }, sql.withTransaction);

  return { authorize, checkGrant, allowedActions, commit, decideFromDm };
});

/** Admission supplies a live check of the source, role, resources and exact Owner link. */
export class BotExecutionPolicy extends Context.Service<
  BotExecutionPolicy,
  {
    readonly permits: (
      context: BotExecutionContext,
      threadId: ThreadId,
      owner?: BotOwnerLink,
    ) => Effect.Effect<boolean, BotError>;
  }
>()("deva/bots/BotPolicy/BotExecutionPolicy") {}

export class BotPolicy extends Context.Service<
  BotPolicy,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotPolicy") {}
