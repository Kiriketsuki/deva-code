import {
  AuthSessionId,
  BotCapabilities,
  type BotError,
  type ModelSelection,
  ORCHESTRATION_PROTOCOL_VERSION,
  type BotInvocationId,
  type EnvironmentId,
} from "@deva/contracts";
import * as HostProcess from "@deva/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { modelSelectionsEqual } from "@deva/shared/model";
import * as Schema from "effect/Schema";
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
import { bounded, digest } from "./botMemoryViews.ts";

type Memory = Parameters<typeof BotMemoryControls.layer>[0];
export interface Home extends ParametersOfService, Omit<Memory, "invocation" | "resolve"> {
  readonly capabilities?: BotCapabilities;
  readonly currentProviders?: Effect.Effect<BotCapabilities["providers"]>;
  readonly intakeDisabled?: Effect.Effect<boolean>;
  readonly decisions?: NonNullable<Parameters<typeof BotDecisions.layer>[0]["decisions"]>;
  readonly home: EnvironmentId;
  readonly locations: Parameters<typeof BotMemory.layer>[0];
  readonly binding: Parameters<typeof BotAdmission.layer>[0]["binding"];
  readonly computer: Parameters<typeof BotComputer.layer>[0];
}
type ParametersOfService = Parameters<typeof BotService.layer>[0];

// Only the home controller can supply verification evidence. A registry entry or client
// capability cannot attest to the private launch path for a provider installation.
export interface Installation {
  readonly home: Home;
  readonly protocol: number;
  readonly generation: number;
  readonly trustedPrivateHost: boolean;
  readonly pins: readonly BotComputer.Profile[];
  readonly installed: (
    selection: ModelSelection,
  ) => Effect.Effect<BotComputer.Profile | undefined, BotError>;
}

export const configuration = Context.Reference<Installation | undefined>("deva/bots/BotChatHome", {
  defaultValue: () => undefined,
});

// The gate latches until restart. Removing the marker never requeues cancelled work.
export const intakeSwitch = Effect.fn("BotChatHome.intakeSwitch")(function* (
  stateDir: string,
  controller?: Effect.Effect<boolean>,
) {
  const env = yield* HostProcess.Environment;
  if (env.DEVA_BOT_INTAKE === "off") return Effect.succeed(true);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return fs.exists(path.join(stateDir, "bots.disabled")).pipe(
    Effect.flatMap((exists) =>
      exists ? Effect.succeed(true) : (controller ?? Effect.succeed(false)),
    ),
    Effect.orElseSucceed(() => true),
  );
});

const validCapabilities = Schema.is(BotCapabilities);

export const preview = Effect.fn("BotChatHome.preview")(function* (
  installation: Installation | undefined,
  environment: EnvironmentId,
) {
  if (
    !installation ||
    installation.protocol !== ORCHESTRATION_PROTOCOL_VERSION ||
    !installation.trustedPrivateHost ||
    installation.home.home !== environment ||
    !Number.isSafeInteger(installation.generation) ||
    installation.generation < 1
  )
    return;
  const { home, generation, installed } = installation;
  if (
    !home.decisions?.inspectRuntime ||
    !home.locations ||
    !home.scope ||
    !home.resolve ||
    !home.computer ||
    !home.binding ||
    !home.canReadRun ||
    !home.recoveryKey ||
    !home.readBackup ||
    !home.writeBackup ||
    !home.removeBackup ||
    !home.readiness ||
    !home.activity
  )
    return;
  const locations = yield* home.locations.pipe(Effect.orElseSucceed(() => undefined));
  if (!locations?.runtime.trim()) return;
  const current = Effect.fn("BotChatHome.current")(function* (pin: BotComputer.Profile) {
    if (!BotComputer.compatible(pin)) return false;
    const profile = yield* installed(pin.selection).pipe(Effect.orElseSucceed(() => undefined));
    return !!profile && digest(pin) === digest(profile);
  });
  const pins = yield* Effect.filter(structuredClone(installation.pins), current);
  const capabilities = {
    version: 1,
    core: true,
    ownerLinks: true,
    privateMemory: true,
    nativeDecisions: true,
    providers: pins.map(({ selection: { instanceId, model } }) => ({ instanceId, model })),
  } as const;
  if (!pins.length || !validCapabilities(capabilities)) return;
  const pinFor = (selection: ModelSelection) =>
    pins.find((pin) => modelSelectionsEqual(pin.selection, selection));
  const options: Home = {
    ...home,
    capabilities,
    currentProviders: Effect.filter(pins, current).pipe(
      Effect.map((profiles) =>
        profiles.map(({ selection: { instanceId, model } }) => ({ instanceId, model })),
      ),
    ),
    decisions: { inspect: () => Effect.undefined, inspectRuntime: home.decisions.inspectRuntime },
    readiness: Effect.fn("BotChatHome.readiness")(function* (principal, proposed) {
      const facts = yield* home.readiness(principal, proposed);
      const computer = "resources" in proposed ? proposed.resources.computer : proposed.computer;
      const pin = pinFor(proposed.route.primary);
      if (
        computer?.kind !== "host" ||
        computer.environmentId !== environment ||
        !pin ||
        !(yield* current(pin))
      )
        return { ...facts, reasons: [...facts.reasons, "capability_missing" as const] };
      return { ...facts, resourceDigest: digest([facts.resourceDigest, generation, pin]) };
    }),
    binding: Effect.fn("BotChatHome.placement")(function* (source, scopes) {
      const assignment = yield* home.binding(source, scopes);
      return assignment?.computerGeneration === generation ? assignment : undefined;
    }),
    computer: Effect.fn("BotChatHome.computer")(function* (grant) {
      const target = yield* home.computer(grant);
      if (
        !target ||
        target.computer.kind !== "host" ||
        !target.trustedPrivateHost ||
        target.generation !== generation ||
        target.computer.environmentId !== environment
      )
        return;
      const pin = pinFor(target.profile.selection);
      if (!pin || digest(pin) !== digest(target.profile) || !(yield* current(pin))) return;
      return target;
    }),
  };
  return options;
});

export class ChatWakes extends Context.Service<ChatWakes, Queue.Queue<BotInvocationId>>()(
  "deva/bots/BotChatHome/ChatWakes",
) {}

export const layer = (options: Home) => {
  const core = Layer.unwrap(
    Effect.gen(function* () {
      const intake = yield* BotAdmission.makeIntakeGate(options.intakeDisabled);
      const decisions = BotDecisions.layer({ ...options, intake });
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
              intake,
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
      return BotChatRecords.layer.pipe(
        Layer.provideMerge(admission),
        Layer.provideMerge(decisions),
      );
    }),
  );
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
    Layer.provideMerge(core),
    Layer.provideMerge(BotService.layer(options)),
    Layer.provideMerge(BotMemory.layer(options.locations)),
    Layer.provideMerge(BotStore.layer(options.home)),
  );
};
