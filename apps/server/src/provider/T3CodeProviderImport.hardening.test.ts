import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { UsageLimitSourceId } from "@deva/contracts";
import { assert, it } from "@effect/vitest";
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
import { MAX_SECRET_BYTES, MAX_SETTINGS_BYTES } from "./T3CodeImportFiles.ts";
import { T3CodeProviderImport, keptDriverKinds, make } from "./T3CodeProviderImport.ts";

const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");
const REDACTED = "\u2022\u2022\u2022\u2022\u2022\u2022";

// Fake values only. Each is long and unique, so a scan of any output finds a leak.
const FAKE = {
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
const tryLink = (target: string, link: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.symlink(target, link).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });

const writeSource = Effect.fn(function* (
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

type Settings = ServerSettingsModule.ServerSettingsService["Service"];
type Calls = Array<readonly [method: string, target: string]>;

/** Runs `use` with an importer. `wrap` replaces the settings service the importer sees. */
const runWithImport = <A, E, R>(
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

const redactedRow = (name: string, sensitive?: boolean) => ({
  name,
  value: "",
  valueRedacted: true,
  ...(sensitive === undefined ? {} : { sensitive }),
});

const sourceConfig = (url: string) => ({
  kind: "cliproxy",
  label: "Proxy",
  url,
  managementKey: REDACTED,
  enabled: true,
});

const storedText = (secretName: string) =>
  Effect.gen(function* () {
    const store = yield* ServerSecretStore.ServerSecretStore;
    const stored = yield* store.get(secretName);
    return Option.isSome(stored) ? Buffer.from(stored.value).toString("utf8") : undefined;
  });

/** A call that reads file content. Only secret files end in `.bin`. */
const isSecretRead = ([method, target]: Calls[number]) =>
  (method === "open" || method.startsWith("readFile")) && target.endsWith(".bin");

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "T3CodeProviderImport hardening",
  (it) => {
    it.effect("S1 restores a redacted row as sensitive, whatever its flag says", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const id = "claude_flags";
        const { home } = yield* writeSource(
          {
            providerInstances: {
              [id]: {
                driver: "claudeAgent",
                environment: [redactedRow("FLAG_FALSE", false), redactedRow("FLAG_MISSING")],
              },
            },
          },
          [
            [`provider-env-${encode(id)}-${encode("FLAG_FALSE")}`, FAKE.plainFalse],
            [`provider-env-${encode(id)}-${encode("FLAG_MISSING")}`, FAKE.plainMissing],
          ],
        );
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const settings = yield* ServerSettingsModule.ServerSettingsService;
            const config = yield* ServerConfig.ServerConfig;
            const applied = yield* importer.apply({
              providerInstanceIds: [id],
              usageLimitSourceIds: [],
            });
            assert.deepStrictEqual(
              applied.results.map((r) => r.outcome),
              ["imported"],
            );
            const current = yield* settings.getSettings;
            const rows = current.providerInstances[id as never]!.environment ?? [];
            assert.deepStrictEqual(
              rows.map((row) => [row.name, row.sensitive]),
              [
                ["FLAG_FALSE", true],
                ["FLAG_MISSING", true],
              ],
            );
            const onDisk = yield* fs.readFileString(config.settingsPath);
            const forClient = JSON.stringify(
              ServerSettingsModule.redactServerSettingsForClient(current, {
                secretReferences: true,
                httpUsageLimitSources: true,
              }),
            );
            for (const text of [onDisk, forClient]) {
              assert.notInclude(text, FAKE.plainFalse);
              assert.notInclude(text, FAKE.plainMissing);
            }
            assert.strictEqual(
              yield* storedText(`provider-env-${encode(id)}-${encode("FLAG_FALSE")}`),
              FAKE.plainFalse,
            );
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S2 never replaces a usage source another save created after the preview", () =>
      Effect.gen(function* () {
        const id = "shared-source";
        const { home } = yield* writeSource(
          { usageLimitSources: { [id]: sourceConfig("http://imported.example:1") } },
          [[`usage-limit-source-${encode(id)}`, FAKE.importedKey]],
        );
        let stale: Settings["getSettings"] | undefined;
        yield* runWithImport(
          home,
          () =>
            Effect.gen(function* () {
              const importer = yield* T3CodeProviderImport;
              const settings = yield* ServerSettingsModule.ServerSettingsService;
              const preview = yield* importer.preview({});
              assert.strictEqual(preview.candidates[0]?.status, "new");
              // Another save wins the id. The importer still sees the snapshot from the preview.
              stale = Effect.succeed(yield* settings.getSettings);
              yield* settings.updateSettings({
                usageLimitSources: {
                  [UsageLimitSourceId.make(id)]: {
                    kind: "cliproxy",
                    label: "Own",
                    url: "http://own.example:2",
                    managementKey: FAKE.ownKey,
                    enabled: true,
                  },
                },
              });
              const applied = yield* importer.apply({
                providerInstanceIds: [],
                usageLimitSourceIds: [id],
              });
              assert.deepStrictEqual(
                applied.results.map((r) => `${r.outcome}:${r.status}`),
                ["skipped:exists"],
              );
              const current = yield* settings.getSettings;
              const kept = current.usageLimitSources[UsageLimitSourceId.make(id)]!;
              assert.strictEqual(kept.label, "Own");
              assert.strictEqual((kept as { url?: string }).url, "http://own.example:2");
              assert.strictEqual(
                yield* storedText(`usage-limit-source-${encode(id)}`),
                FAKE.ownKey,
              );
              // The settings service itself refuses a second create of the id, under its lock.
              const refused = yield* settings
                .createUsageLimitSource(UsageLimitSourceId.make(id), kept)
                .pipe(Effect.flip);
              assert.strictEqual(refused.operation, "create-usage-limit-source");
            }),
          (settings) => ({
            ...settings,
            getSettings: Effect.suspend(() => stale ?? settings.getSettings),
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S3 refuses UNC and device paths before any file system call", () =>
      Effect.gen(function* () {
        const { home } = yield* writeSource({}, []);
        yield* runWithImport(home, (calls) =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            for (const directory of [
              "\\\\host.invalid\\share\\userdata",
              "\\\\?\\C:\\userdata",
              "\\\\.\\pipe\\userdata",
              "//host.invalid/share/userdata",
            ]) {
              const error = yield* importer.preview({ directory }).pipe(Effect.flip);
              assert.strictEqual(
                error._tag === "ProviderImportError" && error.reason,
                "invalidDirectory",
              );
            }
            assert.deepStrictEqual(calls, []);
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S3 refuses a source that is the server directory through a link or case", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { home, directory } = yield* writeSource({}, []);
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const config = yield* ServerConfig.ServerConfig;
            const reason = (input: string) =>
              importer.preview({ directory: input }).pipe(
                Effect.flip,
                Effect.map((error) =>
                  error._tag === "ProviderImportError" ? error.reason : error._tag,
                ),
              );
            // Another case spelling is the same directory only on a case-insensitive disk.
            const upper = config.stateDir.toUpperCase();
            if (yield* fs.exists(upper)) {
              assert.strictEqual(yield* reason(upper), "sameDirectory");
            }
            const linked = path.join(home, "linked-state");
            if (yield* tryLink(config.stateDir, linked)) {
              assert.strictEqual(yield* reason(linked), "sameDirectory");
            }
            // A source whose secrets directory links to the server's own store.
            const secrets = path.join(directory, "secrets");
            yield* fs.remove(secrets, { recursive: true });
            if (yield* tryLink(config.secretsDir, secrets)) {
              assert.strictEqual(yield* reason(directory), "sameDirectory");
            }
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S3 treats a linked secret file as missing", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const ids = ["linked_hard", "linked_soft"] as const;
        const { home, secrets } = yield* writeSource(
          {
            providerInstances: Object.fromEntries(
              ids.map((id) => [
                id,
                { driver: "claudeAgent", environment: [redactedRow("KEY", true)] },
              ]),
            ),
          },
          [],
        );
        // Each link has its own target: a hard link raises the link count of its target.
        const outsideHard = path.join(home, "outside-hard.txt");
        const outsideSoft = path.join(home, "outside-soft.txt");
        yield* fs.writeFileString(outsideHard, FAKE.outside);
        yield* fs.writeFileString(outsideSoft, FAKE.outside);
        yield* fs.link(
          outsideHard,
          path.join(secrets, `provider-env-${encode(ids[0])}-${encode("KEY")}.bin`),
        );
        const soft = path.join(secrets, `provider-env-${encode(ids[1])}-${encode("KEY")}.bin`);
        // Without the link privilege, the file is absent, which the import also reports as missing.
        yield* tryLink(outsideSoft, soft);
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            for (const candidate of preview.candidates) {
              assert.deepStrictEqual(candidate.secretsMissing, ["KEY"], candidate.id);
            }
            const applied = yield* importer.apply({
              providerInstanceIds: [...ids],
              usageLimitSourceIds: [],
            });
            assert.deepStrictEqual(
              applied.results.map((r) => `${r.outcome}:${r.status}`),
              ["imported:secretMissing", "imported:secretMissing"],
            );
            for (const id of ids) {
              assert.isUndefined(yield* storedText(`provider-env-${encode(id)}-${encode("KEY")}`));
            }
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S4 skips a candidate whose secret slot matches another one without case", () =>
      Effect.gen(function* () {
        // base64url("aaa") is YWFh and base64url("aaG") is YWFH: one file on a case-insensitive disk.
        const { home } = yield* writeSource(
          {
            providerInstances: {
              relay_aaG: { driver: "claudeAgent", environment: [redactedRow("KEY", true)] },
            },
            usageLimitSources: { aaG: sourceConfig("http://imported.example:1") },
          },
          [
            [`usage-limit-source-${encode("aaG")}`, FAKE.importedKey],
            [`provider-env-${encode("relay_aaG")}-${encode("KEY")}`, FAKE.importedKey],
          ],
        );
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const settings = yield* ServerSettingsModule.ServerSettingsService;
            yield* settings.createUsageLimitSource(UsageLimitSourceId.make("aaa"), {
              kind: "cliproxy",
              label: "Own",
              url: "http://own.example:2",
              managementKey: FAKE.ownKey,
              enabled: true,
            } as never);
            yield* settings.updateProviderInstance({
              operation: "create",
              instanceId: "relay_aaa" as never,
              instance: {
                driver: "claudeAgent",
                environment: [{ name: "KEY", value: FAKE.ownKey, sensitive: true }],
              } as never,
            });
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(
              preview.candidates.map((c) => `${c.id}:${c.status}`),
              ["relay_aaG:exists", "aaG:exists"],
            );
            const applied = yield* importer.apply({
              providerInstanceIds: ["relay_aaG"],
              usageLimitSourceIds: ["aaG"],
            });
            assert.deepStrictEqual(
              applied.results.map((r) => `${r.outcome}:${r.status}`),
              ["skipped:exists", "skipped:exists"],
            );
            assert.strictEqual(
              yield* storedText(`usage-limit-source-${encode("aaa")}`),
              FAKE.ownKey,
            );
            assert.strictEqual(
              yield* storedText(`provider-env-${encode("relay_aaa")}-${encode("KEY")}`),
              FAKE.ownKey,
            );
            const current = yield* settings.getSettings;
            assert.isFalse(Object.hasOwn(current.usageLimitSources, "aaG"));
            assert.isFalse(Object.hasOwn(current.providerInstances, "relay_aaG"));
            // The settings service refuses the collision itself, under its lock.
            const refused = yield* settings
              .createUsageLimitSource(UsageLimitSourceId.make("aaG"), {
                kind: "cliproxy",
                label: "Other",
                url: "http://other.example:3",
                managementKey: FAKE.importedKey,
                enabled: true,
              } as never)
              .pipe(Effect.flip);
            assert.strictEqual(refused.operation, "secret-slot-collision");
            assert.strictEqual(
              yield* storedText(`usage-limit-source-${encode("aaa")}`),
              FAKE.ownKey,
            );
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S5 refuses an oversized settings file and skips an oversized secret", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const big = { padding: "x".repeat(MAX_SETTINGS_BYTES) };
        const large = yield* writeSource(big, []);
        const { home } = yield* writeSource(
          {
            usageLimitSources: { "big-key": sourceConfig("http://imported.example:1") },
          },
          [[`usage-limit-source-${encode("big-key")}`, "k".repeat(MAX_SECRET_BYTES + 1)]],
        );
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const error = yield* importer.preview({ directory: large.directory }).pipe(Effect.flip);
            assert.strictEqual(
              error._tag === "ProviderImportError" && error.reason,
              "settingsUnreadable",
            );
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(preview.candidates[0]?.secretsMissing, ["managementKey"]);
            const applied = yield* importer.apply({
              providerInstanceIds: [],
              usageLimitSourceIds: ["big-key"],
            });
            assert.deepStrictEqual(
              applied.results.map((r) => r.status),
              ["secretMissing"],
            );
            assert.isUndefined(yield* storedText(`usage-limit-source-${encode("big-key")}`));
          }),
        );
        assert.isTrue(
          (yield* fs.stat(path.join(large.directory, "settings.json"))).size > MAX_SETTINGS_BYTES,
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S5 preview reads no secret, and apply reads the selected entries only", () =>
      Effect.gen(function* () {
        const ids = ["chosen", "other"] as const;
        const { home } = yield* writeSource(
          {
            providerInstances: Object.fromEntries(
              ids.map((id) => [
                id,
                { driver: "claudeAgent", environment: [redactedRow("KEY", true)] },
              ]),
            ),
          },
          ids.map(
            (id) => [`provider-env-${encode(id)}-${encode("KEY")}`, FAKE.importedKey] as const,
          ),
        );
        yield* runWithImport(home, (calls) =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(
              preview.candidates.map((c) => c.secretsFound),
              [["KEY"], ["KEY"]],
            );
            assert.deepStrictEqual(calls.filter(isSecretRead), []);
            calls.length = 0;
            yield* importer.apply({ providerInstanceIds: ["chosen"], usageLimitSourceIds: [] });
            const reads = calls.filter(isSecretRead);
            assert.strictEqual(reads.length, 1);
            assert.include(reads[0]![1], `provider-env-${encode("chosen")}-`);
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S6 reads a slot one time when variable names repeat", () =>
      Effect.gen(function* () {
        const id = "dup_rows";
        const name = `provider-env-${encode(id)}-${encode("DUP_KEY")}`;
        const { home } = yield* writeSource(
          {
            providerInstances: {
              [id]: {
                driver: "claudeAgent",
                environment: [redactedRow("DUP_KEY", true), redactedRow("DUP_KEY", true)],
              },
            },
          },
          [[name, FAKE.duplicate]],
        );
        yield* runWithImport(home, (calls) =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(preview.candidates[0]?.secretsFound, ["DUP_KEY", "DUP_KEY"]);
            // The preview resolves the slot one time, and reads no content.
            const probes = calls.filter(
              ([method, target]) => method === "realPath" && target.includes(name),
            );
            assert.strictEqual(probes.length, 1);
            assert.deepStrictEqual(calls.filter(isSecretRead), []);
            calls.length = 0;
            yield* importer.apply({ providerInstanceIds: [id], usageLimitSourceIds: [] });
            assert.strictEqual(calls.filter(isSecretRead).length, 1);
            assert.strictEqual(yield* storedText(name), FAKE.duplicate);
          }),
        );
      }).pipe(Effect.scoped),
    );
  },
);
