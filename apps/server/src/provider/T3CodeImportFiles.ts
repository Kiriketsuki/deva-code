import { ProviderImportError } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/** Caps on what one import reads. T3 Code writes files far below them. */
export const MAX_SETTINGS_BYTES = 1024 * 1024;
export const MAX_SECRET_BYTES = 64 * 1024;
/** Per kind. It matches the most ids one apply request can select. */
export const MAX_ENTRIES_PER_KIND = 256;

// T3 Code names secret files with base64url text, the same scheme as Deva Code.
const SECRET_NAME = /^[A-Za-z0-9_-]{1,512}$/;

/** The secret files of one operation, matched by exact name against one directory listing. */
export interface SecretFiles {
  /** True when the secret file is a listed, unlinked, regular, non-empty file within the cap. */
  readonly hasSecret: (name: string) => Effect.Effect<boolean>;
  /** The secret text, or undefined when the file is missing, refused, ambiguous or unreadable. */
  readonly readSecret: (name: string) => Effect.Effect<string | undefined>;
}

/** The fixed source directory, checked and canonical. */
export interface SourceFiles {
  readonly directory: string;
  readonly readSettings: Effect.Effect<string, ProviderImportError>;
  /** Lists the secrets directory one time. `expected` holds every slot of the source and its owner. */
  readonly openSecrets: (expected: Iterable<SlotOwner>) => Effect.Effect<SecretFiles>;
}

const NO_SECRETS: SecretFiles = {
  hasSecret: () => Effect.succeed(false),
  readSecret: () => Effect.undefined,
};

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

/** A secret slot name and the source entry that owns it. */
export interface SlotOwner {
  readonly name: string;
  readonly owner: string;
}

/**
 * Slot names with more than one owner, or with another spelling of the same name without case.
 * A case-insensitive disk keeps such names in one file, so no owner can claim it.
 */
const ambiguousNames = (expected: Iterable<SlotOwner>): ReadonlySet<string> => {
  const byFolded = new Map<string, { names: Set<string>; owners: Set<string> }>();
  for (const { name, owner } of expected) {
    const key = name.toLowerCase();
    const group = byFolded.get(key) ?? { names: new Set<string>(), owners: new Set<string>() };
    group.names.add(name);
    group.owners.add(owner);
    byFolded.set(key, group);
  }
  return new Set(
    [...byFolded.values()]
      .filter((group) => group.names.size > 1 || group.owners.size > 1)
      .flatMap((group) => [...group.names]),
  );
};

const fileIdentity = (info: FileSystem.File.Info) =>
  Option.isSome(info.ino) && info.ino.value !== 0n ? `${info.dev}:${info.ino.value}` : undefined;

const isSingleFile = (info: FileSystem.File.Info, cap: number) =>
  info.type === "File" && Option.getOrElse(info.nlink, () => 1n) <= 1n && Number(info.size) <= cap;

