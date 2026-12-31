import {
  type AuthSessionId,
  type BotAudienceId,
  type BotChange,
  type BotError,
  type BotId,
  type BotRpcMethod,
  type BotReceipt,
  type BotDirectory,
  type BotInbox,
  type BotOwners,
  type BotAudit,
  type BotInvocations,
  type BotFacts,
  type EnvironmentId,
  type CommandId,
  WS_METHODS,
  supportsBotMethod,
  clientRpcRequiredScopes,
  sessionGrantsScope,
  BotReason,
} from "@deva/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { botChanges } from "../rpc/bots.ts";
import { type EnvironmentRpcInput, isLostTransportCause } from "../rpc/client.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

export { memoryActions, memoryNotice, type MemoryPreview, type MemoryMethod } from "./botMemory.ts";

type Method = Exclude<BotRpcMethod, "bots.subscribe">;
type Pages =
  | "bots.list"
  | "bots.inbox"
  | "bots.listInvocations"
  | "bots.listOwners"
  | "bots.audit"
  | "bots.memory.list";
type Read =
  | Pages
  | "bots.get"
  | "bots.getAction"
  | "bots.getInvocation"
  | "bots.getDirective"
  | "bots.memory.get"
  | "bots.counts"
  | "bots.receipt";
type Registry = AtomRegistry.AtomRegistry;
export interface BotCacheScope {
  readonly principal: AuthSessionId;
  readonly homeEnvironmentId: EnvironmentId;
  readonly botId: BotId;
  readonly audienceId: BotAudienceId;
  readonly generation: number;
}

const validReason = Schema.is(BotReason);
function reason(cause: Cause.Cause<unknown>): BotError["reason"] {
  const error = Option.getOrNull(Cause.findErrorOption(cause));
  if (error && typeof error === "object" && "_tag" in error) {
    if (error._tag === "EnvironmentAuthorizationError") return "source_denied";
    if (error._tag === "BotError" && "reason" in error && validReason(error.reason))
      return error.reason;
  }
  return "unavailable";
}
const denied = { _tag: "BotError", reason: "source_denied" } as const;

