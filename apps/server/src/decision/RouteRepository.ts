import type { ProjectId, SourceControlRepositoryInfo } from "@deva/contracts";
import { parseGitRemoteRepository } from "@deva/shared/git";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Registry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as Repositories from "../sourceControl/SourceControlRepositoryService.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

class Workspace extends Data.Class<{ projectId: ProjectId; cwd: string }> {}

type Repository = Pick<SourceControlRepositoryInfo, "nameWithOwner" | "visibility">;

// The raw remote read and provider check share one deadline.
const REMOTE_CHECK_TIMEOUT = "250 millis";

export class RouteRepository extends Context.Service<
  RouteRepository,
  {
    readonly get: (projectId: ProjectId) => Effect.Effect<Repository | undefined>;
  }
>()("deva/decision/RouteRepository") {}

export const layerUnknown = Layer.succeed(RouteRepository, {
  get: Effect.fn("RouteRepository.get")(() => Effect.undefined),
});

export const layer = Layer.effect(
  RouteRepository,
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const vcs = yield* VcsDriverRegistry.VcsDriverRegistry;
    const registry = yield* Registry.SourceControlProviderRegistry;
    const repositories = yield* Repositories.SourceControlRepositoryService;
    const resolveRemote = Effect.fn("RouteRepository.resolveRemote")(function* (cwd: string) {
      const { driver } = yield* vcs.resolve({ cwd });
      const { remotes } = yield* driver.listRemotes(cwd);
      // Provider detection can skip a local origin and select a public upstream.
      const primary =
        remotes.find((remote) => remote.name === "origin") ??
        (remotes.length === 1 ? remotes[0] : undefined);
      if (!primary) return;
      const { context } = yield* registry.resolveHandle({ cwd });
      if (
        !context ||
        context.provider.kind === "unknown" ||
        context.remoteName !== primary.name ||
        context.remoteUrl !== primary.url
      )
        return;
      return context;
    });
    // The cache cancels its lookup when the last caller leaves. Git cleanup can outlast the deadline.
    const remotes = yield* Cache.make({
      capacity: 256,
      timeToLive: "5 seconds",
      lookup: (cwd: string) =>
        Effect.acquireUseRelease(
          Effect.forkIn(resolveRemote(cwd), scope, { uninterruptible: false }),
          Fiber.join,
          (fiber) => Effect.sync(() => fiber.interruptUnsafe()),
        ).pipe(
          Effect.timeoutOption(REMOTE_CHECK_TIMEOUT),
          Effect.orElseSucceed(() => Option.none()),
          Effect.map(Option.getOrUndefined),
        ),
    });
    const lookup = Effect.fn("RouteRepository.lookup")(
      function* ({ cwd }: Workspace) {
        const context = yield* Cache.get(remotes, cwd);
        if (!context) return;
        const remote = parseGitRemoteRepository(context.remoteUrl);
        if (!remote) return;
        const identity: Repository & { readonly remoteUrl: string } = {
          nameWithOwner: remote.path,
          remoteUrl: context.remoteUrl,
        };
        if (context.provider.kind !== "github") return identity;
        return yield* repositories
          .lookupRepository({
            provider: context.provider.kind,
            cwd,
            repository: `https://${remote.host}/${remote.path}`,
          })
          .pipe(
            Effect.map(({ nameWithOwner, visibility }) => ({
              ...identity,
              nameWithOwner,
              ...(visibility ? { visibility } : {}),
            })),
            Effect.orElseSucceed(() => identity),
          );
      },
      Effect.orElseSucceed(() => undefined),
    );
    const cache = yield* Cache.make({ capacity: 256, timeToLive: "1 minute", lookup });
    return RouteRepository.of({
      get: Effect.fn("RouteRepository.get")(function* (projectId) {
        const project = yield* projects
          .get(projectId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isNone(project)) return;
        const key = new Workspace({ projectId, cwd: project.value.workspaceRoot });
        // getOption waits for pending lookups. Only completed entries can authorize free Gemini.
        const cached = yield* Cache.getSuccess(cache, key);
        if (Option.isSome(cached) && cached.value) {
          const { remoteUrl, ...repository } = cached.value;
          if (repository.visibility !== "public") return repository;
          // A public result authorizes free Gemini only while the verified remote is still current.
          const current = yield* Cache.get(remotes, key.cwd);
          if (current?.provider.kind === "github" && current.remoteUrl === remoteUrl)
            return repository;
          yield* Cache.invalidate(cache, key);
          return undefined;
        }
        if (Option.isSome(cached)) return undefined;
        if (!(yield* Cache.has(cache, key))) {
          yield* Cache.get(cache, key).pipe(Effect.forkIn(scope));
        }
        return undefined;
      }),
    });
  }),
);
