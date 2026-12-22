// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-json-in-effect, deva/no-global-process-runtime -- test fixtures: a junction needs node:fs, and the fixture JSON is plain data
import * as NodeFS from "node:fs";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import { T3CodeProviderImport, keptDriverKinds, make } from "./T3CodeProviderImport.ts";

export const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");
export const REDACTED = "\u2022\u2022\u2022\u2022\u2022\u2022";

// Fake values only. Each is long and unique, so a scan of any output finds a leak.
export const FAKE = {
  plainFalse: "fake-secret-plain-false-61c0d2",
  plainMissing: "fake-secret-plain-missing-83e5a7",
  ownKey: "fake-secret-own-key-0f4b96",
  importedKey: "fake-secret-imported-key-7a21ce",
  outside: "fake-secret-outside-file-c39d58",
  duplicate: "fake-secret-duplicate-9e06b1",
} as const;

/**
 * Makes a link, or returns false when the process may not: Windows needs a privilege for one.
 * Linux CI always has it, so these checks always run there.
 */
export const tryLink = (target: string, link: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.symlink(target, link).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });

/** Makes a directory link. A junction on Windows needs no privilege. */
export const tryDirLink = (target: string, link: string) =>
  Effect.sync(() => {
    try {
      NodeFS.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
      return true;
    } catch {
      return false;
    }
  });

export const writeSource = Effect.fn(function* (
  settings: unknown,
  secrets: ReadonlyArray<readonly [name: string, value: string]>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-import-home-" });
  const directory = path.join(home, ".t3", "userdata");
  yield* fs.makeDirectory(path.join(directory, "secrets"), { recursive: true });
  yield* fs.writeFileString(path.join(directory, "settings.json"), JSON.stringify(settings));
  for (const [name, value] of secrets) {
    yield* fs.writeFileString(path.join(directory, "secrets", `${name}.bin`), value);
  }
  return { home, directory, secrets: path.join(directory, "secrets") };
});

const settingsLayer = () =>
  ServerSettingsModule.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3-import-deva-" })),
    ),
  );

export type Settings = ServerSettingsModule.ServerSettingsService["Service"];
type Calls = Array<readonly [method: string, target: string]>;

/** Runs `use` with an importer. `wrap` replaces the settings service the importer sees. */
export const runWithImport = <A, E, R>(
  home: string,
  use: (calls: Calls) => Effect.Effect<A, E, R>,
  wrap: (settings: Settings) => Settings = (settings) => settings,
) =>
  Effect.gen(function* () {
    const settings = yield* ServerSettingsModule.ServerSettingsService;
    yield* settings.start;
    const fs = yield* FileSystem.FileSystem;
    const calls: Calls = [];
    // Records each file system call of the importer, to prove what it reads.
    const counting = new Proxy(fs, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: Array<unknown>) => {
          calls.push([String(key), String(args[0])]);
          return Reflect.apply(value, target, args);
        };
      },
    });
    const service = yield* make(keptDriverKinds(), home).pipe(
      Effect.provideService(FileSystem.FileSystem, counting),
      Effect.provideService(ServerSettingsModule.ServerSettingsService, wrap(settings)),
    );
    return yield* use(calls).pipe(Effect.provideService(T3CodeProviderImport, service));
  }).pipe(Effect.provide(settingsLayer()));

export const redactedRow = (name: string, sensitive?: boolean) => ({
  name,
  value: "",
  valueRedacted: true,
  ...(sensitive === undefined ? {} : { sensitive }),
});

export const sourceConfig = (url: string) => ({
  kind: "cliproxy",
  label: "Proxy",
  url,
  managementKey: REDACTED,
  enabled: true,
});

export const storedText = (secretName: string) =>
  Effect.gen(function* () {
    const store = yield* ServerSecretStore.ServerSecretStore;
    const stored = yield* store.get(secretName);
    return Option.isSome(stored) ? Buffer.from(stored.value).toString("utf8") : undefined;
  });

/** A call that reads file content. Only secret files end in `.bin`. */
export const isSecretRead = ([method, target]: Calls[number]) =>
  (method === "open" || method.startsWith("readFile")) && target.endsWith(".bin");
