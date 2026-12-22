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
  writeSource,
} from "./T3CodeProviderImport.testkit.ts";

const sourceSlot = (id: string) => `usage-limit-source-${encode(id)}`;
const envSlot = (id: string, name: string) => `provider-env-${encode(id)}-${encode(name)}`;
const statusById = (candidates: ReadonlyArray<{ readonly id: string; readonly status: string }>) =>
  Object.fromEntries(candidates.map((candidate) => [candidate.id, candidate.status]));

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "T3CodeProviderImport slot owners and fixed root",
  (it) => {
    it.effect("S4 refuses two source ids that encode to one slot file, and reads no secret", () =>
      Effect.gen(function* () {
        const lone = "src\uD800";
        const replaced = "src\uFFFD";
        assert.strictEqual(sourceSlot(lone), sourceSlot(replaced));
        const { home } = yield* writeSource(
          {
            usageLimitSources: {
              [lone]: sourceConfig("http://first.example:8318"),
              [replaced]: sourceConfig("http://second.example:8318"),
            },
          },
          [[sourceSlot(replaced), FAKE.importedKey]],
        );
        yield* runWithImport(home, (calls) =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const settings = yield* ServerSettingsModule.ServerSettingsService;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(statusById(preview.candidates), {
              [lone]: "invalid",
              [replaced]: "invalid",
            });
            const applied = yield* importer.apply({
              providerInstanceIds: [],
              usageLimitSourceIds: [replaced],
            });
            assert.deepStrictEqual(
              applied.results.map((result) => `${result.outcome}:${result.status}`),
              ["skipped:invalid"],
            );
            assert.strictEqual(calls.filter(isSecretRead).length, 0);
            const current = yield* settings.getSettings;
            assert.deepStrictEqual(Object.keys(current.usageLimitSources), []);
            assert.isUndefined(yield* storedText(sourceSlot(replaced)));
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("M2 refuses a restored row followed by a sensitive empty row of one name", () =>
      Effect.gen(function* () {
        const id = "claude_mixed";
        const { home } = yield* writeSource(
          {
            providerInstances: {
              [id]: {
                driver: "claudeAgent",
                environment: [
                  redactedRow("KEY", true),
                  { name: "KEY", sensitive: true, value: "" },
                ],
              },
            },
          },
          [[envSlot(id, "KEY"), FAKE.ownKey]],
        );
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.strictEqual(statusById(preview.candidates)[id], "invalid");
            const applied = yield* importer.apply({
              providerInstanceIds: [id],
              usageLimitSourceIds: [],
            });
            assert.strictEqual(applied.results[0]?.outcome, "skipped");
            assert.isUndefined(yield* storedText(envSlot(id, "KEY")));
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("refuses a fixed root whose userdata or .t3 directory is a link", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const elsewhere = yield* writeSource(
          { usageLimitSources: { other: sourceConfig("http://other.example:8318") } },
          [[sourceSlot("other"), FAKE.importedKey]],
        );
        const linkedUserdata = yield* fs.makeTempDirectoryScoped({ prefix: "t3-import-home-" });
        yield* fs.makeDirectory(path.join(linkedUserdata, ".t3"));
        const linkedT3 = yield* fs.makeTempDirectoryScoped({ prefix: "t3-import-home-" });
        const linked =
          (yield* tryDirLink(elsewhere.directory, path.join(linkedUserdata, ".t3", "userdata"))) &&
          (yield* tryDirLink(path.join(elsewhere.home, ".t3"), path.join(linkedT3, ".t3")));
        if (!linked) return;
        for (const home of [linkedUserdata, linkedT3]) {
          yield* runWithImport(home, () =>
            Effect.gen(function* () {
              const importer = yield* T3CodeProviderImport;
              const error = yield* importer.preview({}).pipe(Effect.flip);
              assert.strictEqual(
                error._tag === "ProviderImportError" && error.reason,
                "invalidDirectory",
              );
              const applyError = yield* importer
                .apply({ providerInstanceIds: [], usageLimitSourceIds: ["other"] })
                .pipe(Effect.flip);
              assert.strictEqual(applyError._tag, "ProviderImportError");
              assert.isUndefined(yield* storedText(sourceSlot("other")));
            }),
          );
        }
      }).pipe(Effect.scoped),
    );

    it.effect("refuses reserved names as usage source and provider instance ids", () =>
      Effect.gen(function* () {
        const { home } = yield* writeSource(
          JSON.parse(
            `{"usageLimitSources":{"__proto__":${JSON.stringify(sourceConfig("http://proto.example:8318"))}},` +
              `"providerInstances":{"constructor":{"driver":"claudeAgent"},"prototype":{"driver":"codex"}}}`,
          ),
          [[sourceSlot("__proto__"), FAKE.importedKey]],
        );
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const preview = yield* importer.preview({});
            assert.deepStrictEqual(statusById(preview.candidates), {
              ["__proto__"]: "invalid",
              constructor: "invalid",
              prototype: "invalid",
            });
            const applied = yield* importer.apply({
              providerInstanceIds: [],
              usageLimitSourceIds: ["__proto__"],
            });
            assert.strictEqual(applied.results[0]?.outcome, "skipped");
            assert.isUndefined(yield* storedText(sourceSlot("__proto__")));
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("refuses a source with more entries of one kind than one apply can select", () =>
      Effect.gen(function* () {
        const sources = Object.fromEntries(
          Array.from({ length: 257 }, (_, index) => [
            `source-${index}`,
            sourceConfig(`http://s${index}.example:8318`),
          ]),
        );
        const { home } = yield* writeSource({ usageLimitSources: sources }, []);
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
  },
);
