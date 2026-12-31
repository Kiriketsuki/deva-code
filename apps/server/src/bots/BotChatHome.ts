import {
  AuthSessionId,
  type BotCapabilities,
  type BotInvocationId,
  type EnvironmentId,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

import { sessionIssuance } from "../auth/SessionStore.ts";
import { AuthSessionRepository } from "../persistence/AuthSessions.ts";
import * as BotAdmission from "./BotAdmission.ts";
import * as BotChatRecords from "./BotChatRecords.ts";
import * as BotComputer from "./BotComputer.ts";
import * as BotDecisions from "./BotDecisions.ts";
import * as BotDirectiveGuard from "./BotDirectiveGuard.ts";
import * as BotDirectives from "./BotDirectives.ts";
import * as BotLearning from "./BotLearning.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotMemoryControls from "./BotMemoryControls.ts";
import * as BotProviderSessions from "./BotProviderSessions.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import { bounded } from "./botMemoryViews.ts";

type Memory = Parameters<typeof BotMemoryControls.layer>[0];
export interface Home extends ParametersOfService, Omit<Memory, "invocation" | "resolve"> {
  readonly capabilities?: BotCapabilities;
  readonly decisions?: NonNullable<Parameters<typeof BotDecisions.layer>[0]["decisions"]>;
  readonly home: EnvironmentId;
  readonly locations: Parameters<typeof BotMemory.layer>[0];
  readonly binding: Parameters<typeof BotAdmission.layer>[0]["binding"];
  readonly computer: Parameters<typeof BotComputer.layer>[0];
}
type ParametersOfService = Parameters<typeof BotService.layer>[0];

export const configuration = Context.Reference<Home | undefined>("deva/bots/BotChatHome", {
  defaultValue: () => undefined,
});

export class ChatWakes extends Context.Service<ChatWakes, Queue.Queue<BotInvocationId>>()(
  "deva/bots/BotChatHome/ChatWakes",
) {}

export const layer = (options: Home) => {
  const admission = Layer.unwrap(
    Effect.gen(function* () {
      const guard = yield* BotDirectiveGuard.make();
      const service = yield* BotService.BotService;
      const queue = yield* Queue.dropping<BotInvocationId>(64);
      return Layer.merge(
        Layer.succeed(ChatWakes, queue),
        BotAdmission.layer({
          resolve: service.resolve,
          directive: guard.check,
          privateWorker: true,
          binding: Effect.fn("BotChatHome.binding")(function* (source, scopes) {
            if (
              source.source !== "web" &&
              source.source !== "mobile" &&
              source.source !== "directive"
            )
              return;
            const binding = yield* options.binding(source, scopes);
            const access = yield* options.scope(
              { homeEnvironmentId: options.home, botId: source.botId },
              source.principalId,
            );
            if (
              !binding?.computerGeneration ||
              binding.target.strategy !== "local" ||
              !access ||
              access.audienceId !== binding.audienceId ||
              !access.projects.includes(binding.target.projectId)
            )
              return;
            if (source.source === "directive") {
              if (!source.link) return;
              const [owner] = yield* guard.owners.read(
                options.home,
                source.botId,
                source.link.linkId,
              );
              if (
                !owner ||
                owner.state !== "active" ||
                owner.revision !== source.link.linkRevision ||
                owner.projectId !== binding.target.projectId ||
                owner.environmentId !== options.home ||
                owner.policyDigest !== binding.policyDigest
              )
                return;
              return {
                ...binding,
                ownerThreadId: owner.ownerThreadId,
                incarnation: owner.incarnation,
                grantRevision: access.grantRevision,
              };
            }
            return { ...binding, grantRevision: access.grantRevision };
          }),
          wake: (id) => Queue.offer(queue, id).pipe(Effect.asVoid),
        }),
      );
    }),
  );
  const records = BotChatRecords.layer.pipe(Layer.provideMerge(admission));
  const views = Layer.unwrap(
    Effect.gen(function* () {
      const { turn, invocation } = yield* BotChatRecords.BotChatRecords;
      return BotMemoryControls.layer({ ...options, invocation }).pipe(
        Layer.provideMerge(BotLearning.layer({ ...options, turn })),
      );
    }),
  );
  const sessions = Layer.unwrap(
    Effect.gen(function* () {
      const queue = yield* ChatWakes;
      const operators = yield* AuthSessionRepository;
      const ledger = yield* BotAdmission.BotAdmission;
      return BotProviderSessions.layer(
        Effect.fn("BotChatHome.operator")(function* (grant) {
          const row = yield* ledger.read(grant.context.invocationId);
          if (row.fence !== grant.context.fence || row.threadId !== grant.threadId) return;
          yield* ledger.validate(row);
          const sessionId = AuthSessionId.make(row.principalId);
          const live = yield* operators.getById({ sessionId }).pipe(Effect.mapError(bounded));
          if (Option.isNone(live)) return;
          return { ...live.value, issuance: sessionIssuance(sessionId) };
        }),
        (id) => Queue.offer(queue, id).pipe(Effect.asVoid),
      );
    }),
  );
  return sessions.pipe(
    Layer.provideMerge(BotComputer.layer(options.computer)),
    Layer.provideMerge(BotDirectives.layer),
    Layer.provideMerge(views),
    Layer.provideMerge(records),
    Layer.provideMerge(BotDecisions.layer(options)),
    Layer.provideMerge(BotService.layer(options)),
    Layer.provideMerge(BotMemory.layer(options.locations)),
    Layer.provideMerge(BotStore.layer(options.home)),
  );
};
