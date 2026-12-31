import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import * as Bot from "./bot.ts";
import { clientRpcRequiredScopes, CLIENT_GUARDED_RPC_SCOPES } from "./clientRpcPermissions.ts";
import { CoordinatorDecisionActor, CoordinatorQueueSnapshot } from "./coordinatorQueues.ts";
import { ExecutionEnvironmentCapabilities } from "./environment.ts";
import { GOVERNANCE_ROLE_IDS } from "./governanceRoles.ts";
import { OrchestrationV2AppThread } from "./orchestrationV2.ts";
import { BOT_WS_METHODS, BotRpcGroup, supportsBotMethod, WS_METHODS, WsRpcGroup } from "./rpc.ts";
import { THREAD_HIERARCHY_ROLES } from "./threadTopology.ts";

const decodeThread = Schema.decodeSync(Schema.toCodecJson(OrchestrationV2AppThread));
const decodeCoordinatorQueueSnapshot = Schema.decodeUnknownSync(CoordinatorQueueSnapshot);
const decodeBotResources = Schema.decodeSync(Bot.BotResources);
const encodeBotDecisionPrincipal = Schema.encodeSync(Bot.BotDecisionPrincipal);
const decodeBotResetConversationInput = Schema.decodeUnknownSync(Bot.BotResetConversationInput);
const decodeBotDirectOwnerInput = Schema.decodeUnknownSync(Bot.BotDirectOwnerInput);
const decodeBotSetStateInput = Schema.decodeUnknownSync(Bot.BotSetStateInput);
const decodeBotMemoryEditInput = Schema.decodeUnknownSync(Bot.BotMemoryEditInput);
const decodeBotSendInput = Schema.decodeUnknownSync(Bot.BotSendInput);

const now = "2026-01-01T00:00:00.000Z";
const ref = { homeEnvironmentId: "home", botId: "bot" };
const selection = { instanceId: "replay", model: "sample" };
const settings = {
  name: "Office",
  purpose: "Collect updates",
  instructions: "Ask each Owner for a summary.",
  allowedProjects: ["one", "two"],
  role: { kind: "bot", rights: ["status", "direct", "readResult", "cancelOwn"] },
  route: { primary: selection, mode: "off", candidates: [] },
  limits: {
    queuedPerConversation: 8,
    queuedPerBot: 50,
    activePerBot: 1,
    startsPerDay: 30,
    activeMinutes: 10,
  },
  triggers: [],
  delivery: "deva_only",
};
const command = { commandId: "command", botId: "bot" };
const decision = {
  commandId: "command",
  decisionId: "choice",
  expectedRevision: 1,
  digest: "display",
  optionId: "once",
};

