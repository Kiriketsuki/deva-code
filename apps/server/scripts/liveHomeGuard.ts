import * as HostProcess from "@deva/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/** The homes of installed apps: Deva Code, and T3 Code on the same machine. */
const LIVE_HOME_NAMES = [".deva-code", ".t3"] as const;

/** The limit of Linux. It ends a loop of links. */
const MAX_LINKS = 40;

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
  // The database, or a directory above it, can be missing. A link to a missing file still names it,
  // and the nearest directory that exists shows where the rest of the path leads.
  const resolve: (file: string, linksLeft?: number) => Effect.Effect<string> = Effect.fnUntraced(
    function* (file, linksLeft = MAX_LINKS) {
      const real = yield* Effect.option(fs.realPath(file));
      if (Option.isSome(real)) return real.value;
      const parent = path.dirname(file);
      const link = yield* Effect.option(fs.readLink(file));
      if (Option.isSome(link) && linksLeft > 0) {
        return yield* resolve(path.resolve(parent, link.value), linksLeft - 1);
      }
      return parent === file
        ? file
        : path.join(yield* resolve(parent, linksLeft), path.basename(file));
    },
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
