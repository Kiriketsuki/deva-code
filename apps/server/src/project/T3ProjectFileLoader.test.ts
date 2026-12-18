import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as T3ProjectFileLoader from "./T3ProjectFileLoader.ts";

const testLayer = T3ProjectFileLoader.layer.pipe(Layer.provideMerge(NodeServices.layer));

it.layer(testLayer)("T3ProjectFileLoader", (it) => {
  it.effect("loads deva.json as the primary project config", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
      const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "deva-project-file-" });

      yield* fs.writeFileString(
        path.join(workspace, "deva.json"),
        JSON.stringify({ defaultThreadEnvMode: "worktree" }),
      );

      const loaded = yield* loader.load(workspace);
      expect(Option.getOrNull(loaded)?.defaultThreadEnvMode).toBe("worktree");
    }),
  );

  it.effect("falls back to t3.json when deva.json is absent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
      const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "deva-project-file-" });

      yield* fs.writeFileString(
        path.join(workspace, "t3.json"),
        JSON.stringify({ defaultThreadEnvMode: "worktree" }),
      );

      const loaded = yield* loader.load(workspace);
      expect(Option.getOrNull(loaded)?.defaultThreadEnvMode).toBe("worktree");
    }),
  );

  it.effect("prefers deva.json over t3.json when both exist", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
      const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "deva-project-file-" });

      yield* fs.writeFileString(
        path.join(workspace, "deva.json"),
        JSON.stringify({ defaultThreadEnvMode: "local" }),
      );
      yield* fs.writeFileString(
        path.join(workspace, "t3.json"),
        JSON.stringify({ defaultThreadEnvMode: "worktree" }),
      );

      const loaded = yield* loader.load(workspace);
      expect(Option.getOrNull(loaded)?.defaultThreadEnvMode).toBe("local");
    }),
  );

  it.effect("does not fall back to t3.json when deva.json exists but is invalid", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
      const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "deva-project-file-" });

      yield* fs.writeFileString(path.join(workspace, "deva.json"), "{ invalid json");
      yield* fs.writeFileString(
        path.join(workspace, "t3.json"),
        JSON.stringify({ defaultThreadEnvMode: "worktree" }),
      );

      const loaded = yield* loader.load(workspace);
      expect(Option.isNone(loaded)).toBe(true);
    }),
  );
});
