import * as HostProcess from "@deva/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/** The homes of installed apps: Deva Code, and T3 Code on the same machine. */
const LIVE_HOME_NAMES = [".deva-code", ".t3"] as const;

/**
 * The live home that holds `databasePath`, or undefined when no installed app uses that database.
 * A symlink, a hard link, `..` or another letter case can name a live database, so this compares
 * where both paths lead and which file they open.
 */
export const findLiveHome = Effect.fn("liveHomeGuard.findLiveHome")(function* (
  databasePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  // The database, or a directory above it, can be missing. Then the nearest directory that exists
  // still shows where a link leads.
  const resolve = (file: string): Effect.Effect<string> =>
    fs.realPath(file).pipe(
      Effect.catch(() => {
        const parent = path.dirname(file);
        return parent === file
          ? Effect.succeed(file)
          : resolve(parent).pipe(
              Effect.map((directory) => path.join(directory, path.basename(file))),
            );
      }),
    );
  const comparable = (resolved: string) =>
    platform === "linux" ? resolved : resolved.toLowerCase();
  const identity = (file: string) =>
    fs.stat(file).pipe(
      Effect.map((info) => Option.map(info.ino, (ino) => `${info.dev}:${ino}`)),
      Effect.orElseSucceed(() => Option.none<string>()),
    );

  const target = yield* resolve(path.resolve(databasePath));
  const targetIdentity = Option.getOrUndefined(yield* identity(target));
  for (const name of LIVE_HOME_NAMES) {
    const liveHome = path.join(home, name);
    const live = path.join(liveHome, "userdata", "statev2.sqlite");
    if (comparable(target) === comparable(yield* resolve(live))) return liveHome;
    if (targetIdentity === undefined) continue;
    for (const file of [live, `${live}-wal`, `${live}-shm`]) {
      if (Option.getOrUndefined(yield* identity(file)) === targetIdentity) return liveHome;
    }
  }
  return undefined;
});
