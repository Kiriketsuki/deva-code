import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId, type ServerSettings } from "@deva/contracts";
import { assert, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import { mapSettingsSecrets, slotStems } from "../settingsSecrets.ts";
import { coversSlot } from "./T3CodeImportFiles.ts";
import { T3CodeProviderImport } from "./T3CodeProviderImport.ts";
import {
  FAKE,
  REDACTED,
  type Settings,
  encode,
  isSecretRead,
  redactedRow,
  runWithImport,
  storedText,
  writeSource,
} from "./T3CodeProviderImport.testkit.ts";

const configSlot = (id: string, field: string) =>
  `provider-config-${encode(id)}-${encode("opencode")}-${encode(field)}`;
const envSlot = (id: string, name: string) => `provider-env-${encode(id)}-${encode(name)}`;
const openCode = (url: string, extra: object = {}) => ({
  driver: "opencode",
  config: { serverUrl: url, serverPassword: REDACTED },
  ...extra,
});

/** Entries that fail to decode. T3 Code can still hold a secret file for each of them. */
const BROKEN: ReadonlyArray<object> = [
  openCode("http://second.example:4096", { displayName: "" }),
  { ...openCode("http://second.example:4096"), driver: " opencode", environment: [{ name: 1 }] },
  {
    driver: "opencode",
    environment: "none",
    config: { serverUrl: "http://second.example:4096", serverPassword: { host: REDACTED } },
  },
];

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "T3CodeProviderImport slot claims",
  (it) => {
    it.effect("S4 reads no config secret of an id whose slot file another raw id shares", () =>
      Effect.gen(function* () {
        // base64url("aaa") is YWFh and base64url("aaG") is YWFH: one file on a case-insensitive disk.
        const pairs = [
          ["aaa", "aaG"],
          ["aaG", "aaa"],
        ] as const;
        for (const broken of BROKEN) {
          for (const [reader, other] of pairs) {
            const slot = configSlot(reader, "serverPassword");
            const { home } = yield* writeSource(
              {
                providerInstances: {
                  [reader]: openCode("http://first.example:4096"),
                  [other]: broken,
                },
              },
              [[slot, FAKE.importedKey]],
            );
            yield* runWithImport(home, (calls) =>
              Effect.gen(function* () {
                const fs = yield* FileSystem.FileSystem;
                const importer = yield* T3CodeProviderImport;
                const settings = yield* ServerSettingsModule.ServerSettingsService;
                const config = yield* ServerConfig.ServerConfig;
                const preview = yield* importer.preview({});
                assert.deepStrictEqual(
                  preview.candidates.map((c) => `${c.id}:${c.status}:${c.secretsMissing.join()}`),
                  [`${reader}:secretMissing:serverPassword`, `${other}:invalid:`],
                );
                const applied = yield* importer.apply({
                  providerInstanceIds: [reader, other],
                  usageLimitSourceIds: [],
                });
                assert.deepStrictEqual(
                  applied.results.map((r) => `${r.outcome}:${r.status}`),
                  ["imported:secretMissing", "skipped:invalid"],
                );
                assert.strictEqual(calls.filter(isSecretRead).length, 0);
                assert.isUndefined(yield* storedText(slot));
                const current = yield* settings.getSettings;
                const saved = current.providerInstances[ProviderInstanceId.make(reader)];
                assert.notInclude(JSON.stringify(saved), FAKE.importedKey);
                assert.notInclude(yield* fs.readFileString(config.settingsPath), FAKE.importedKey);
              }),
            );
          }
        }
      }).pipe(Effect.scoped),
    );

    it.effect("S4 reads no secret of an instance whose own rows share one slot file", () =>
      Effect.gen(function* () {
        const id = "twin_rows";
        const { home } = yield* writeSource(
          {
            providerInstances: {
              [id]: {
                driver: "claudeAgent",
                environment: [redactedRow("aaa", true), redactedRow("aaG", true)],
              },
            },
          },
          [[envSlot(id, "aaa"), FAKE.importedKey]],
        );
        yield* runWithImport(home, (calls) =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const applied = yield* importer.apply({
              providerInstanceIds: [id],
              usageLimitSourceIds: [],
            });
            assert.strictEqual(applied.results[0]?.outcome, "skipped");
            assert.strictEqual(calls.filter(isSecretRead).length, 0);
            assert.isUndefined(yield* storedText(envSlot(id, "aaa")));
          }),
        );
      }).pipe(Effect.scoped),
    );

    it("each slot name of an entry continues a stem of its raw id, and no other name does", () => {
      const id = "relay>";
      const sourceId = "proxy.one";
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [id]: {
            driver: "opencode",
            environment: [{ name: "KEY", value: "", sensitive: true, valueRedacted: true }],
            config: { serverPassword: { " Host.Example ": REDACTED, other: REDACTED } },
          },
          plain: { driver: "codex", config: { serverPassword: REDACTED } },
        },
        usageLimitSources: {
          [sourceId]: { kind: "cliproxy", url: "http://x.example", managementKey: REDACTED },
        },
        textGenerators: {
          [id]: { kind: "anthropic", baseUrl: "http://x.example", apiKey: REDACTED },
        },
        decisionEngine: { ...DEFAULT_SERVER_SETTINGS.decisionEngine, localApiKey: REDACTED },
      } as unknown as ServerSettings;
      const names: Array<string> = [];
      mapSettingsSecrets(settings, (secret) => {
        names.push(secret.secretName);
        return secret;
      });
      const stems = [
        slotStems.providerEnvironment(encode(id)),
        slotStems.providerConfig(encode(id)),
        slotStems.usageLimitSource(encode(sourceId)),
      ];
      const covered = names.filter((name) => stems.some((stem) => coversSlot(stem, name)));
      assert.deepStrictEqual(covered, [
        `provider-config-${encode(id)}-${encode("opencode")}-${encode("serverPassword")}-${encode("host.example")}`,
        `provider-config-${encode(id)}-${encode("opencode")}-${encode("serverPassword")}-${encode("other")}`,
        envSlot(id, "KEY"),
        `usage-limit-source-${encode(sourceId)}`,
      ]);
      // The other names belong to entries the import never reads: no stem covers one of them.
      assert.isAbove(names.length, covered.length + 1);
      assert.isTrue(names.includes(`text-generator-${encode(id)}-${encode("apiKey")}`));
    });

    it.effect("M-expansion encodes a refused id at most one time, whatever its row count", () =>
      Effect.gen(function* () {
        const longId = "x".repeat(100_000);
        const rows = Array.from({ length: 200 }, (_, index) => redactedRow(`VAR_${index}`, true));
        const { home } = yield* writeSource(
          {
            providerInstances: { [longId]: { driver: "claudeAgent", environment: rows } },
            usageLimitSources: {
              [longId]: { kind: "cliproxy", url: "http://x.example:1", managementKey: REDACTED },
            },
          },
          [],
        );
        yield* runWithImport(home, () =>
          Effect.gen(function* () {
            const importer = yield* T3CodeProviderImport;
            const encoded = vi.spyOn(Buffer, "from");
            let ofLongId = 0;
            const preview = yield* importer.preview({}).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  ofLongId = encoded.mock.calls.filter(([value]) => value === longId).length;
                  encoded.mockRestore();
                }),
              ),
            );
            // One entry of each kind holds the id.
            assert.isAtMost(ofLongId, 2);
            assert.deepStrictEqual(
              preview.candidates.map((c) => c.status),
              ["invalid", "invalid"],
            );
            const applied = yield* importer.apply({
              providerInstanceIds: [longId],
              usageLimitSourceIds: [longId],
            });
            assert.deepStrictEqual(
              applied.results.map((r) => `${r.outcome}:${r.status}`),
              ["skipped:invalid", "skipped:invalid"],
            );
          }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("L-textgen skips an instance whose id a text generator took after the preview", () =>
      Effect.gen(function* () {
        const id = "claude_shared";
        const { home } = yield* writeSource(
          {
            providerInstances: {
              [id]: { driver: "claudeAgent", environment: [redactedRow("KEY", true)] },
            },
          },
          [[envSlot(id, "KEY"), FAKE.importedKey]],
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
              // Another save takes the id. The importer still sees the snapshot from the preview.
              stale = Effect.succeed(yield* settings.getSettings);
              yield* settings.updateSettings({
                textGenerators: {
                  [ProviderInstanceId.make(id)]: {
                    kind: "anthropic",
                    baseUrl: "http://own.example:2",
                    apiKey: FAKE.ownKey,
                    enabled: true,
                  },
                },
              });
              const applied = yield* importer.apply({
                providerInstanceIds: [id],
                usageLimitSourceIds: [],
              });
              assert.deepStrictEqual(
                applied.results.map((r) => `${r.outcome}:${r.status}`),
                ["skipped:exists"],
              );
              const current = yield* settings.getSettings;
              assert.isFalse(Object.hasOwn(current.providerInstances, id));
              assert.isTrue(Object.hasOwn(current.textGenerators, id));
              assert.isUndefined(yield* storedText(envSlot(id, "KEY")));
              // The settings service itself refuses the id, under its lock.
              const refused = yield* settings
                .importProviderInstance(ProviderInstanceId.make(id), {
                  driver: "claudeAgent",
                } as never)
                .pipe(Effect.flip);
              assert.strictEqual(refused.operation, "create-provider-instance");
            }),
          (settings) => ({
            ...settings,
            getSettings: Effect.suspend(() => stale ?? settings.getSettings),
          }),
        );
      }).pipe(Effect.scoped),
    );
  },
);
