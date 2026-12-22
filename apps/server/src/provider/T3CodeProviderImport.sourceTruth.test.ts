import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerSettingsModule from "../serverSettings.ts";
import { T3CodeProviderImport } from "./T3CodeProviderImport.ts";
import {
  FAKE,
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

const envSlot = (id: string, name: string) => `provider-env-${encode(id)}-${encode(name)}`;
const sourceSlot = (id: string) => `usage-limit-source-${encode(id)}`;
const withKey = (id: string) => ({
  providerInstances: {
    [id]: { driver: "claudeAgent", environment: [redactedRow("KEY", true)] },
  },
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "T3CodeProviderImport source listing",
  (it) => {
    it.effect("S3 refuses a linked settings.json", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { home, directory } = yield* writeSource(withKey("linked_settings"), []);
        const outside = path.join(home, "outside-settings.json");
        yield* fs.rename(path.join(directory, "settings.json"), outside);
        if (!(yield* tryLink(outside, path.join(directory, "settings.json")))) return;
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const error = yield* importer.preview({}).pipe(Effect.flip);
            assert.strictEqual(
              error._tag === "ProviderImportError" && error.reason,
              "settingsUnreadable",
            );
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S3 treats each slot of a linked secrets directory as missing", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const id = "linked_dir";
        const { home, secrets } = yield* writeSource(withKey(id), []);
        const outside = path.join(home, "outside-secrets");
        yield* fs.makeDirectory(outside);
        yield* fs.writeFileString(path.join(outside, `${envSlot(id, "KEY")}.bin`), FAKE.outside);
        yield* fs.remove(secrets, { recursive: true });
        assert.isTrue(yield* tryDirLink(outside, secrets));
        yield* runWithImport(home, (calls) =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(preview.candidates[0]?.secretsMissing, ["KEY"]);
            yield* importer.apply({ providerInstanceIds: [id], usageLimitSourceIds: [] });
            assert.deepStrictEqual(calls.filter(isSecretRead), []);
            assert.isUndefined(yield* storedText(envSlot(id, "KEY")));
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S3 never reads another slot through a link, and reads each file one time", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { home, secrets } = yield* writeSource(
          {
            providerInstances: {
              alias_a: { driver: "claudeAgent", environment: [redactedRow("KEY", true)] },
              alias_b: { driver: "claudeAgent", environment: [redactedRow("KEY", true)] },
            },
          },
          [[envSlot("alias_b", "KEY"), FAKE.importedKey]],
        );
        const linked = yield* tryLink(
          path.join(secrets, `${envSlot("alias_b", "KEY")}.bin`),
          path.join(secrets, `${envSlot("alias_a", "KEY")}.bin`),
        );
        yield* runWithImport(home, (calls) =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(
              preview.candidates.map((c) => `${c.id}:${c.secretsMissing.join(",")}`),
              ["alias_a:KEY", "alias_b:"],
            );
            const applied = yield* importer.apply({
              providerInstanceIds: ["alias_a", "alias_b"],
              usageLimitSourceIds: [],
            });
            assert.deepStrictEqual(
              applied.results.map((r) => `${r.outcome}:${r.status}`),
              ["imported:secretMissing", "imported:new"],
            );
            assert.isUndefined(yield* storedText(envSlot("alias_a", "KEY")));
            assert.strictEqual(yield* storedText(envSlot("alias_b", "KEY")), FAKE.importedKey);
            assert.strictEqual(calls.filter(isSecretRead).length, 1);
          }),
        );
        // Without the link privilege the alias file is absent, which also counts as missing.
        assert.isBoolean(linked);
      }).pipe(Effect.scoped),
    );

    it.effect("S4 reports both source slots that differ only by case as missing", () =>
      Effect.gen(function* () {
        // base64url("aaa") is YWFh and base64url("aaG") is YWFH: one file on a case-insensitive disk.
        const { home } = yield* writeSource(
          {
            usageLimitSources: {
              aaa: sourceConfig("http://first.example:1"),
              aaG: sourceConfig("http://second.example:2"),
            },
          },
          [[sourceSlot("aaa"), FAKE.ownKey]],
        );
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(
              preview.candidates.map((c) => `${c.id}:${c.status}`),
              ["aaa:secretMissing", "aaG:secretMissing"],
            );
            yield* importer.apply({ providerInstanceIds: [], usageLimitSourceIds: ["aaG"] });
            assert.isUndefined(yield* storedText(sourceSlot("aaG")));
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("S4 marks an ill-formed usage source id or provider id invalid", () =>
      Effect.gen(function* () {
        const loneSource = "src\uD800";
        const loneInstance = "relay\uDC00";
        const { home } = yield* writeSource(
          {
            providerInstances: {
              [loneInstance]: { driver: "claudeAgent", environment: [redactedRow("KEY", true)] },
            },
            usageLimitSources: { [loneSource]: sourceConfig("http://imported.example:1") },
          },
          [[sourceSlot(loneSource), FAKE.importedKey]],
        );
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(
              preview.candidates.map((c) => c.status),
              ["invalid", "invalid"],
            );
            const applied = yield* importer.apply({
              providerInstanceIds: [loneInstance],
              usageLimitSourceIds: [loneSource],
            });
            assert.deepStrictEqual(
              applied.results.map((r) => `${r.outcome}:${r.status}`),
              ["skipped:invalid", "skipped:invalid"],
            );
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("M1 an ordinary create keeps two slots that differ only by case", () =>
      Effect.gen(function* () {
        const { home } = yield* writeSource({}, []);
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const settings = yield* ServerSettingsModule.ServerSettingsService;
            for (const id of ["relay_aaa", "relay_aaG"]) {
              yield* settings.updateProviderInstance({
                operation: "create",
                instanceId: id as never,
                instance: {
                  driver: "claudeAgent",
                  environment: [{ name: "KEY", value: "", sensitive: false }],
                } as never,
              });
            }
            const current = yield* settings.getSettings;
            assert.isTrue(Object.hasOwn(current.providerInstances, "relay_aaa"));
            assert.isTrue(Object.hasOwn(current.providerInstances, "relay_aaG"));
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("M2 refuses an instance whose rows of one name mix a secret and a plain value", () =>
      Effect.gen(function* () {
        const id = "mixed_rows";
        const { home } = yield* writeSource(
          {
            providerInstances: {
              [id]: {
                driver: "claudeAgent",
                environment: [redactedRow("KEY", true), { name: "KEY", value: "plain" }],
              },
            },
          },
          [[envSlot(id, "KEY"), FAKE.importedKey]],
        );
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(
              preview.candidates.map((c) => c.status),
              ["invalid"],
            );
            const applied = yield* importer.apply({
              providerInstanceIds: [id],
              usageLimitSourceIds: [],
            });
            assert.deepStrictEqual(
              applied.results.map((r) => `${r.outcome}:${r.status}`),
              ["skipped:invalid"],
            );
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("M3 marks a padded provider id invalid, and apply does not throw", () =>
      Effect.gen(function* () {
        const padded = " relay_pad ";
        const { home } = yield* writeSource(withKey(padded), []);
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(
              preview.candidates.map((c) => c.status),
              ["invalid"],
            );
            const applied = yield* importer.apply({
              providerInstanceIds: [padded],
              usageLimitSourceIds: [],
            });
            assert.deepStrictEqual(
              applied.results.map((r) => `${r.outcome}:${r.status}`),
              ["skipped:invalid"],
            );
          }),
        );
      }).pipe(Effect.scoped),
    );
  },
);
