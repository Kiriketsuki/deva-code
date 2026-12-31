import {
  AuthSessionId,
  BotAudienceId,
  BotDecisionId,
  BotOptionId,
  BotId,
  CommandId,
  EnvironmentId,
  type BotChange,
  type BotSubscribeInput,
  type BotCapabilities,
} from "@deva/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createBotEnvironmentAtoms } from "./bots.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

const home = EnvironmentId.make("home");
const principal = AuthSessionId.make("interactive:operator");
const botId = BotId.make("office");
const scope = {
  principal,
  homeEnvironmentId: home,
  botId,
  audienceId: BotAudienceId.make("private"),
  generation: 1,
};
const enabled = {
  version: 1,
  core: true,
  privateMemory: true,
  nativeDecisions: true,
  ownerLinks: true,
} as const;
const fixture = Effect.fn("fixture")(function* (bots: BotCapabilities | undefined, online = true) {
  const frames = yield* Queue.unbounded<BotChange>();
  const subscriptions: BotSubscribeInput[] = [];
  const reads: string[] = [];
  const writes: string[] = [];
  let denied = false;
  const commandId = CommandId.make("once");
  const receipt = { commandId, outcome: "applied" };
  const socket = {
    client: {
      "bots.subscribe": (input: BotSubscribeInput) => {
        subscriptions.push(input);
        return Stream.fromQueue(frames);
      },
      "bots.get": () =>
        Effect.succeed({
          ref: { botId, homeEnvironmentId: home },
          audienceId: scope.audienceId,
          resources: { memory: { generation: 1 } },
          name: "Office",
        }),
      "bots.memory.list": () => {
        reads.push("memory");
        return Effect.succeed({ items: [{ factId: "fact" }], sequence: 1 });
      },
      "bots.list": ({ cursor }: { cursor?: string }) => {
        reads.push(cursor ?? "first");
        if (denied) return Effect.fail({ _tag: "BotError", reason: "source_denied" });
        return Effect.succeed({
          sequence: 3,
          items: [{ name: "Office", revision: reads.length }],
          ...(!cursor ? { nextCursor: "next" } : {}),
        });
      },
      "bots.decide": () =>
        Effect.suspend(() => {
          writes.push("decision");
          return Effect.fail(
            new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({
                message: "closed",
                cause: new Error("closed"),
              }),
            }),
          );
        }),
      "bots.receipt": ({ method, commandId }: { method: string; commandId: string }) => {
        reads.push(method + "." + commandId);
        return Effect.succeed(receipt);
      },
    },
  } as unknown as RpcSession;
  const supervisor = {
    target: { environmentId: home, label: "Office" },
    session: yield* SubscriptionRef.make(Option.some(socket)),
  } as unknown as EnvironmentSupervisor["Service"];
  const run: EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor, supervisor);
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry, { run } as EnvironmentRegistry["Service"]),
  );
  const sessions = createEnvironmentSessionAtoms(runtime);
  const active = Atom.make(online);
  const atoms = createBotEnvironmentAtoms(runtime, active);
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() =>
      AtomRegistry.make({
        initialValues: [
          [
            sessions.initialConfigValueAtom(home),
            { environment: { environmentId: home, capabilities: { bots } } },
            { skipInitialRun: true },
          ],
          [
            sessions.sessionStateAtom(home),
            AsyncResult.success({
              authenticated: true,
              sessionId: principal,
              scopes: ["orchestration:read", "orchestration:operate", "settings:write"],
            }),
            { skipInitialRun: true },
          ],
          [
            sessions.transportSessionAtom(home),
            AsyncResult.success(Option.some(socket)),
            { skipInitialRun: true },
          ],
        ],
      }),
    ),
    (reg) => Effect.sync(() => reg.dispose()),
  );
  const client = atoms.forPrincipal(home, principal);
  return {
    active,
    atoms,
    client,
    registry,
    frames,
    reads,
    writes,
    receipt,
    subscriptions,
    deny: () => {
      denied = true;
    },
  };
});

it.effect(
  "keeps drafts separate across every private dimension and makes no inactive or legacy calls",
  () =>
    Effect.gen(function* () {
      for (const [capabilities, online] of [
        [undefined, true],
        [{ version: 1, core: false }, true],
        [enabled, false],
      ] as const) {
        const { registry, atoms, client, subscriptions, reads, writes } = yield* fixture(
          capabilities,
          online,
        );
        yield* AtomRegistry.mount(registry, client.counts);
        yield* AtomRegistry.mount(registry, client.pages("bots.list", {}).atom);
        registry.set(atoms.draftAtom(scope), "draft");
        for (const change of [
          { principal: AuthSessionId.make("other") },
          { homeEnvironmentId: EnvironmentId.make("other") },
          { botId: BotId.make("other") },
          { audienceId: BotAudienceId.make("other") },
          { generation: 2 },
        ]) {
          expect(registry.get(atoms.draftAtom({ ...scope, ...change }))).toBe("");
        }
        expect(registry.get(atoms.draftAtom(scope))).toBe("draft");
        for (const method of [
          "bots.decide",
          "bots.linkOwner",
          "bots.unlinkOwner",
          "bots.setState",
          "bots.memory.purge",
          "bots.memory.clear",
          "bots.memory.restore",
          "bots.send",
        ] as const) {
          const action = client.mutate(method);
          expect(registry.get(action.permissionAtom)).toBe(false);
          expect(
            yield* Effect.isFailure(
              action.run(registry, {
                botId,
                commandId: CommandId.make("draft"),
                conversation: "new",
                text: "draft",
              }),
            ),
          ).toBe(true);
        }
        expect([subscriptions, reads, writes]).toEqual([[], [], []]);
      }
    }),
);

