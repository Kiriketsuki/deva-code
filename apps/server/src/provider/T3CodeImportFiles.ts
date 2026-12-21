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

/** A file name holds at most 255 characters, and ".bin" takes four. A longer slot name has no file. */
export const MAX_SLOT_NAME_CHARS = 251;

// T3 Code names secret files with base64url text, the same scheme as Deva Code.
const SECRET_NAME = /^[A-Za-z0-9_-]+$/;

/**
 * The secret files of one operation, matched by exact name against one directory listing. Each
 * lookup names its owner: a slot outside the stems of the owner, or of a contested owner, is refused.
 */
export interface SecretFiles {
  /** True when the secret file is a listed, unlinked, regular, non-empty file within the cap. */
  readonly hasSecret: (owner: string, name: string) => Effect.Effect<boolean>;
  /** The secret text, or undefined when the file is missing, refused, contested or unreadable. */
  readonly readSecret: (owner: string, name: string) => Effect.Effect<string | undefined>;
}

/** The fixed source directory, checked and canonical. */
export interface SourceFiles {
  readonly directory: string;
  readonly readSettings: Effect.Effect<string, ProviderImportError>;
  /** Lists the secrets directory one time. `claims` holds the stems of every raw source entry. */
  readonly openSecrets: (claims: ReadonlyArray<SlotClaim>) => Effect.Effect<SecretFiles>;
}

const NO_SECRETS: SecretFiles = {
  hasSecret: () => Effect.succeed(false),
  readSecret: () => Effect.undefined,
};

/** Runs `lookup` at most one time for each name. */
const onePerName = <A>(
  lookup: (name: string) => Effect.Effect<A>,
): ((name: string) => Effect.Effect<A>) => {
  const results = new Map<string, A>();
  return (name) =>
    results.has(name)
      ? Effect.succeed(results.get(name)!)
      : lookup(name).pipe(Effect.tap((value) => Effect.sync(() => results.set(name, value))));
};

/**
 * A slot name stem and the source entry that claims it. The stem holds the raw id only, so each
 * entry claims its stems before any decode, whatever its driver, fields, hosts or rows are.
 */
export interface SlotClaim {
  readonly owner: string;
  readonly stem: string;
}

/** True when `name` is the stem, or continues it after a hyphen. */
export const coversSlot = (stem: string, name: string): boolean =>
  name === stem || name.startsWith(`${stem}-`);

/**
 * The stems of each owner that alone claims them. A slot name of two owners exists only when one
 * stem equals or continues the other, without case: a case-insensitive disk keeps both in one file.
 * Such owners are contested, and they get no stem, so no slot of them is read.
 */
const soleStems = (
  claims: ReadonlyArray<SlotClaim>,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const folded = claims.map(({ owner, stem }) => {
    const lower = stem.toLowerCase();
    return { owner, stem: lower, continued: `${lower}-` };
  });
  const contested = new Set<string>();
  for (const one of folded) {
    for (const other of folded) {
      if (one.owner === other.owner) continue;
      if (other.stem === one.stem || other.stem.startsWith(one.continued)) {
        contested.add(one.owner).add(other.owner);
      }
    }
  }
  const stems = new Map<string, ReadonlyArray<string>>();
  for (const { owner, stem } of claims) {
    if (!contested.has(owner)) stems.set(owner, [...(stems.get(owner) ?? []), stem]);
  }
  return stems;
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
    claims: ReadonlyArray<SlotClaim>,
  ) {
    if (secretsDirectory === undefined) return NO_SECRETS;
    const listing = yield* fs
      .readDirectory(secretsDirectory)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const listed = new Set(listing);
    const stems = soleStems(claims);
    const read = new Set<string>();
    /** True when `owner` alone claims a stem of `name`. Each other name is another entry's slot. */
    const owns = (owner: string, name: string) =>
      (stems.get(owner) ?? []).some((stem) => coversSlot(stem, name));

    /** A slot file: listed by its exact name, unlinked, regular, single linked, within the cap. */
    const slot = onePerName((name: string) =>
      Effect.gen(function* () {
        const fileName = `${name}.bin`;
        if (name.length > MAX_SLOT_NAME_CHARS || !SECRET_NAME.test(name)) return undefined;
        if (!listed.has(fileName)) return undefined;
        const file = path.join(secretsDirectory, fileName);
        if (!(yield* isUnlinked(file))) return undefined;
        const info = yield* fs.stat(file);
        if (!isSingleFile(info, MAX_SECRET_BYTES) || Number(info.size) === 0) return undefined;
        return { file, identity: fileIdentity(info) };
      }).pipe(Effect.orElseSucceed(() => undefined)),
    );

    // Each file loads at most one time: a second name for one identity gets no value.
    const load = onePerName((name: string) =>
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
      ),
    );
    return {
      hasSecret: (owner, name) =>
        owns(owner, name)
          ? slot(name).pipe(Effect.map((found) => found !== undefined))
          : Effect.succeed(false),
      readSecret: (owner, name) => (owns(owner, name) ? load(name) : Effect.undefined),
    } satisfies SecretFiles;
  });

  return { directory: resolved, readSettings, openSecrets } satisfies SourceFiles;
});
