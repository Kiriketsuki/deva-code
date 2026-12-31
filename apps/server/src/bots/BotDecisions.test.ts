import {
  AuthSessionId,
  BotAudienceId,
  BotDefinition,
  BotId,
  BotActionId,
  BotBindingId,
  BotPrincipalId,
  CommandId,
  EnvironmentId,
  ProjectId,
  WS_METHODS,
  type BotDecisionCard,
  type BotAction,
} from "@deva/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { listBotNeedsYou } from "../orchestration-v2/CoordinatorQueueService.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { Scheduler } from "../scheduling/Scheduler.ts";
import * as BotDecisions from "./BotDecisions.ts";
import * as BotStore from "./BotStore.ts";

const decodeDefinition = Schema.decodeEffect(BotDefinition);
const home = EnvironmentId.make("home");
const botId = BotId.make("office");
const projectId = ProjectId.make("app");
const ref = { homeEnvironmentId: home, botId };
const sessionId = AuthSessionId.make("interactive:operator");
const session = {
  sessionId,
  issuance: "interactive",
  subject: "sample",
  method: "bearer-access-token",
  scopes: ["orchestration:read", "orchestration:operate", "settings:write"],
} as const;
const seed = Effect.fn("seed")(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...session,
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours: 2 }),
    client: {
      label: null,
      deviceType: "desktop",
      ipAddress: null,
      userAgent: null,
      os: null,
      browser: null,
    },
  });
  const store = yield* BotStore.BotStore;
  const draft = yield* decodeDefinition({
    ref,
    revision: 1,
    state: "draft",
    name: "Office",
    purpose: "Check progress",
    instructions: "Ask for updates.",
    allowedProjects: [projectId],
    defaultProjectId: projectId,
    role: { kind: "bot", rights: ["direct"] },
    route: { primary: { instanceId: "sample", model: "sample" }, mode: "off", candidates: [] },
    limits: {
      queuedPerConversation: 8,
      queuedPerBot: 50,
      activePerBot: 1,
      startsPerDay: 30,
      activeMinutes: 10,
    },
    resources: {
      memory: { storeId: "store", generation: 1, revision: 1 },
      computer: { kind: "host", environmentId: home },
    },
    triggers: [],
    delivery: "deva_only",
  });
  const key = {
    principalId: BotPrincipalId.make(sessionId),
    method: WS_METHODS.botsCreate,
    commandId: CommandId.make("setup"),
  };
  yield* store.save(key, draft, null, 0);
  yield* store.save(
    { ...key, commandId: CommandId.make("activate") },
    { ...draft, state: "active", revision: 2 },
    2,
    0,
  );
  const service = yield* BotDecisions.BotDecisions;
  yield* service.register();
  yield* service.grant(session, ref, {
    bindingId,
    grantRevision: 1,
    actions: ["owner_brief"],
    destinations: ["owner"],
    expiresAt: DateTime.add(issuedAt, { minutes: 30 }),
  });
  return service;
});

