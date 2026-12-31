import {
  AuthSessionId,
  BotDecisionPrincipal,
  BotDecideInput,
  BotId,
  BotPrincipalId,
  BotRpcGroup,
  CommandId,
  EnvironmentId,
  WS_METHODS,
  type BotRpcMethod,
} from "@deva/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as BotPolicy from "./BotPolicy.ts";

const layer = AuthSessions.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
const ref = { botId: BotId.make("bot"), homeEnvironmentId: EnvironmentId.make("home") };
const scopes = ["orchestration:read", "orchestration:operate", "settings:write"] as const;
const commandId = CommandId.make("command");
const edit = { botId: ref.botId, expectedRevision: 1 };
const preview = { method: WS_METHODS.botsPreview, input: edit };
const update = {
  method: WS_METHODS.botsUpdate,
  input: { ...edit, commandId, patch: { name: "Office" } },
};
const grant: BotPolicy.BotAccess = {
  ref,
  methods: [
    preview.method,
    update.method,
    WS_METHODS.botsDecide,
    WS_METHODS.botsGet,
    WS_METHODS.botsReceipt,
    WS_METHODS.botsDirectOwner,
  ],
  visible: true,
  operator: true,
  manager: true,
  audienceAllowed: true,
  resourcesAllowed: true,
  requiredScopes: [],
};
const seed = Effect.fn("seed")(function* (
  issuance: AuthenticatedSession["issuance"] = "interactive",
) {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  const session = {
    issuance,
    scopes,
    subject: "one-time-token",
    method: "bearer-access-token",
    sessionId: AuthSessionId.make(issuance === "unknown" ? "legacy" : issuance + ":session"),
  } as const;
  yield* sessions.create({
    ...session,
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours: 1 }),
    client: {
      label: "desktop",
      deviceType: "desktop",
      ipAddress: null,
      userAgent: null,
      os: null,
      browser: null,
    },
  });
  return session;
});

const group = BotRpcGroup.omit(
  ...[...BotRpcGroup.requests.keys()].filter(
    (method): method is Exclude<BotRpcMethod, "bots.update"> => method !== WS_METHODS.botsUpdate,
  ),
);

it.effect(
  "checks the current actor, scopes and object rights before the RPC handler and at commit",
  () =>
    Effect.gen(function* () {
      const session = yield* seed();
      let access = grant;
      const policy = yield* BotPolicy.make({ resolve: () => Effect.sync(() => access) });
      const writes: string[] = [];
      const write = () => Effect.sync(() => writes.push("write"));
      const rpc = Effect.fn("rpc")(function* (caller: AuthenticatedSession) {
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(
              group.toLayerHandler(WS_METHODS.botsUpdate, () =>
                write().pipe(Effect.as({ commandId, outcome: "applied" as const })),
              ),
              RpcAuthorization.layer(caller.scopes, undefined, { session: caller, policy }),
            ),
          ),
        );
        return yield* client[WS_METHODS.botsUpdate](update.input);
      });
      expect((yield* rpc(session)).outcome).toBe("applied");
      expect((yield* policy.authorize(session, preview)).kind).toBe("nativeHuman");
      expect(yield* policy.allowedActions(session, [update])).toEqual([update]);
      const pending = policy.commit(session, update, write);
      access = { ...grant, manager: false };
      yield* Effect.flip(pending);
      expect(yield* policy.allowedActions(session, [update])).toEqual([]);
      const failed = yield* Effect.flip(rpc(session));
      expect(failed._tag).toBe("EnvironmentAuthorizationError");
      for (const change of [
        { operator: false },
        { visible: false },
        { resourcesAllowed: false },
        { audienceAllowed: false },
        { methods: [preview.method] },
        { ref: { ...ref, botId: BotId.make("other") } },
        { hostCommand: true },
        { providerConfiguration: true },
        { delegatedScopes: [] },
        { requiredScopes: ["terminal:operate"] },
      ] satisfies Partial<BotPolicy.BotAccess>[]) {
        access = { ...grant, ...change };
        yield* Effect.flip(rpc(session));
        yield* Effect.flip(pending);
      }
      access = grant;
      for (const scope of ["settings:write", "orchestration:operate"] as const) {
        const narrow = { ...session, scopes: [scope] };
        yield* Effect.flip(rpc(narrow));
        yield* Effect.flip(policy.commit(narrow, update, write));
      }
      for (const issuance of ["headless", "bootstrap", "mcp", "peer", "unknown"] as const) {
        const caller = {
          ...(yield* seed(issuance)),
          capabilities: { bots: { core: true } },
          actor: "nativeHuman",
          presence: "present",
        };
        yield* Effect.flip(rpc(caller));
        yield* Effect.flip(policy.commit(caller, update, write));
        yield* Effect.flip(policy.commit({ ...caller, issuance: "interactive" }, update, write));
      }
      const sql = yield* SqlClient.SqlClient;
      const get = { method: WS_METHODS.botsGet, input: { botId: ref.botId } };
      yield* sql`UPDATE auth_sessions SET scopes = ${JSON.stringify(scopes.slice(0, 2))} WHERE session_id = ${session.sessionId}`;
      yield* Effect.flip(pending);
      yield* Effect.flip(rpc(session));
      expect(yield* policy.allowedActions(session, [get, update])).toEqual([get]);
      const sessions = yield* AuthSessions.AuthSessionRepository;
      yield* sessions.revoke({ sessionId: session.sessionId, revokedAt: yield* DateTime.now });
      yield* Effect.flip(pending);
      yield* Effect.flip(rpc(session));
      yield* Effect.flip(policy.authorize(session, get));
      expect(writes).toEqual(["write"]);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "rejects injected actors, extra routes, other receipts and unapproved Owner targets",
  () =>
    Effect.gen(function* () {
      const session = yield* seed();
      const policy = yield* BotPolicy.make({
        resolve: () => Effect.succeed({ ...grant, receiptOwner: BotPrincipalId.make("other") }),
      });
      const selection = { instanceId: "sample", model: "sample" };
      const route = { primary: selection, mode: "off", candidates: [] };
      const withRoute = (value: unknown) => ({
        ...update,
        input: { ...update.input, patch: { route: value } },
      });
      yield* policy.authorize(session, withRoute(route));
      for (const call of [
        withRoute({ ...route, mode: "auto" }),
        withRoute({ ...route, candidates: [selection] }),
        { ...update, input: { ...update.input, actor: "nativeHuman" } },
        { ...update, input: { ...update.input, capabilities: { bots: { core: true } } } },
        { method: WS_METHODS.botsReceipt, input: { commandId, method: update.method } },
        {
          method: WS_METHODS.botsDirectOwner,
          input: { commandId, botId: ref.botId, brief: "Check", linkId: "link", linkRevision: 1 },
        },
      ])
        yield* Effect.flip(policy.authorize(session, call));
      yield* Effect.flip(policy.commit(session, preview, () => Effect.die("preview wrote")));
      yield* TestClock.adjust("1 hour");
      yield* Effect.flip(policy.authorize(session, update));
    }).pipe(Effect.provide(layer)),
);

