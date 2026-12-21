import { ProviderImportError } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/** Caps on what one import reads. T3 Code writes files far below them. */
export const MAX_SETTINGS_BYTES = 1024 * 1024;
export const MAX_SECRET_BYTES = 64 * 1024;
export const MAX_ENTRIES = 512;

// T3 Code names secret files with base64url text, the same scheme as Deva Code.
const SECRET_NAME = /^[A-Za-z0-9_-]{1,512}$/;

/**
 * A UNC, device or extended path such as `\\host\share`, `\\?\C:\x`, `\\.\pipe\x` or `//host/x`.
 * Any I/O on one can reach another machine or a device, so the import refuses it before any I/O.
 */
export const isRemoteOrDevicePath = (value: string): boolean =>
  /^[\\/]{2}/.test(value) || value.includes("\0");

/** The source directory, checked and canonical. Each read stays inside it. */
export interface SourceFiles {
  /** The resolved path as the person gave it. Reads use its canonical form. */
  readonly directory: string;
  readonly readSettings: Effect.Effect<string, ProviderImportError>;
  /** True when the secret file is a regular, confined, non-empty file within the size cap. */
  readonly hasSecret: (name: string) => Effect.Effect<boolean>;
  /** The secret text, or undefined when the file is missing, refused or unreadable. */
  readonly readSecret: (name: string) => Effect.Effect<string | undefined>;
}

/** Runs `lookup` at most one time for each name. */
export const onePerName = <A>(
  lookup: (name: string) => Effect.Effect<A>,
): ((name: string) => Effect.Effect<A>) => {
  const results = new Map<string, A>();
  return (name) =>
    results.has(name)
      ? Effect.succeed(results.get(name)!)
      : lookup(name).pipe(Effect.tap((value) => Effect.sync(() => results.set(name, value))));
};