export function createBotEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  active: Atom.Atom<boolean>,
) {
  const sessions = createEnvironmentSessionAtoms(runtime);
  const drafts = Atom.family((_key: string) => Atom.make("").pipe(Atom.keepAlive));
  const draftAtom = (scope: BotCacheScope) =>
    drafts(
      JSON.stringify([
        scope.principal,
        scope.homeEnvironmentId,
        scope.botId,
        scope.audienceId,
        scope.generation,
      ]),
    );
  const home = Atom.family((environmentId: EnvironmentId) =>
    Atom.family((principal: AuthSessionId) => {
      const connection = Atom.make((get) => {
        if (!get(active)) return null;
        const config = get(sessions.initialConfigValueAtom(environmentId));
        const bots = config?.environment.capabilities.bots;
        if (config?.environment.environmentId !== environmentId || bots?.core !== true) return null;
        const auth = get(sessions.sessionStateAtom(environmentId));
        const socket = get(sessions.transportSessionAtom(environmentId));
        if (
          auth._tag !== "Success" ||
          auth.waiting ||
          !auth.value.authenticated ||
          auth.value.sessionId !== principal ||
          socket._tag !== "Success" ||
          Option.isNone(socket.value)
        )
          return null;
        return { socket: socket.value.value, bots, auth: auth.value };
      });
      const permitted = Atom.family((tag: BotRpcMethod) =>
        Atom.make((get) => {
          const live = get(connection);
          return (
            !!live &&
            supportsBotMethod(live.bots, tag) &&
            clientRpcRequiredScopes(tag, {}).every((scope) => sessionGrantsScope(live.auth, scope))
          );
        }),
      );
      const stream = Atom.family((view: "counts" | "changes") => {
        const sequence = new WeakMap<Registry, number>();
        const source = Atom.make((get) => {
          const live = get(connection);
          if (!live || !get(permitted(WS_METHODS.botsSubscribe))) return Stream.succeed(null);
          const registry = get.registry;
          return botChanges(live.socket, {
            view,
            afterSequence: view === "counts" ? 0 : (sequence.get(registry) ?? 0),
          }).pipe(
            Stream.map((frame) => {
              if (registry.get(connection) !== live) return null;
              sequence.set(registry, frame.sequence);
              return { live, frame };
            }),
          );
        }).pipe(Atom.setIdleTTL(0));
        const failed = Atom.make((get) => get(source)._tag === "Failure");
        const frame = Atom.make((get): BotChange | null => {
          const live = get(connection);
          if (!live) return null;
          const result = get(source);
          if (result._tag !== "Success" || result.value?.live !== live) return null;
          return result.value.frame;
        }).pipe(Atom.setIdleTTL(0));
        return { failed, frame };
      });
      const refresh = Atom.make(0);
      const { frame: changes, failed } = stream("changes");
      const invalidate = (registry: Registry) => registry.set(refresh, registry.get(refresh) + 1);

      function command<T extends Method>(tag: T) {
        const guarded = createEnvironmentRpcCommand(runtime, { tag, label: "bot:" + tag });
        const permissionAtom = Atom.make(
          (get) => get(permitted(tag)) && get(guarded.permissionAtom(environmentId)),
        );
        const run = Effect.fn("BotClient.run")(function* (
          registry: Registry,
          input: EnvironmentRpcInput<T>,
        ) {
          const live = registry.get(connection);
          if (!live || !registry.get(permissionAtom)) return yield* Effect.fail(denied);
          // Pin both sides of the asynchronous permission check to the same socket.
          const scoped = createEnvironmentRpcCommand(runtime, {
            tag,
            label: guarded.label,
            session: live.socket,
          });
          const value = yield* scoped.run(registry, { environmentId, input });
          if (registry.get(connection) !== live) return yield* Effect.fail(denied);
          return value;
        });
        return { permissionAtom, run };
      }
      const receipt = command(WS_METHODS.botsReceipt);
      function mutate<T extends Exclude<Method, Read>>(tag: T) {
        const action = command(tag);
        const run = Effect.fn("BotClient.mutate")(function* (
          registry: Registry,
          input: EnvironmentRpcInput<T>,
        ) {
          const result = yield* action.run(registry, input).pipe(
            Effect.catchCause((cause): Effect.Effect<BotReceipt, BotError> => {
              if (
                isLostTransportCause(cause) &&
                !Cause.hasInterruptsOnly(cause) &&
                "commandId" in input &&
                tag !== WS_METHODS.botsMemoryConfirm
              ) {
                return receipt
                  .run(registry, { method: tag, commandId: input.commandId as CommandId })
                  .pipe(
                    Effect.mapError(
                      () => ({ _tag: "BotError", reason: "execution_uncertain" }) as const,
                    ),
                  );
              }
              return Effect.fail({ _tag: "BotError", reason: reason(cause) });
            }),
            // A preview changes no projection. Keep its requesting dialog mounted.
            Effect.ensuring(
              tag === WS_METHODS.botsMemoryConfirm
                ? Effect.void
                : Effect.sync(() => invalidate(registry)),
            ),
          );
          return result;
        });
        return { permissionAtom: action.permissionAtom, run };
      }

      function query<T extends Read>(
        tag: T,
        input: EnvironmentRpcInput<T>,
        guard?: Atom.Atom<boolean>,
      ) {
        const action = command(tag);
        const atom = Atom.make((get) => {
          const live = get(connection);
          const version = get(refresh);
          const frame = get(changes);
          if (!live || get(failed) || !get(action.permissionAtom) || (guard && !get(guard)))
            return Effect.succeed(null);
          return action
            .run(get.registry, input)
            .pipe(Effect.map((value) => ({ live, version, frame, value })));
        }).pipe(Atom.setIdleTTL(0));
        return Atom.make((get) => {
          const result = get(atom);
          if (result._tag === "Failure") return { error: reason(result.cause) };
          if (result._tag !== "Success" || result.waiting) return null;
          const data = result.value;
          if (
            !data ||
            data.live !== get.once(connection) ||
            data.version !== get.once(refresh) ||
            data.frame !== get.once(changes)
          )
            return null;
          return { value: data.value };
        }).pipe(Atom.setIdleTTL(0));
      }

      function pages<T extends Pages>(
        tag: T,
        input: EnvironmentRpcInput<T>,
        guard?: Atom.Atom<boolean>,
      ) {
        type Page = {
          "bots.list": BotDirectory;
          "bots.inbox": BotInbox;
          "bots.listInvocations": BotInvocations;
          "bots.listOwners": BotOwners;
          "bots.audit": BotAudit;
          "bots.memory.list": BotFacts;
        }[T];
        const action = command(tag);
        const request = Atom.make(0);
        const page = Atom.make((get) => {
          const live = get(connection);
          const frame = get(changes);
          const version = get(refresh);
          const step = get(request);
          const previous = Option.getOrNull(
            get.self<
              AsyncResult.AsyncResult<
                {
                  live: typeof live;
                  frame: BotChange | null;
                  version: number;
                  step: number;
                  value: Page;
                } | null,
                unknown
              >
            >(),
          );
          const last = previous?._tag === "Success" ? previous.value : null;
          const prior =
            last &&
            last.live === live &&
            last.version === version &&
            last.frame === frame &&
            last.step < step
              ? last.value
              : null;
          if (!live || get(failed) || !get(action.permissionAtom) || (guard && !get(guard)))
            return Effect.succeed(null);
          const registry = get.registry;
          return Effect.gen(function* () {
            const next = prior?.nextCursor;
            const loaded = (yield* action
              .run(registry, next ? { ...input, cursor: next } : input)
              .pipe(
                Effect.catchCauseIf(
                  (cause) =>
                    !!next &&
                    ["revision_conflict", "approval_stale", "generation_conflict"].includes(
                      reason(cause),
                    ),
                  () => Effect.succeed(null),
                ),
              )) as Page | null;
            const value =
              loaded === null
                ? ((yield* action.run(registry, input)) as Page)
                : prior && next
                  ? ({ ...loaded, items: [...prior.items, ...loaded.items] } as Page)
                  : loaded;
            return { live, frame, version, step, value };
          });
        }).pipe(Atom.setIdleTTL(0));
        const atom = Atom.make((get) => {
          const result = get(page);
          if (result._tag === "Failure") return { error: reason(result.cause) };
          if (result._tag !== "Success" || result.waiting) return null;
          const data = result.value;
          if (
            !data ||
            data.live !== get.once(connection) ||
            data.version !== get.once(refresh) ||
            data.frame !== get.once(changes)
          )
            return null;
          return { value: data.value };
        }).pipe(Atom.setIdleTTL(0));
        return {
          atom,
          more: (registry: Registry) => {
            if (registry.get(atom)?.value?.nextCursor)
              registry.set(request, registry.get(request) + 1);
          },
        };
      }
      const profile = Atom.family((botId: BotId) => query(WS_METHODS.botsGet, { botId }));
      const privateViews = Atom.family((botId: BotId) =>
        Atom.family((audienceId: BotAudienceId) =>
          Atom.family((generation: number) => {
            const current = Atom.make((get) => {
              const value = get(profile(botId))?.value;
              return (
                value?.ref.homeEnvironmentId === environmentId &&
                value.ref.botId === botId &&
                value.audienceId === audienceId &&
                value.resources.memory.generation === generation
              );
            });
            const guard = (input: { botId: BotId; generation?: number }) =>
              Atom.make(
                (get) =>
                  input.botId === botId &&
                  (input.generation === undefined || input.generation === generation) &&
                  get(current),
              );
            return {
              query: <
                T extends
                  | "bots.getInvocation"
                  | "bots.getAction"
                  | "bots.getDirective"
                  | "bots.memory.get",
              >(
                tag: T,
                input: EnvironmentRpcInput<T>,
              ) => query(tag, input, guard(input)),
              pages: <T extends Exclude<Pages, "bots.list" | "bots.inbox">>(
                tag: T,
                input: EnvironmentRpcInput<T>,
              ) => pages(tag, input, guard(input)),
            };
          }),
        ),
      );
      return {
        profile,
        forBot: (botId: BotId, audienceId: BotAudienceId, generation: number) =>
          privateViews(botId)(audienceId)(generation),
        pages: <T extends "bots.list" | "bots.inbox">(tag: T, input: EnvironmentRpcInput<T>) =>
          pages(tag, input),
        recover: (method: Method, commandId: CommandId) =>
          query(WS_METHODS.botsReceipt, { method, commandId }),
        mutate,
        changes,
        counts: stream("counts").frame,
        invalidate,
      };
    }),
  );
  return {
    draftAtom,
    forPrincipal: (environmentId: EnvironmentId, principal: AuthSessionId) =>
      home(environmentId)(principal),
  };
}
