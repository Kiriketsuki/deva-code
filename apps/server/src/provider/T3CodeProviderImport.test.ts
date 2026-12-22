import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderDriverKind,
  ProviderImportApplyInput,
  ProviderImportPreviewInput,
  type ManagedPolicyDocument,
} from "@deva/contracts";
import { assert, it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import { T3CodeProviderImport, keptDriverKinds, make } from "./T3CodeProviderImport.ts";

const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");
const REDACTED = "\u2022\u2022\u2022\u2022\u2022\u2022";

// Fake values only. Each is long and unique, so a scan of any output finds a leak.
const FAKE = {
  customHeaders: "fake-secret-custom-headers-7f3a91",
  baseUrl: "fake-secret-base-url-2c8d44",
  hubPool: "fake-secret-hub-pool-9b1e07",
  promptCaching: "fake-secret-prompt-caching-4a6f38",
  managementKey: "fake-secret-management-key-5d2c19",
} as const;
const WORK_ENV = [
  ["ANTHROPIC_CUSTOM_HEADERS", FAKE.customHeaders],
  ["ANTHROPIC_BASE_URL", FAKE.baseUrl],
  ["CLAUDE_HUB_POOL", FAKE.hubPool],
  ["ENABLE_PROMPT_CACHING_1H", FAKE.promptCaching],
] as const;
const SOURCE_ID = "cliproxy-nas-8318";
const REFUSE_CLAUDE: ManagedPolicyDocument = {
  schemaVersion: 1,
  organization: "Test",
  limits: { providers: { allowedDrivers: [ProviderDriverKind.make("codex")] } },
};

const redactedVariable = (name: string) => ({
  name,
  value: "",
  sensitive: true,
  valueRedacted: true,
});

const fixtureSettings = {
  someOtherSetting: true,
  providerInstances: {
    grok: {
      driver: "grok",
      displayName: "Grok",
      enabled: true,
      config: { binaryPath: "~/bin/grok" },
    },
    codex: { driver: "codex", usageAccess: "allowed" },
    claudeAgent_proxy: {
      driver: "claudeAgent",
      displayName: "Claude (Proxy)",
      environment: WORK_ENV.map(([name]) => redactedVariable(name)),
      enabled: true,
      usageAccess: "allowed",
      config: { idleCompaction: "beforeCacheExpires", homePath: "~/.claude-proxy" },
    },
    "claude-api": {
      driver: "claudeAgent",
      displayName: "Claude API",
      environment: [redactedVariable("ANTHROPIC_API_KEY")],
      config: { homePath: "~/.claude-api" },
    },
    broken: { displayName: "No driver" },
  },
  usageLimitSources: {
    [SOURCE_ID]: {
      kind: "cliproxy",
      label: "NAS proxy",
      url: "http://nas.example:8318",
      managementKey: REDACTED,
      enabled: true,
    },
  },
};

/** Writes a T3 Code data directory with fake secrets, and returns its path. */
const writeFixture = Effect.fn(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-import-home-" });
  const directory = path.join(home, ".t3", "userdata");
  yield* fs.makeDirectory(path.join(directory, "secrets"), { recursive: true });
  yield* fs.writeFileString(path.join(directory, "settings.json"), JSON.stringify(fixtureSettings));
  for (const [name, value] of WORK_ENV) {
    yield* fs.writeFileString(
      path.join(
        directory,
        "secrets",
        `provider-env-${encode("claudeAgent_proxy")}-${encode(name)}.bin`,
      ),
      value,
    );
  }
  yield* fs.writeFileString(
    path.join(directory, "secrets", `usage-limit-source-${encode(SOURCE_ID)}.bin`),
    FAKE.managementKey,
  );
  return { home, directory };
});

/** Every file below `directory` with a digest of its bytes, to prove a directory did not change. */
const snapshotDirectory = Effect.fn(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;
  const names = yield* fs.readDirectory(directory, { recursive: true });
  const entries: Array<readonly [string, string]> = [];
  for (const name of names.toSorted()) {
    const full = path.join(directory, name);
    const info = yield* fs.stat(full);
    if (info.type !== "File") continue;
    // A digest only: a failed assertion prints the snapshot, and it must not hold secret bytes.
    entries.push([name, yield* digest.digestHex(Digest.sha256, yield* fs.readFile(full))]);
  }
  return entries;
}, Effect.provide(NodeCrypto.layerDigest));

const settingsLayer = (policy?: ManagedPolicyDocument) =>
  ServerSettingsModule.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3-import-deva-" })),
    ),
  );