it.effect("recovers a lost decision reply by receipt without repeating the choice", () =>
  Effect.gen(function* () {
    const { client, registry, receipt, writes, reads, active } = yield* fixture(enabled);
    const decide = client.mutate("bots.decide");
    yield* AtomRegistry.mount(registry, decide.permissionAtom);
    expect(registry.get(decide.permissionAtom)).toBe(true);
    expect(
      yield* decide.run(registry, {
        commandId: receipt.commandId,
        decisionId: BotDecisionId.make("choice"),
        expectedRevision: 1,
        digest: "digest",
        optionId: BotOptionId.make("allow"),
      }),
    ).toEqual(receipt);
    registry.set(active, false);
    registry.set(active, true);
    expect(writes).toEqual(["decision"]);
    expect(reads).toEqual(["bots.decide.once"]);
  }),
);

it.effect("resumes a partial page and discards it on gaps, access loss and account changes", () =>
  Effect.gen(function* () {
    const { client, registry, reads, frames, atoms, deny, subscriptions, active } =
      yield* fixture(enabled);
    const page = client.pages("bots.list", {});
    const values = yield* Queue.unbounded<string>();
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        registry.subscribe(
          page.atom,
          (value) => {
            if (value?.value) Queue.offerUnsafe(values, String(value.value.items.length));
            if (value?.error) Queue.offerUnsafe(values, value.error);
          },
          { immediate: true },
        ),
      ),
      (stop) => Effect.sync(stop),
    );
    expect(yield* Queue.take(values)).toBe("1");
    page.more(registry);
    expect(yield* Queue.take(values)).toBe("2");
    expect(reads).toEqual(["first", "next"]);
    yield* Queue.offerAll(frames, [
      { kind: "reset", sequence: 4 },
      { kind: "reset", sequence: 2 },
      { kind: "reset", sequence: 4 },
    ]);
    expect(yield* Queue.take(values)).toBe("1");
    expect(registry.get(client.changes)?.sequence).toBe(4);
    const other = atoms.forPrincipal(home, AuthSessionId.make("other"));
    expect(registry.get(other.pages("bots.list", {}).atom)).toBeNull();
    deny();
    yield* Queue.offer(frames, { kind: "reset", sequence: 3 });
    yield* Queue.offer(frames, { kind: "reset", sequence: 5 });
    expect(yield* Queue.take(values)).toBe("source_denied");
    expect(registry.get(page.atom)?.value).toBeUndefined();
    expect(reads).toEqual(["first", "next", "first", "first"]);
    expect(subscriptions).toEqual([{ view: "changes", afterSequence: 0 }]);
    registry.set(active, false);
    expect(registry.get(page.atom)).toBeNull();
    registry.set(active, true);
    expect(registry.get(page.atom)?.value).toBeUndefined();
    expect(subscriptions.at(-1)).toEqual({ view: "changes", afterSequence: 5 });
  }),
);

it.effect(
  "reads private pages only for the current principal, home, Bot, audience and generation",
  () =>
    Effect.gen(function* () {
      const { client, registry, atoms, reads, active } = yield* fixture(enabled);
      const page = (target: typeof scope) =>
        atoms
          .forPrincipal(target.homeEnvironmentId, target.principal)
          .forBot(target.botId, target.audienceId, target.generation)
          .pages("bots.memory.list", { botId, expectedRevision: 1, generation: target.generation })
          .atom;
      const facts = page(scope);
      yield* AtomRegistry.mount(registry, facts);
      expect(registry.get(facts)?.value?.items).toEqual([{ factId: "fact" }]);
      for (const change of [
        { principal: AuthSessionId.make("other") },
        { homeEnvironmentId: EnvironmentId.make("other") },
        { botId: BotId.make("other") },
        { audienceId: BotAudienceId.make("other") },
        { generation: 2 },
      ]) {
        expect(registry.get(page({ ...scope, ...change }))?.value).toBeUndefined();
      }
      expect(reads).toEqual(["memory"]);
      registry.set(active, false);
      expect(registry.get(facts)).toBeNull();
      expect(registry.get(client.profile(botId))).toBeNull();
    }),
);
