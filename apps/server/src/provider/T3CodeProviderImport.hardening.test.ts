import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { UsageLimitSourceId } from "@deva/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import { MAX_SECRET_BYTES, MAX_SETTINGS_BYTES } from "./T3CodeImportFiles.ts";
import { T3CodeProviderImport, keptDriverKinds, make } from "./T3CodeProviderImport.ts";
import {
  FAKE,
  type Settings,
  encode,
  isSecretRead,
  redactedRow,
  runWithImport,
  sourceConfig,
  storedText,
  tryDirLink,
  tryLink,
  writeSource,
} from "./T3CodeProviderImport.testkit.ts";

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

    it.effect("S3 refuses a source that is the server directory through a link or case", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { home, directory } = yield* writeSource({}, []);
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const config = yield* ServerConfig.ServerConfig;
            // Each home names its own fixed source: homeDirectory/.t3/userdata.
            const reason = (homeDirectory: string) =>
              make(keptDriverKinds(), homeDirectory).pipe(
                Effect.flatMap((importer) => importer.preview({})),
                Effect.flip,
                Effect.map((error) =>
                  error._tag === "ProviderImportError" ? error.reason : error._tag,
                ),
              );
            // Another case spelling is the same directory only on a case-insensitive disk.
            const upper = config.stateDir.toUpperCase();
            if (yield* fs.exists(upper)) {
              assert.strictEqual(yield* reason(path.join(upper, "home")), "sameDirectory");
            }
            const linkedHome = path.join(home, "linked-home");
            yield* fs.makeDirectory(path.join(linkedHome, ".t3"), { recursive: true });
            if (yield* tryDirLink(config.stateDir, path.join(linkedHome, ".t3", "userdata"))) {
              assert.strictEqual(yield* reason(linkedHome), "sameDirectory");
            }
            // A source whose secrets directory links to the server's own store.
            const secrets = path.join(directory, "secrets");
            yield* fs.remove(secrets, { recursive: true });
            if (yield* tryDirLink(config.secretsDir, secrets)) {
              assert.strictEqual(yield* reason(home), "sameDirectory");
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
            const error = yield* make(keptDriverKinds(), large.home).pipe(
              Effect.flatMap((other) => other.preview({})),
              Effect.flip,
            );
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