const actionId = BotActionId.make("brief");
const bindingId = BotBindingId.make("link");
const audienceId = BotAudienceId.make("private");
const binding = {
  platform: "app",
  installation: "installation",
  tenant: "sample-org",
  bindingId,
  incarnation: "one",
  sender: "private-sender",
  chat: "private-chat",
  topic: null,
  credentialRevision: 1,
};
const unavailable = { _tag: "BotError", reason: "unavailable" } as const;
const native = (card: BotDecisionCard, index = 1) => ({
  commandId: CommandId.make("private-command"),
  decisionId: card.decisionId,
  expectedRevision: card.revision,
  digest: card.digest,
  optionId: card.options[index]!.optionId,
});
function fixture() {
  const action: BotAction = {
    kind: "action",
    actionId,
    version: 1,
    operation: "owner_brief",
    account: "private-account",
    parametersDigest: "parameters",
    audienceId,
    destination: "owner",
    payloadDigest: "private-payload",
    renderedParts: ["private-part"],
  };
  const state = {
    action,
    binding: { ...binding },
    preview: true,
    paired: true,
    scope: "Project summary",
    original: true,
    visible: true,
    policyRevision: 1,
    grantRevision: 1,
    deadline: 3600000,
    handles: [] as readonly string[],
    posts: [] as BotDecisionCard[],
    edits: [] as Pick<BotDecisionCard, "decisionId" | "source" | "status" | "deliveryStatus">[],
    sent: [] as string[],
    receipt: false,
    verified: true,
    postFailure: false,
    editFailure: false,
    sendFailure: false,
    lookupFailure: false,
    sweep: Effect.void,
  };
  const layer = BotDecisions.layer({
    resolve: (_principal, method) =>
      Effect.succeed({
        ref,
        methods: [method],
        operator: true,
        manager: true,
        visible: state.visible,
        audienceAllowed: true,
        resourcesAllowed: true,
        requiredScopes: [],
        decision: {
          kind: "action",
          originalRights: state.original,
          dm: { action: state.action.operation, destination: state.action.destination },
        },
      }),
    scope: () =>
      Effect.succeed({ audienceId, grantRevision: state.grantRevision, projects: [projectId] }),
    decisions: {
      inspect: () =>
        Effect.succeed({
          action: state.action,
          requester: "Office",
          scope: state.scope,
          consequences: "Send a single brief",
          ...(state.paired ? { bindingId } : {}),
          dmPreviewAllowed: state.preview,
          policyRevision: state.policyRevision,
          computerGeneration: 1,
          deadline: state.deadline,
        }),
      dm: {
        confirmed: () => Effect.succeed(state.binding),
        verify: (callback) =>
          state.verified ? Effect.succeed(callback) : Effect.fail(unavailable),
        post: (_binding, card, handles) =>
          Effect.gen(function* () {
            state.posts.push(card);
            state.handles = handles;
            if (state.postFailure) return yield* Effect.fail(unavailable);
            return "original-message";
          }),
        edit: (_binding, _message, card) =>
          Effect.gen(function* () {
            state.edits.push(card);
            if (state.editFailure) return yield* Effect.fail(unavailable);
          }),
      },
      delivery: {
        send: (key) =>
          Effect.gen(function* () {
            state.sent.push(key);
            if (state.sendFailure) return { status: "failed" } as const;
            return yield* Effect.fail(unavailable);
          }),
        lookup: (key) =>
          Effect.sync(() =>
            state.receipt && state.sent.includes(key)
              ? ({ status: "sent", messageId: "remote-result" } as const)
              : ({ status: state.lookupFailure ? "failed" : "uncertain" } as const),
          ),
      },
    },
  }).pipe(
    Layer.provideMerge(Layer.merge(AuthSessions.layer, BotStore.layer(home))),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(
      Layer.succeed(Scheduler, {
        register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
          Effect.gen(function* () {
            expect(name).toBe("bot-decisions");
            state.sweep = work.pipe(
              Effect.provideContext(yield* Effect.context<R>()),
              Effect.orDie,
            );
          }),
      }),
    ),
  );
  const tap = (index = 0) => ({
    ...binding,
    kind: "button",
    conversation: "private",
    forwarded: false,
    verified: true,
    messageId: "original-message",
    eventId: "event",
    handle: state.handles[index],
  });
  return { layer, state, tap };
}
const setup = Effect.fn("setup")(function* () {
  const service = yield* seed();
  const card = yield* service.open(ref, actionId);
  const { decisionId } = card;
  yield* service.publish(decisionId);
  return { service, card, decisionId, read: service.getAction(session, { botId, decisionId }) };
});