describe("Bot protocol compatibility", () => {
  it("keeps legacy thread, queue and role identities", () => {
    const thread = decodeThread({
      id: "owner",
      projectId: "one",
      createdBy: "user",
      creationSource: "web",
      title: "Office",
      modelSelection: selection,
      providerInstanceId: "replay",
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "owner" },
      forkedFrom: null,
      hierarchyRole: "owner",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      deletedAt: null,
    });
    expect(thread.hierarchyRole).toBe("owner");
    expect(thread.lineage.parentThreadId).toBeNull();
    const queue = {
      sequence: 1,
      counts: { openNeedsYou: 0, openWaits: 0, activeDecisions: 1 },
      waits: [],
      needsYou: [],
      decisions: [
        {
          id: "decision",
          threadId: "owner",
          projectId: "one",
          sourceNeedsYouId: null,
          actor: "user",
          category: "other",
          title: "Office",
          chosenOption: "once",
          rationale: "",
          alternatives: [],
          reversible: false,
          visualArtifact: null,
          status: "active",
          version: 1,
          overrideChoice: null,
          overrideNote: null,
          overriddenAt: null,
          steerStatus: "none",
          steerDelivery: null,
          steerRunId: null,
          steerError: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
    };
    expect(decodeCoordinatorQueueSnapshot(queue)).toEqual(queue);
    expect(CoordinatorDecisionActor.literals).toEqual(["agent", "user"]);
    expect(GOVERNANCE_ROLE_IDS).toEqual([
      "none",
      "owner",
      "orch",
      "worker",
      "reviewer",
      "answerer",
    ]);
    expect(THREAD_HIERARCHY_ROLES).toEqual([
      "answerer",
      "owner",
      "orch",
      "build",
      "fix",
      "test",
      "review",
      "diagnose",
      "plan",
      "research",
      "ops",
      "scratch",
      "worker",
      "custom",
    ]);
  });
  it("hides unsupported methods and keeps the live group unchanged", () => {
    const decode = Schema.decodeUnknownSync(ExecutionEnvironmentCapabilities);
    const old = decode({ repositoryIdentity: true });
    expect(old).toEqual({ repositoryIdentity: true });
    const future = decode({ bots: { version: 2, core: true } });
    const core = decode({ bots: { version: 1, core: true } }).bots;
    expect(new Set(BotRpcGroup.requests.keys())).toEqual(new Set(Object.values(BOT_WS_METHODS)));
    for (const method of Object.values(BOT_WS_METHODS)) {
      expect(WsRpcGroup.requests.has(method)).toBe(false);
      expect(supportsBotMethod(old.bots, method)).toBe(false);
      expect(supportsBotMethod(future.bots, method)).toBe(false);
      expect(supportsBotMethod({ version: 1 }, method)).toBe(false);
      expect(CLIENT_GUARDED_RPC_SCOPES[method]).toBeDefined();
    }
    expect(supportsBotMethod(core, WS_METHODS.botsSend)).toBe(true);
    expect(supportsBotMethod(core, WS_METHODS.botsMemoryList)).toBe(false);
    expect(supportsBotMethod(core, WS_METHODS.botsDirectOwner)).toBe(false);
    expect(supportsBotMethod({ version: 1, dmDecisions: true }, WS_METHODS.botsDecide)).toBe(false);
    expect(supportsBotMethod({ version: 1, nativeDecisions: true }, WS_METHODS.botsDecide)).toBe(
      true,
    );
  });
  it("reserves separate read, detail, operate and management scopes", () => {
    expect(clientRpcRequiredScopes("bots.list", {})).toEqual(["orchestration:read"]);
    expect(clientRpcRequiredScopes("bots.memory.get", {})).toEqual([
      "orchestration:read",
      "orchestration:operate",
    ]);
    expect(clientRpcRequiredScopes("bots.decide", decision)).toEqual(["orchestration:operate"]);
    for (const method of ["bots.linkOwner", "bots.preview", "bots.memory.purge"]) {
      expect(clientRpcRequiredScopes(method, {})).toEqual([
        "orchestration:operate",
        "settings:write",
      ]);
    }
  });
});

describe("Bot records", () => {
  it("round-trips two Owners with one isolated memory store and distinct conversations", () => {
    const fixture = Schema.Struct({
      definition: Bot.BotDefinition,
      owners: Schema.Array(Bot.BotOwnerLink),
      origins: Schema.Array(Bot.BotOrigin),
    });
    const memory = { storeId: "private", generation: 1, revision: 2 };
    const input = {
      definition: {
        ref,
        revision: 1,
        state: "draft",
        ...settings,
        resources: { memory, computer: { kind: "unassigned" } },
      },
      owners: settings.allowedProjects.map((projectId) => ({
        linkId: projectId,
        botId: ref.botId,
        environmentId: ref.homeEnvironmentId,
        projectId,
        ownerThreadId: "owner-" + projectId,
        rights: settings.role.rights,
        revision: 1,
        incarnation: "first",
        epoch: 0,
        constitutionRevision: 0,
        policyDigest: "policy",
        state: "active",
        expiresAt: now,
      })),
      origins: [1, 3].map((generation) => ({
        kind: "bot",
        ref,
        conversationId: "chat-" + generation,
        generation,
        audienceId: "private",
      })),
    };
    const decoded = Schema.decodeUnknownSync(fixture)(input);
    expect(Schema.encodeSync(fixture)(decoded)).toEqual({
      ...input,
      definition: {
        ...input.definition,
        resources: {
          ...input.definition.resources,
          memory: { ...memory, recall: true, learning: "private_auto" },
        },
      },
    });
    expect(
      decodeBotResources({
        memory: { ...memory, learning: "off" },
        computer: { kind: "host", environmentId: "home" },
      }).memory.recall,
    ).toBe(true);
  });
  it("keeps live session references out of decision cards and rejects ambiguous options", () => {
    const target = {
      kind: "runtime",
      environmentId: "home",
      threadId: "owner",
      runId: "run",
      nodeId: "node",
      turnId: "turn",
      requestId: "request",
      providerSessionId: "session",
    };
    const offer = {
      ref,
      decisionId: "choice",
      revision: 1,
      digest: "display",
      expiresAt: now,
      target,
      botRevision: 1,
      policyRevision: 0,
      epoch: 0,
      audienceId: "private",
      memoryGeneration: 1,
      consequences: "Send the brief",
      status: "pending",
      options: [{ optionId: "once", label: "Allow once", decision: "accept" }],
    };
    const decode = Schema.decodeUnknownSync(Bot.BotDecisionOffer);
    const card = Schema.decodeUnknownSync(Bot.BotDecisionCard);
    expect(decode(offer).target).toEqual(target);
    expect(() => decode({ ...offer, options: [...offer.options, ...offer.options] })).toThrow();
    const visible = card({
      ...offer,
      requester: "Office",
      operation: "Send",
      scope: "Once",
      destination: "Owner",
    });
    expect(visible.target).not.toHaveProperty("providerSessionId");
    expect(visible).not.toHaveProperty("epoch");
  });
  it("binds verified decisions to one complete DM identity", () => {
    const principal = {
      kind: "verifiedDm",
      grantor: "person",
      ref,
      platform: "chat",
      installation: "install",
      tenant: "tenant",
      bindingId: "binding",
      incarnation: "first",
      sender: "sender",
      chat: "private",
      topic: null,
      grantRevision: 1,
      expiresAt: now,
      actions: ["owner_brief"],
      destinations: ["owner"],
      messageId: "message",
      eventId: "event",
    };
    const decode = Schema.decodeUnknownSync(Bot.BotDecisionPrincipal);
    expect(encodeBotDecisionPrincipal(decode(principal))).toEqual(principal);
    for (const key of [
      "tenant",
      "installation",
      "incarnation",
      "sender",
      "chat",
      "topic",
      "grantRevision",
      "expiresAt",
    ]) {
      expect(() => decode({ ...principal, [key]: undefined })).toThrow();
    }
    expect(() => decode({ ...principal, actions: ["merge"] })).toThrow();
  });
});

describe("Bot command boundaries", () => {
  it("accepts only the five decision fields through the wire codec", () => {
    const rpc = BotRpcGroup.requests.get(WS_METHODS.botsDecide);
    if (!rpc) throw new Error("Missing decision method");
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(rpc.payloadSchema));
    expect(decode(decision)).toEqual(decision);
    for (const key of Object.keys(decision))
      expect(() => decode({ ...decision, [key]: undefined })).toThrow();
    for (const key of [
      "actor",
      "destination",
      "target",
      "principal",
      "grantProof",
      "providerSessionId",
      "option",
      "botId",
    ]) {
      expect(() => decode({ ...decision, [key]: "extra" }), key).toThrow();
    }
  });
  it("refuses supplied actors, execution context and provider references", () => {
    const send = { ...command, conversation: "new", text: "Status" };
    const decode = decodeBotSendInput;
    expect(decode(send)).toEqual(send);
    for (const key of [
      "createdBy",
      "creationSource",
      "source",
      "origin",
      "execution",
      "providerSessionId",
      "audienceId",
      "epoch",
      "mergeOverride",
    ]) {
      expect(() => decode({ ...send, [key]: "extra" }), key).toThrow();
    }
    expect(() =>
      decode({ ...send, conversation: { conversationId: "first", generation: 1, source: "web" } }),
    ).toThrow();
    expect(() => decodeBotResetConversationInput({ ...command, conversation: "new" })).toThrow();
    const direct = { ...command, linkId: "link", linkRevision: 1, brief: "Status" };
    expect(decodeBotDirectOwnerInput(direct)).toEqual(direct);
    expect(() => decodeBotDirectOwnerInput({ ...direct, brief: "界".repeat(342) })).toThrow();
    const confirm = Schema.decodeUnknownSync(Bot.BotMemoryConfirmInput);
    const recovery = { ...command, generation: 3, expectedRevision: 2, archiveId: "copy" };
    expect(confirm(recovery)).toEqual(recovery);
    expect(() => confirm({ ...recovery, recoveryKey: "extra" })).toThrow();
    expect(() => confirm({ ...recovery, confirmationDigest: "earlier" })).toThrow();
    expect(() => decodeBotDirectOwnerInput({ ...direct, ownerThreadId: "other" })).toThrow();
  });
  it("rejects nested store paths, proofs and unknown permissions during creation and edits", () => {
    const create = Schema.decodeUnknownSync(Bot.BotCreateInput);
    const update = Schema.decodeUnknownSync(Bot.BotUpdateInput);
    const valid = { commandId: command.commandId, settings };
    const encode = Schema.encodeSync(Bot.BotCreateInput);
    expect(encode(create(valid))).toEqual(valid);
    for (const extra of [
      { resources: { memory: { storeId: "other" } } },
      { memory: { path: "other" } },
      { memory: { storeId: "other" } },
      { computer: { kind: "unassigned", path: "other" } },
      { role: { ...settings.role, grantProof: "proof" } },
      { role: { kind: "bot", rights: ["merge"] } },
      { route: { ...settings.route, primary: { ...selection, providerSessionId: "other" } } },
    ]) {
      expect(() => create({ ...valid, settings: { ...settings, ...extra } })).toThrow();
      expect(() => update({ ...command, expectedRevision: 1, patch: extra })).toThrow();
    }
    const owner = {
      ...command,
      expectedRevision: 1,
      environmentId: "home",
      projectId: "one",
      ownerThreadId: "owner",
      constitutionRevision: 0,
      rights: ["status"],
    };
    const link = Schema.decodeUnknownSync(Bot.BotLinkOwnerInput);
    expect(link(owner)).toEqual(owner);
    expect(() => link({ ...owner, rights: ["status", "spawn"] })).toThrow();
    expect(() => link({ ...owner, policyDigest: "proof" })).toThrow();
    expect(() =>
      decodeBotSetStateInput({
        ...command,
        expectedRevision: 1,
        state: "active",
      }),
    ).toThrow();
  });
  it("checks UTF-8 budgets and the displayed memory and fact revisions", () => {
    const save = Schema.decodeUnknownSync(Bot.BotMemorySaveInput);
    const valid = { ...command, generation: 1, expectedRevision: 2, text: "界".repeat(682) };
    expect(save(valid)).toEqual(valid);
    expect(() => save({ ...valid, text: valid.text + "界" })).toThrow();
    expect(() => save({ ...valid, storePath: "other" })).toThrow();
    expect(() => save({ ...valid, sourceRunId: "run" })).toThrow();
    expect(() => decodeBotMemoryEditInput({ ...valid, factId: "fact" })).toThrow();
    expect(() =>
      decodeBotSendInput({
        ...command,
        conversation: "new",
        text: "界".repeat(5500),
      }),
    ).toThrow();
  });
});