export const openSourceFiles = Effect.fn("T3CodeImportFiles.open")(function* (options: {
  readonly homeDirectory: string;
  /** Directories of this server. The source must not be one of them, inside one, or a link to one. */
  readonly guarded: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = path.resolve(options.homeDirectory, ".t3", "userdata");
  const fail = (reason: ProviderImportError["reason"]) =>
    Effect.fail(new ProviderImportError({ reason, directory: resolved }));

  // path.relative compares without case on Windows and with case elsewhere.
  const isInside = (child: string, parent: string) => {
    const relative = path.relative(parent, child);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  };
  const identity = (target: string) =>
    fs.stat(target).pipe(
      Effect.map(fileIdentity),
      Effect.orElseSucceed(() => undefined),
    );
  const realOrSelf = (target: string) =>
    fs.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));
  /** True when `target` exists and its canonical path is its plain path: no link, no reparse point. */
  const isUnlinked = (target: string) =>
    fs.realPath(target).pipe(
      Effect.map((real) => real === target),
      Effect.orElseSucceed(() => false),
    );

  const guards = yield* Effect.forEach(options.guarded, (directory) =>
    Effect.all({
      paths: realOrSelf(directory).pipe(Effect.map((real) => [path.resolve(directory), real])),
      id: identity(directory),
    }),
  );
  const isUnderGuard = (target: string) =>
    guards.some((guard) => guard.paths.some((guarded) => isInside(target, guarded)));
  // A path match covers a link. An identity match of the path or an ancestor covers case and
  // hard links on a case-insensitive file system that keeps the spelling of the path.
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

  if (isUnderGuard(resolved)) return yield* fail("sameDirectory");
  const directory = yield* fs.realPath(resolved).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderImportError({
          reason: cause.reason._tag === "NotFound" ? "settingsNotFound" : "settingsUnreadable",
          directory: resolved,
        }),
    ),
  );
  if (yield* isGuarded(directory)) return yield* fail("sameDirectory");
  // The fixed root is the home directory as it resolves, then plain .t3 and userdata folders.
  // A link at either step would make the server read a directory that it reports as the fixed one.
  const realHome = yield* realOrSelf(options.homeDirectory);
  const realT3 = yield* realOrSelf(path.join(options.homeDirectory, ".t3"));
  if (realT3 !== path.join(realHome, ".t3") || directory !== path.join(realT3, "userdata")) {
    return yield* fail("invalidDirectory");
  }
  const plainSecrets = path.join(directory, "secrets");
  const realSecrets = yield* fs.realPath(plainSecrets).pipe(Effect.orElseSucceed(() => undefined));
  if (realSecrets !== undefined && (yield* isGuarded(realSecrets)))
    return yield* fail("sameDirectory");
  // A linked secrets directory is refused: all its slots count as missing.
  const secretsDirectory = realSecrets === plainSecrets ? realSecrets : undefined;

  /** Reads at most `cap` bytes through one handle, after it checks the handle is `expected`. */
  const readBounded = (file: string, cap: number, expected: string | undefined) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* fs.open(file, { flag: "r" });
        const info = yield* handle.stat;
        if (!isSingleFile(info, cap) || fileIdentity(info) !== expected) return undefined;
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
    if (!exists) return yield* fail("settingsNotFound");
    if (!(yield* isUnlinked(file))) return yield* fail("settingsUnreadable");
    const info = yield* fs.stat(file).pipe(Effect.orElseSucceed(() => undefined));
    const bytes =
      info === undefined || !isSingleFile(info, MAX_SETTINGS_BYTES)
        ? undefined
        : yield* readBounded(file, MAX_SETTINGS_BYTES, fileIdentity(info)).pipe(
            Effect.orElseSucceed(() => undefined),
          );
    if (bytes === undefined) return yield* fail("settingsUnreadable");
    return bytes.toString("utf8");
  });

  const openSecrets = Effect.fn("T3CodeImportFiles.openSecrets")(function* (
    expected: Iterable<SlotOwner>,
  ) {
    if (secretsDirectory === undefined) return NO_SECRETS;
    const listing = yield* fs
      .readDirectory(secretsDirectory)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const listed = new Set(listing);
    const ambiguous = ambiguousNames(expected);
    const read = new Set<string>();

    /** A slot file: listed by its exact name, unlinked, regular, single linked, within the cap. */
    const slot = onePerName((name: string) =>
      Effect.gen(function* () {
        const fileName = `${name}.bin`;
        if (!SECRET_NAME.test(name) || ambiguous.has(name) || !listed.has(fileName)) {
          return undefined;
        }
        const file = path.join(secretsDirectory, fileName);
        if (!(yield* isUnlinked(file))) return undefined;
        const info = yield* fs.stat(file);
        if (!isSingleFile(info, MAX_SECRET_BYTES) || Number(info.size) === 0) return undefined;
        return { file, identity: fileIdentity(info) };
      }).pipe(Effect.orElseSucceed(() => undefined)),
    );

    const hasSecret = (name: string) => slot(name).pipe(Effect.map((found) => found !== undefined));
    // Each file loads at most one time: a second name for one identity gets no value.
    const readSecret = (name: string) =>
      slot(name).pipe(
        Effect.flatMap((found) => {
          if (found === undefined) return Effect.undefined;
          const key = found.identity ?? found.file;
          if (read.has(key)) return Effect.undefined;
          read.add(key);
          return readBounded(found.file, MAX_SECRET_BYTES, found.identity);
        }),
        Effect.map((bytes) =>
          bytes !== undefined && bytes.byteLength > 0 ? bytes.toString("utf8") : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      );
    return { hasSecret, readSecret } satisfies SecretFiles;
  });

  return { directory: resolved, readSettings, openSecrets } satisfies SourceFiles;
});