export const openSourceFiles = Effect.fn("T3CodeImportFiles.open")(function* (options: {
  readonly raw: string;
  readonly homeDirectory: string;
  /** Directories of this server. The source must not be one of them, inside one, or a link to one. */
  readonly guarded: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { raw, homeDirectory } = options;
  const fail = (reason: ProviderImportError["reason"], directory: string) =>
    Effect.fail(new ProviderImportError({ reason, directory }));

  // Only a leading `~` is expanded. Paths inside imported configs stay as they are.
  const expanded = /^~(?=$|[\\/])/.test(raw) ? path.join(homeDirectory, raw.slice(1)) : raw;
  if (isRemoteOrDevicePath(raw) || isRemoteOrDevicePath(expanded) || !path.isAbsolute(expanded)) {
    return yield* fail("invalidDirectory", raw);
  }
  const resolved = path.resolve(expanded);
  if (isRemoteOrDevicePath(resolved)) return yield* fail("invalidDirectory", raw);

  // path.relative compares without case on Windows and with case elsewhere.
  const isInside = (child: string, parent: string) => {
    const relative = path.relative(parent, child);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  };
  const identity = (target: string) =>
    fs.stat(target).pipe(
      Effect.map((info) =>
        Option.isSome(info.ino) && info.ino.value !== 0n
          ? `${info.dev}:${info.ino.value}`
          : undefined,
      ),
      Effect.orElseSucceed(() => undefined),
    );
  const realOrSelf = (target: string) =>
    fs.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));

  const guards = yield* Effect.forEach(options.guarded, (directory) =>
    Effect.all({
      paths: realOrSelf(directory).pipe(Effect.map((real) => [path.resolve(directory), real])),
      id: identity(directory),
    }),
  );
  const isUnderGuard = (target: string) =>
    guards.some((guard) => guard.paths.some((guarded) => isInside(target, guarded)));
  // A path match covers a link. An identity match of the path or an ancestor covers case and
  // hard links on a case-insensitive file system that keeps the spelling the person typed.
  const isGuarded = Effect.fn("T3CodeImportFiles.isGuarded")(function* (target: string) {
    if (isUnderGuard(target)) return true;
    let current = target;
    for (;;) {
      const id = yield* identity(current);
      if (id !== undefined && guards.some((guard) => guard.id === id)) return true;
      const parent = path.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  });

  if (isUnderGuard(resolved)) return yield* fail("sameDirectory", resolved);
  const directory = yield* fs.realPath(resolved).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderImportError({
          reason: cause.reason._tag === "NotFound" ? "settingsNotFound" : "settingsUnreadable",
          directory: resolved,
        }),
    ),
  );
  if (yield* isGuarded(directory)) return yield* fail("sameDirectory", resolved);
  const secretsDirectory = yield* fs
    .realPath(path.join(directory, "secrets"))
    .pipe(Effect.orElseSucceed(() => undefined));
  if (secretsDirectory !== undefined && (yield* isGuarded(secretsDirectory))) {
    return yield* fail("sameDirectory", resolved);
  }

  /** The canonical path of a regular file confined to `parent`, single linked, within `cap`. */
  const confinedFile = Effect.fn("T3CodeImportFiles.confinedFile")(
    function* (file: string, parent: string, cap: number) {
      const real = yield* fs.realPath(file);
      if (!isInside(real, parent) || real === parent) return undefined;
      const info = yield* fs.stat(real);
      const links = Option.getOrElse(info.nlink, () => 1n);
      return info.type === "File" && links <= 1n && Number(info.size) <= cap ? real : undefined;
    },
    Effect.orElseSucceed(() => undefined),
  );

  /** Reads at most `cap` bytes through one handle. More bytes than `cap` refuses the file. */
  const readBounded = (file: string, cap: number) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* fs.open(file, { flag: "r" });
        const info = yield* handle.stat;
        if (info.type !== "File" || Number(info.size) > cap) return undefined;
        const chunks: Array<Uint8Array> = [];
        let total = 0;
        for (;;) {
          const chunk = yield* handle.readAlloc(cap + 1 - total);
          if (Option.isNone(chunk) || chunk.value.byteLength === 0) break;
          chunks.push(chunk.value);
          total += chunk.value.byteLength;
          if (total > cap) return undefined;
        }
        return Buffer.concat(chunks);
      }),
    );

  // The parse step drops errors on purpose: their text can quote the file, which holds secrets.
  const readSettings = Effect.gen(function* () {
    const file = path.join(directory, "settings.json");
    const exists = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return yield* fail("settingsNotFound", resolved);
    const real = yield* confinedFile(file, directory, MAX_SETTINGS_BYTES);
    const bytes =
      real === undefined
        ? undefined
        : yield* readBounded(real, MAX_SETTINGS_BYTES).pipe(Effect.orElseSucceed(() => undefined));
    if (bytes === undefined) return yield* fail("settingsUnreadable", resolved);
    return bytes.toString("utf8");
  });

  const secretFile = (name: string) =>
    secretsDirectory === undefined || !SECRET_NAME.test(name)
      ? Effect.undefined
      : confinedFile(
          path.join(secretsDirectory, `${name}.bin`),
          secretsDirectory,
          MAX_SECRET_BYTES,
        );

  // A missing, empty, refused or unreadable file all mean the same to the person: no value.
  const hasSecret = (name: string) =>
    secretFile(name).pipe(
      Effect.flatMap((real) =>
        real === undefined
          ? Effect.succeed(false)
          : fs.stat(real).pipe(
              Effect.map((info) => Number(info.size) > 0),
              Effect.orElseSucceed(() => false),
            ),
      ),
    );
  const readSecret = (name: string) =>
    secretFile(name).pipe(
      Effect.flatMap((real) =>
        real === undefined ? Effect.undefined : readBounded(real, MAX_SECRET_BYTES),
      ),
      Effect.map((bytes) =>
        bytes !== undefined && bytes.byteLength > 0 ? bytes.toString("utf8") : undefined,
      ),
      Effect.orElseSucceed(() => undefined),
    );

  return { directory: resolved, readSettings, hasSecret, readSecret } satisfies SourceFiles;
});