const runWithImport = <A, E, R>(
  home: string,
  use: Effect.Effect<A, E, R>,
  policy?: ManagedPolicyDocument,
) =>
  Effect.gen(function* () {
    const settings = yield* ServerSettingsModule.ServerSettingsService;
    yield* settings.start;
    const service = yield* make(keptDriverKinds(), home);
    return yield* use.pipe(Effect.provideService(T3CodeProviderImport, service));
  }).pipe(Effect.provide(settingsLayer(policy)));

const byId = <T extends { readonly id: string }>(items: ReadonlyArray<T>, id: string) => {
  const found = items.find((item) => item.id === id);
  assert.isDefined(found, `missing ${id}`);
  return found!;
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("T3CodeProviderImport", (it) => {
  it.effect("previews, applies, and changes nothing on a second apply", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, directory } = yield* writeFixture();
      const sourceBefore = yield* snapshotDirectory(directory);

      yield* runWithImport(
        home,
        Effect.gen(function* () {
          const importer = yield* T3CodeProviderImport;
          const settings = yield* ServerSettingsModule.ServerSettingsService;
          const store = yield* ServerSecretStore.ServerSecretStore;
          const config = yield* ServerConfig.ServerConfig;

          const preview = yield* importer.preview({});
          assert.strictEqual(preview.directory, path.resolve(directory));
          const instances = preview.candidates.filter((c) => c.kind === "providerInstance");
          assert.strictEqual(byId(instances, "grok").status, "driverNotKept");
          assert.strictEqual(byId(instances, "codex").status, "exists");
          assert.strictEqual(byId(instances, "broken").status, "invalid");
          const work = byId(instances, "claudeAgent_proxy");
          assert.strictEqual(work.status, "new");
          assert.strictEqual(work.label, "Claude (Proxy)");
          assert.deepStrictEqual(
            work.secretsFound,
            WORK_ENV.map(([name]) => name),
          );
          assert.deepStrictEqual(work.secretsMissing, []);
          const api = byId(instances, "claude-api");
          assert.strictEqual(api.status, "secretMissing");
          assert.deepStrictEqual(api.secretsMissing, ["ANTHROPIC_API_KEY"]);
          const source = byId(preview.candidates, SOURCE_ID);
          assert.strictEqual(source.status, "new");
          assert.deepStrictEqual(source.secretsFound, ["managementKey"]);

          const applied = yield* importer.apply({
            providerInstanceIds: ["claudeAgent_proxy", "claude-api", "grok", "codex", "nope"],
            usageLimitSourceIds: [SOURCE_ID],
          });
          const outcomes = Object.fromEntries(
            applied.results.map((r) => [`${r.kind}:${r.id}`, `${r.outcome}:${r.status}`]),
          );
          assert.deepStrictEqual(outcomes, {
            "providerInstance:claudeAgent_proxy": "imported:new",
            "providerInstance:claude-api": "imported:secretMissing",
            "providerInstance:grok": "skipped:driverNotKept",
            "providerInstance:codex": "skipped:exists",
            "providerInstance:nope": "skipped:invalid",
            [`usageLimitSource:${SOURCE_ID}`]: "imported:new",
          });

          // Deva Code now holds the instance, with config paths as they were and secrets in its store.
          const current = yield* settings.getSettings;
          const imported = current.providerInstances["claudeAgent_proxy" as never]!;
          assert.strictEqual(imported.driver, "claudeAgent");
          assert.strictEqual(imported.displayName, "Claude (Proxy)");
          assert.deepStrictEqual(imported.config, {
            idleCompaction: "beforeCacheExpires",
            homePath: "~/.claude-proxy",
          });
          assert.deepStrictEqual(
            imported.environment?.map((v) => [v.name, v.value, v.sensitive]),
            WORK_ENV.map(([name, value]) => [name, value, true]),
          );
          for (const [name, value] of WORK_ENV) {
            const stored = yield* store.get(
              `provider-env-${encode("claudeAgent_proxy")}-${encode(name)}`,
            );
            assert.strictEqual(Buffer.from(Option.getOrThrow(stored)).toString("utf8"), value);
          }
          const storedKey = yield* store.get(`usage-limit-source-${encode(SOURCE_ID)}`);
          assert.strictEqual(
            Buffer.from(Option.getOrThrow(storedKey)).toString("utf8"),
            FAKE.managementKey,
          );
          const apiVariables = current.providerInstances["claude-api" as never]!.environment;
          assert.deepStrictEqual(
            apiVariables?.map((v) => [v.name, v.value]),
            [["ANTHROPIC_API_KEY", ""]],
          );
          // The settings file holds no secret value.
          const settingsText = yield* fs.readFileString(config.settingsPath);
          for (const value of Object.values(FAKE)) assert.notInclude(settingsText, value);

          // A second apply changes nothing.
          const devaBefore = yield* snapshotDirectory(config.stateDir);
          const again = yield* importer.apply({
            providerInstanceIds: ["claudeAgent_proxy", "claude-api"],
            usageLimitSourceIds: [SOURCE_ID],
          });
          assert.deepStrictEqual(
            again.results.map((r) => `${r.outcome}:${r.status}`),
            ["skipped:exists", "skipped:exists", "skipped:exists"],
          );
          assert.deepStrictEqual(yield* snapshotDirectory(config.stateDir), devaBefore);
          const second = yield* importer.preview({});
          assert.isTrue(
            second.candidates
              .filter((c) => ["claudeAgent_proxy", "claude-api", SOURCE_ID].includes(c.id))
              .every((c) => c.status === "exists"),
          );
        }),
      );

      // The import never writes to the source directory.
      assert.deepStrictEqual(yield* snapshotDirectory(directory), sourceBefore);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps every fake secret out of responses and logs", () =>
    Effect.gen(function* () {
      const { home } = yield* writeFixture();
      const lines: Array<string> = [];
      const logger = Logger.make(({ message }) => {
        lines.push(JSON.stringify(message));
      });
      const responses = yield* runWithImport(
        home,
        Effect.gen(function* () {
          const importer = yield* T3CodeProviderImport;
          const preview = yield* importer.preview({});
          const applied = yield* importer.apply({
            providerInstanceIds: preview.candidates.map((c) => c.id),
            usageLimitSourceIds: [SOURCE_ID],
          });
          const missing = yield* make(keptDriverKinds(), `${home}-missing`);
          const failed = yield* missing.preview({}).pipe(Effect.flip);
          return [preview, applied, failed, failed.message];
        }),
        // A policy that refuses a driver yields a logged write failure, which the scan also reads.
        REFUSE_CLAUDE,
      ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
      assert.isAbove(lines.length, 0);
      const text = JSON.stringify(responses) + lines.join("\n");
      assert.isTrue(text.includes("claudeAgent_proxy"));
      for (const value of Object.values(FAKE)) assert.notInclude(text, value);
    }).pipe(Effect.scoped),
  );

  it.effect("reports a refused provider as a policy failure and writes nothing", () =>
    Effect.gen(function* () {
      const { home } = yield* writeFixture();
      yield* runWithImport(
        home,
        Effect.gen(function* () {
          const importer = yield* T3CodeProviderImport;
          const settings = yield* ServerSettingsModule.ServerSettingsService;
          const store = yield* ServerSecretStore.ServerSecretStore;
          const applied = yield* importer.apply({
            providerInstanceIds: ["claudeAgent_proxy"],
            usageLimitSourceIds: [],
          });
          assert.deepStrictEqual(
            applied.results.map((r) => [r.outcome, r.failure]),
            [["failed", "policy"]],
          );
          const current = yield* settings.getSettings;
          assert.isFalse(Object.hasOwn(current.providerInstances, "claudeAgent_proxy"));
          const stored = yield* store.get(
            `provider-env-${encode("claudeAgent_proxy")}-${encode("ANTHROPIC_BASE_URL")}`,
          );
          assert.isTrue(Option.isNone(stored));
        }),
        REFUSE_CLAUDE,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("reads only the fixed directory, and refuses a missing one and the server's own", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { home, directory } = yield* writeFixture();
      yield* runWithImport(
        home,
        Effect.gen(function* () {
          const importer = yield* T3CodeProviderImport;
          const config = yield* ServerConfig.ServerConfig;
          const reason = (homeDirectory: string) =>
            make(keptDriverKinds(), homeDirectory).pipe(
              Effect.flatMap((other) => other.preview({})),
              Effect.flip,
              Effect.map((error) =>
                error._tag === "ProviderImportError" ? error.reason : error._tag,
              ),
            );
          assert.strictEqual(yield* reason(`${home}-none`), "settingsNotFound");
          assert.strictEqual(yield* reason(path.join(config.stateDir, "home")), "sameDirectory");
          // No input names a directory: neither schema has the field, and a stray one changes nothing.
          assert.notProperty(ProviderImportPreviewInput.fields, "directory");
          assert.notProperty(ProviderImportApplyInput.fields, "directory");
          const stray = yield* importer.preview({ directory: config.stateDir } as never);
          assert.strictEqual(stray.directory, directory);
        }),
      );
    }).pipe(Effect.scoped),
  );
});