it.effect(
  "commits one winner across a native decline and DM approval and replays only that command",
  () => {
    const { layer, state, tap } = fixture();
    return Effect.gen(function* () {
      const { service, card, read } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      expect((yield* listBotNeedsYou(session, {})).items).toMatchObject([
        { id: card.decisionId, kind: "botDecision" },
      ]);
      state.visible = false;
      yield* Effect.flip(service.inbox(session, {}));
      state.visible = true;
      const commands = [service.decide(session, native(card)), service.decideFromDm(tap())];
      const results = yield* Effect.forEach(commands, Effect.result, { concurrency: 2 });
      const index = results.findIndex((r) => r._tag === "Success");
      expect(results.filter((r) => r._tag === "Success")).toHaveLength(1);
      expect(yield* Effect.result(commands[index]!)).toEqual(results[index]);
      yield* Effect.flip(commands[1 - index]!);
      yield* Effect.flip(service.decideFromDm(tap(1)));
      expect((yield* read).status).toBe(index === 0 ? "declined" : "approved");
      expect((yield* service.inbox(session, {})).items).toEqual([]);
      expect(yield* sql`SELECT * FROM bot_deliveries`).toHaveLength(index);
      expect(yield* sql`SELECT * FROM bot_receipts`).toHaveLength(1);
      expect(yield* sql`SELECT * FROM bot_audit WHERE method='bots.decide'`).toHaveLength(1);
      expect(state.edits).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "checks observed evidence, the original grant and the exact option before recording a tap",
  () => {
    const { layer, state, tap } = fixture();
    return Effect.gen(function* () {
      const { service, card, read } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      const before = yield* sql`SELECT * FROM auth_sessions`;
      for (const change of [
        { kind: "text" },
        { kind: "reaction" },
        { forwarded: true },
        { verified: false },
        { conversation: "group" },
        { sender: "other" },
        { chat: "other" },
        { installation: "other" },
        { platform: "other" },
        { tenant: "other" },
        { bindingId: "new" },
        { topic: "other" },
        { messageId: "forward" },
        { incarnation: "two" },
        { credentialRevision: 2 },
        { handle: "unknown" },
        { optionId: card.options[1]!.optionId },
        { destination: "other" },
        { actor: "user" },
      ]) {
        yield* Effect.flip(service.decideFromDm({ ...tap(), ...change }));
      }
      state.verified = false;
      yield* Effect.flip(service.decideFromDm(tap()));
      state.verified = true;
      state.original = false;
      yield* Effect.flip(service.decideFromDm(tap()));
      yield* Effect.flip(service.decide(session, native(card)));
      state.original = true;
      yield* Effect.flip(
        service.decide({ ...session, scopes: ["orchestration:operate"] }, native(card)),
      );
      yield* Effect.flip(service.decide({ ...session, issuance: "headless" }, native(card)));
      for (const change of [
        { expectedRevision: 2 },
        { digest: "different" },
        { destination: "other" },
        { actor: "user" },
      ]) {
        yield* Effect.flip(service.decide(session, { ...native(card), ...change }));
      }
      expect((yield* read).status).toBe("pending");
      state.editFailure = true;
      const receipt = yield* service.decideFromDm(tap());
      expect(yield* service.decideFromDm(tap())).toEqual(receipt);
      yield* Effect.flip(service.decideFromDm({ ...tap(), eventId: "another" }));
      expect(yield* read).toMatchObject({
        status: "approved",
        source: "verifiedDm",
        deliveryStatus: "ready",
      });
      expect(yield* sql`SELECT * FROM auth_sessions`).toEqual(before);
      const audit = yield* sql`SELECT * FROM bot_audit WHERE method='bots.decide'`;
      const history = yield* (yield* BotStore.BotStore).audit(botId, 3, 0);
      expect(history.items.at(-1)?.source).toBe("verifiedDm");
      const encode = yield* encodeRows([
        audit,
        yield* sql`SELECT * FROM bot_decision_attempts`,
        yield* sql`SELECT * FROM bot_dm_handles`,
      ]);
      for (const secret of [
        ...state.handles,
        session.sessionId,
        binding.sender,
        binding.chat,
        "private-payload",
        "private-account",
        "private-part",
        state.scope,
      ]) {
        expect(encode).not.toContain(secret);
      }
      expect(state.posts[0]).toEqual(card);
      expect(yield* encodeRows(state.posts)).not.toContain("private-payload");
      expect(state.handles[0]).not.toEqual(state.handles[1]);
      expect(yield* service.deliver(card.decisionId, 0)).toBe("uncertain");
      expect((yield* read).deliveryStatus).toBe("uncertain");
      state.lookupFailure = true;
      yield* sql`UPDATE bot_deliveries SET status='sending' WHERE decision_id=${card.decisionId}`;
      expect(yield* service.deliver(card.decisionId, 0)).toBe("uncertain");
      state.receipt = true;
      expect(yield* service.deliver(card.decisionId, 0)).toBe("sent");
      expect(yield* service.deliver(card.decisionId, 0)).toBe("sent");
      expect(state.sent).toHaveLength(1);
      expect(state.edits.at(-1)).toMatchObject({ status: "approved", deliveryStatus: "sent" });
    }).pipe(Effect.provide(layer));
  },
);
const encodeRows = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect(
  "rolls back a choice, release and receipt together and preserves an authorized decline",
  () => {
    const { layer, state, tap } = fixture();
    return Effect.gen(function* () {
      const { service, read, card } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TRIGGER refuse_release BEFORE INSERT ON bot_deliveries BEGIN SELECT RAISE(ABORT,'release'); END`;
      yield* Effect.flip(service.decideFromDm(tap()));
      expect((yield* read).status).toBe("pending");
      expect(yield* sql`SELECT * FROM bot_receipts`).toEqual([]);
      expect(yield* sql`SELECT * FROM bot_audit WHERE method='bots.decide'`).toEqual([]);
      const result = yield* service.decide(session, native(card));
      expect(yield* service.decide(session, native(card))).toEqual(result);
      yield* Effect.flip(service.decide(session, native(card, 0)));
      yield* Effect.flip(service.decideFromDm(tap()));
      expect(yield* read).toMatchObject({ status: "declined", source: "nativeHuman" });
      expect(state.edits.at(-1)?.status).toBe("declined");
      expect(yield* sql`SELECT * FROM bot_deliveries`).toEqual([]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "withholds restricted previews and never activates buttons without a message receipt",
  () => {
    const { layer, state, tap } = fixture();
    return Effect.gen(function* () {
      const service = yield* seed();
      for (const operation of [
        "secret",
        "sign_in",
        "account",
        "pair",
        "access",
        "constitution",
        "merge",
        "deploy",
        "delete",
        "memory",
      ]) {
        state.action = { ...state.action, operation: operation as BotAction["operation"] };
        yield* Effect.flip(service.open(ref, actionId));
      }
      state.action = { ...state.action, operation: "owner_brief" };
      state.scope = " ";
      yield* Effect.flip(service.open(ref, actionId));
      state.scope = "Project summary";
      state.preview = false;
      const restricted = yield* service.open(ref, actionId);
      yield* Effect.flip(service.publish(restricted.decisionId));
      expect(state.posts).toEqual([]);
      state.preview = true;
      state.action = { ...state.action, version: 2 };
      const current = yield* service.open(ref, actionId);
      state.postFailure = true;
      yield* Effect.flip(service.publish(current.decisionId));
      yield* Effect.flip(service.decideFromDm(tap()));
      yield* Effect.flip(service.decide(session, native(restricted)));
      expect(
        (yield* service.getAction(session, { botId, decisionId: restricted.decisionId })).status,
      ).toBe("superseded");
      yield* service.decide(session, native(current));
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each([
  "deadline",
  "timeout",
  "unlink",
  "pause",
  "policy",
  "authority",
  "payload",
  "destination",
  "rotation",
  "pairing",
  "grant",
  "session",
  "version",
] as const)("invalidates pending actions and both surfaces on %s", (reason) => {
  const { layer, state, tap } = fixture();
  return Effect.gen(function* () {
    if (reason === "deadline") state.deadline = 1000;
    const { service, card, read } = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    expect(DateTime.toEpochMillis(card.expiresAt)).toBe(reason === "deadline" ? 1000 : 900000);
    switch (reason) {
      case "deadline":
      case "timeout":
        yield* TestClock.adjust(reason === "deadline" ? "1 second" : "15 minutes");
        break;
      case "unlink":
        yield* service.revoke(session, ref, bindingId, 1);
        break;
      case "pause":
        yield* sql`UPDATE bots SET state='paused',active_revision=NULL,epoch=epoch+1`;
        break;
      case "authority":
        state.grantRevision++;
        break;
      case "policy":
        state.policyRevision++;
        break;
      case "payload":
        state.action = { ...state.action, payloadDigest: "changed" };
        break;
      case "version":
        state.action = { ...state.action, version: 2 };
        break;
      case "destination":
        state.action = { ...state.action, destination: "other" };
        break;
      case "rotation":
        state.binding.credentialRevision++;
        break;
      case "pairing":
        state.binding.incarnation = "new";
        break;
      case "session":
        yield* sql`DELETE FROM auth_sessions`;
        break;
      case "grant":
        yield* service.grant(session, ref, {
          bindingId,
          grantRevision: 2,
          actions: ["owner_brief"],
          destinations: ["owner"],
          expiresAt: DateTime.makeUnsafe(2000000),
        });
        break;
    }
    yield* Effect.flip(service.decideFromDm(tap()));
    yield* Effect.flip(service.decide(session, native(card)));
    yield* state.sweep;
    const status = reason === "timeout" || reason === "deadline" ? "expired" : "cancelled";
    expect(yield* sql`SELECT status FROM bot_decision_offers`).toEqual([{ status }]);
    if (reason !== "session") {
      expect((yield* read).status).toBe(status);
      expect((yield* service.inbox(session, {})).items).toEqual([]);
    }
    expect(yield* sql`SELECT * FROM bot_deliveries`).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "checks release rights again and keeps a failed delivery separate from the choice",
  () => {
    const { layer, state, tap } = fixture();
    return Effect.gen(function* () {
      const { service, read, decisionId } = yield* setup();
      yield* service.decideFromDm(tap());
      state.original = false;
      yield* Effect.flip(service.deliver(decisionId, 0));
      expect(state.sent).toEqual([]);
      state.original = true;
      state.sendFailure = true;
      expect(yield* service.deliver(decisionId, 0)).toBe("failed");
      expect(yield* read).toMatchObject({ status: "approved", deliveryStatus: "failed" });
      expect(yield* service.deliver(decisionId, 0)).toBe("failed");
      expect(state.sent).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "requires a separate DM grant and limits a release to the exact installation and private chat",
  () => {
    const { layer, state, tap } = fixture();
    return Effect.gen(function* () {
      const service = yield* seed();
      state.action = {
        ...state.action,
        operation: "same_dm_release",
        destination: binding.chat,
        account: binding.installation,
      };
      yield* Effect.flip(service.open(ref, actionId));
      const grant = {
        bindingId,
        grantRevision: 2,
        actions: ["same_dm_release"],
        destinations: [binding.chat, "other"],
        expiresAt: DateTime.makeUnsafe(5000),
      } as const;
      yield* Effect.flip(service.grant({ ...session, issuance: "headless" }, ref, grant));
      yield* service.grant(session, ref, grant);
      state.action = { ...state.action, destination: "other" };
      yield* Effect.flip(service.open(ref, actionId));
      state.action = { ...state.action, destination: binding.chat, account: "other" };
      yield* Effect.flip(service.open(ref, actionId));
      state.action = { ...state.action, account: binding.installation };
      const card = yield* service.open(ref, actionId);
      expect(DateTime.toEpochMillis(card.expiresAt)).toBe(5000);
      yield* service.publish(card.decisionId);
      yield* service.decideFromDm(tap());
      yield* service.revoke(session, ref, bindingId, 2);
      expect(yield* service.deliver(card.decisionId, 0)).toBe("cancelled");
      expect(state.sent).toEqual([]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "keeps native actions available without DM access and releases each part in order once",
  () => {
    const { layer, state } = fixture();
    return Effect.gen(function* () {
      const service = yield* seed();
      yield* service.revoke(session, ref, bindingId, 1);
      state.paired = false;
      state.action = { ...state.action, renderedParts: ["first", "second"] };
      const card = yield* service.open(ref, actionId);
      const id = card.decisionId;
      yield* Effect.flip(service.publish(id));
      yield* service.decide(session, native(card, 0));
      yield* Effect.flip(service.deliver(id, 1));
      state.receipt = true;
      yield* Effect.all([service.deliver(id, 0), service.deliver(id, 0)], { concurrency: 2 });
      expect(yield* service.deliver(id, 1)).toBe("sent");
      expect(state.sent).toHaveLength(2);
      expect(new Set(state.sent).size).toBe(2);
      expect(state.posts).toEqual([]);
    }).pipe(Effect.provide(layer));
  },
);