const decision = Schema.decodeSync(BotDecideInput)({
  commandId,
  decisionId: "choice",
  expectedRevision: 1,
  digest: "display",
  optionId: "once",
});
const dm = Schema.decodeSync(BotDecisionPrincipal)({
  kind: "verifiedDm",
  ref,
  grantor: "operator",
  platform: "app",
  installation: "install",
  tenant: "tenant",
  bindingId: "binding",
  incarnation: "one",
  sender: "sender",
  chat: "private",
  topic: null,
  grantRevision: 1,
  expiresAt: "2026-01-01T00:00:00.000Z",
  actions: ["owner_brief"],
  destinations: ["owner"],
  messageId: "message",
  eventId: "event",
});

it.effect(
  "keeps a verified DM separate and requires the original decision rights on both paths",
  () =>
    Effect.gen(function* () {
      const session = yield* seed();
      if (dm.kind !== "verifiedDm") return yield* Effect.die("unexpected principal");
      let originalRights = true;
      const policy = yield* BotPolicy.make({
        resolve: () =>
          Effect.sync(() => ({
            ...grant,
            decision: {
              kind: "action" as const,
              originalRights,
              dm: { action: "owner_brief" as const, destination: "owner" },
            },
          })),
        verifyDm: (callback) =>
          callback === "verified"
            ? Effect.succeed({ principal: dm, input: decision, scopes })
            : Effect.fail({ _tag: "BotError", reason: "source_denied" }),
      });
      const call = { method: WS_METHODS.botsDecide, input: decision };
      const write = (actor: BotDecisionPrincipal) => Effect.succeed(actor.kind);
      expect(yield* policy.commit(session, call, write)).toBe("nativeHuman");
      expect(yield* policy.decideFromDm("verified", write)).toBe("verifiedDm");
      yield* Effect.flip(policy.decideFromDm(dm, write));
      yield* Effect.flip(policy.authorize(session, { ...call, input: { ...decision, actor: dm } }));
      yield* Effect.flip(
        policy.commit({ ...session, scopes: ["orchestration:operate"] }, call, write),
      );
      originalRights = false;
      yield* Effect.flip(policy.commit(session, call, write));
      yield* Effect.flip(policy.decideFromDm("verified", write));
    }).pipe(Effect.provide(layer)),
);
