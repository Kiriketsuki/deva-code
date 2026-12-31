import * as ProviderHost from "@deva/provider-core/server/ProviderHost";
import { ProviderCredentialError } from "@deva/provider-core/server/errors";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as BotProviderHost from "../bots/BotProviderHost.ts";
import * as BotRunAuthority from "../bots/BotRunAuthority.ts";
import * as ServerConfig from "../config.ts";
import * as KiokuMemoryService from "../memory/KiokuMemoryService.ts";
import { kiokuInstanceSignals } from "../memory/kiokuInstanceSignals.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import { isOtherServerOnBaseDir } from "../serverOwnership.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DocumentText from "./DocumentText.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderCredentialStore from "./ProviderCredentialStore.ts";

export const layer = Layer.effect(
  ProviderHost.ProviderHost,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const digest = yield* Digest.Digest;
    const fileSystem = yield* FileSystem.FileSystem;
    // Optional so standalone provider layers in tests probe at once.
    const lifecycleEvents = yield* Effect.serviceOption(
      ServerLifecycleEvents.ServerLifecycleEvents,
    );
    // Optional so hosts built without the preview layer still construct.
    const portDiscovery = yield* Effect.serviceOption(PortScanner.PortDiscovery);
    // Optional like the services above; without it the bundled policy still applies.
    const manifest = yield* Effect.serviceOption(ModelManifest.ModelManifest);
    // Optional so standalone provider layers in tests construct without Kioku memory.
    const kiokuMemory = yield* Effect.serviceOption(KiokuMemoryService.KiokuMemoryService);
    const hostEnvironment = yield* HostProcess.Environment;
    const currentManifest = Option.match(manifest, {
      onNone: () => Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      onSome: (service) => service.current,
    });
    return ProviderHost.ProviderHost.of({
      compatibility: Effect.fn("ProviderHost.compatibility")(function* (driver, version) {
        return ModelManifest.providerCompatibility(yield* currentManifest, driver, version);
      }),
      paths: {
        cwd: config.cwd,
        baseDir: config.baseDir,
        stateDir: config.stateDir,
        providerStatusCacheDir: config.providerStatusCacheDir,
        attachmentsDir: config.attachmentsDir,
      },
      settings: {
        get: serverSettings.getSettings,
        withSnapshot: serverSettings.withSettingsSnapshot,
        changes: serverSettings.streamChanges,
        subscribe: serverSettings.subscribeChanges,
      },
      shouldRunBackgroundWork: backgroundPolicy.shouldRunScopeWork,
      isBaseDirShared: Effect.sync(() => isOtherServerOnBaseDir(config.baseDir, config.stateDir)),
      ...Option.match(lifecycleEvents, {
        onNone: () => ({}),
        onSome: (events) => ({ awaitServerReady: events.awaitReady }),
      }),
      ...Option.match(portDiscovery, {
        onNone: () => ({}),
        onSome: (discovery) => ({ trackAgent: discovery.trackAgent }),
      }),
      getKiokuMemoryContext: Effect.fn("ProviderHost.memory")(function* ({
        cwd,
        providerInstanceId,
        configDir,
        envAccount,
        ...extra
      }: Parameters<
        NonNullable<ProviderHost.ProviderHost["Service"]["getKiokuMemoryContext"]>
      >[0]) {
        const bot = yield* BotProviderHost.current;
        const attempt = yield* BotRunAuthority.sessionAttempt;
        if (bot) {
          if (
            !attempt ||
            bot.threadId !== attempt.threadId ||
            bot.runId !== attempt.runId ||
            bot.attemptId !== attempt.attemptId ||
            bot.fence !== attempt.fence ||
            configDir != null ||
            envAccount != null ||
            Object.keys(extra).length
          )
            return yield* Effect.fail({ _tag: "BotError", reason: "source_denied" } as const);
          return yield* bot.host.getKiokuMemoryContext(providerInstanceId);
        }
        if (attempt || (yield* BotRunAuthority.admission))
          return yield* Effect.fail({ _tag: "BotError", reason: "memory_unavailable" } as const);
        if (Option.isNone(kiokuMemory)) return undefined;
        const memory = kiokuMemory.value;
        return yield* serverSettings.getSettings.pipe(
          Effect.flatMap((settings) => {
            if (!settings.kiokuMemoryEnabled) return Effect.undefined;
            const fromInstance = kiokuInstanceSignals(
              providerInstanceId,
              providerInstanceId === undefined
                ? undefined
                : settings.providerInstances?.[providerInstanceId],
              hostEnvironment,
            );
            return memory
              .buildContextIndex({
                cwd,
                configDir: configDir ?? fromInstance.configDir,
                envAccount: envAccount ?? fromInstance.envAccount,
              })
              .pipe(Effect.map((text) => (text.trim().length > 0 ? text : undefined)));
          }),
          Effect.orElseSucceed(() => undefined),
        );
      }),
      resolveAttachmentPath: (attachment) =>
        resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment }),
      // DocumentText owns the path-resolution span.
      resolveExtractedTextPath: Effect.fnUntraced(
        function* (path) {
          return yield* DocumentText.resolveExtractedTextPath(path);
        },
        Effect.provideService(FileSystem.FileSystem, fileSystem),
      ),
      credentials: Effect.fn("ProviderHost.credentials")(function (namespace, bindingId) {
        return ProviderCredentialStore.make(namespace, bindingId).pipe(
          Effect.map((store) => ({
            binding: store.binding,
            get: store.get.pipe(
              Effect.mapError((cause) => new ProviderCredentialError({ operation: "get", cause })),
            ),
            set: (credentials: Uint8Array) =>
              store
                .set(credentials)
                .pipe(
                  Effect.mapError(
                    (cause) => new ProviderCredentialError({ operation: "set", cause }),
                  ),
                ),
            remove: store.remove.pipe(
              Effect.mapError(
                (cause) => new ProviderCredentialError({ operation: "remove", cause }),
              ),
            ),
          })),
          Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
          Effect.provideService(Digest.Digest, digest),
        );
      }),
    });
  }),
);
