import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@deva/shared/HostProcess";
import { symlinksSupported } from "@deva/shared/testing/symlinks";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { findLiveHome } from "./liveHomeGuard.ts";

const DATABASE = "userdata/statev2.sqlite";

// Every home here is a temporary directory. No test may name a real home.
const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "live-home-guard-" }));
});

it.layer(NodeServices.layer)("findLiveHome", (it) => {
  it.effect.each([".deva-code", ".t3"] as const)("finds ~/%s from each path to it", (name) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* makeHome;
      const liveHome = path.join(home, name);
      const live = path.join(liveHome, DATABASE);
      const find = (file: string) =>
        findLiveHome(file).pipe(Effect.provideService(HostProcess.HomeDirectory, home));

      assert.equal(yield* find(live), liveHome, "no home yet");
      yield* fs.makeDirectory(liveHome);
      assert.equal(yield* find(live), liveHome, "no data directory yet");
      yield* fs.makeDirectory(path.dirname(live));
      assert.equal(yield* find(live), liveHome, "no database yet");

      const links = path.join(home, "links");
      yield* fs.makeDirectory(path.join(links, "data"), { recursive: true });
      yield* fs.makeDirectory(path.join(links, "hard"));
      if (symlinksSupported) {
        yield* fs.symlink(live, path.join(links, "file.sqlite"));
        assert.equal(yield* find(path.join(links, "file.sqlite")), liveHome, "a dangling link");
      }

      yield* fs.writeFileString(live, "");
      yield* fs.link(live, path.join(links, "hard", "copy.sqlite"));
      const paths = [
        path.join(links, "hard", "copy.sqlite"),
        path.relative(process.cwd(), live),
        `${home}/elsewhere/../${name}/${DATABASE}`,
      ];
      if (symlinksSupported) {
        yield* fs.symlink(liveHome, path.join(links, "home"));
        yield* fs.symlink(path.join(links, "home"), path.join(links, "chain"));
        yield* fs.symlink(path.dirname(live), path.join(links, "data", "userdata"));
        paths.push(
          path.join(links, "file.sqlite"),
          path.join(links, "home", DATABASE),
          path.join(links, "chain", DATABASE),
          path.join(links, "data", DATABASE),
        );
      }
      for (const file of paths) assert.equal(yield* find(file), liveHome, file);
    }),
  );

  it.effect("accepts a database that no installed app uses", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* makeHome;
      yield* fs.makeDirectory(path.join(home, ".deva-code", "userdata"), { recursive: true });
      const loop = path.join(home, "loop");
      if (symlinksSupported) yield* fs.symlink(loop, loop);
      for (const baseDir of [
        path.join(home, "worktree", ".deva-code"),
        path.join(home, ".deva-code", "dev"),
        path.join(home, ".deva-code", "worktrees", "one", ".deva-code"),
        loop,
      ]) {
        const found = yield* findLiveHome(path.join(baseDir, DATABASE)).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
        assert.isUndefined(found, baseDir);
      }
    }),
  );
});
