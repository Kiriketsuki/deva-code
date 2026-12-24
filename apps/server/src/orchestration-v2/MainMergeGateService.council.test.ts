import {
  DEFAULT_MAIN_MERGE_PROTECTED_PATHS,
  ProviderInstanceId,
  resolveMainMergeGrant,
  type MainMergeGrant,
  type MainMergeInvariant,
} from "@deva/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { GateReviewRunner, layerTextGenerators, type ModelFamily } from "./GateReviewRunner.ts";
import {
  CHECK_APP_ID,
  HEAD_SHA,
  OWNER,
  makeFakeForge,
  makeFakeReviewer,
  makeGovernanceLayer,
  type FakeForge,
  type FakeReviewer,
} from "./governance.testkit.ts";
import {
  evaluateGateReview,
  evaluateTestRatchet,
  matchesProtectedPath,
} from "./MainMergeGateInvariants.ts";
import { MainMergeGateService } from "./MainMergeGateService.ts";

const STAMP = { updatedAt: "2026-12-19T00:00:00.000Z", updatedBy: "user" };
const standard = resolveMainMergeGrant(
  { preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] },
  STAMP,
);

interface Setup {
  readonly forge: FakeForge;
  readonly reviewer: FakeReviewer;
}

const setup = (edit?: (value: Setup) => void): Setup => {
  const value = { forge: makeFakeForge(), reviewer: makeFakeReviewer() };
  edit?.(value);
  return value;
};

const evaluate = (value: Setup, grant: MainMergeGrant = standard) =>
  Effect.gen(function* () {
    const gate = yield* MainMergeGateService;
    return yield* gate.evaluate({
      ownerThreadId: OWNER,
      grant,
      pr: value.forge.pr,
      authorFamilies: ["claude"],
    });
  });

const run = <A, E>(value: Setup, effect: Effect.Effect<A, E, MainMergeGateService>) =>
  effect.pipe(Effect.provide(makeGovernanceLayer(value)));

const failed = (results: ReadonlyArray<{ invariant: MainMergeInvariant; passed: boolean }>) =>
  results.filter((result) => !result.passed).map((result) => result.invariant);

describe("F2 gate reviews key on the repository and head", () => {
  it.effect("a NO GO blocks every URL form and every PR at the same head", () => {
    const value = setup(({ reviewer }) => {
      reviewer.payload = () => ({
        verdict: "NO GO",
        headSha: HEAD_SHA,
        testQualityOk: true,
        findings: ["bug"],
      });
    });
    return run(
      value,
      Effect.gen(function* () {
        assert.isFalse((yield* evaluate(value)).passed);
        value.reviewer.payload = () => ({
          verdict: "GO",
          headSha: HEAD_SHA,
          testQualityOk: true,
          findings: [],
        });
        const variants = [
          { repository: "ACME/Widgets", prUrl: "https://github.com/ACME/Widgets/pull/7/" },
          {
            repository: "acme/widgets",
            prUrl: "https://github.com/acme/widgets/pull/9",
            number: 9,
          },
        ];
        for (const variant of variants) {
          value.forge.pr = { ...value.forge.pr, ...variant };
          const result = yield* evaluate(value);
          assert.isFalse(result.passed, variant.prUrl);
          assert.match(
            result.reasons.join(" "),
            /independent reviewer already rejected this commit/,
          );
        }
        assert.strictEqual(value.reviewer.prompts.length, 1);
      }),
    );
  });
});

describe("F3 reviewer independence from every author family", () => {
  const review = (authorFamilies: ReadonlyArray<ModelFamily>, reviewerFamily: ModelFamily) =>
    evaluateGateReview({
      authorFamilies,
      reviewerFamily,
      headSha: HEAD_SHA,
      verdict: "GO",
      verdictHeadSha: HEAD_SHA,
      testQualityOk: true,
      findings: [],
    }).result.passed;

  it("fails a reviewer from any author family and fails closed on unknown", () => {
    assert.isFalse(review(["claude", "openai"], "openai"));
    assert.isFalse(review([], "openai"));
    assert.isFalse(review(["claude", "unknown"], "gemini"));
    assert.isFalse(review(["claude"], "unknown"));
    assert.isTrue(review(["claude", "openai"], "gemini"));
  });

  const runnerLayer = (models: ReadonlyArray<string>) =>
    layerTextGenerators.pipe(
      Layer.provide(
        Layer.mergeAll(
          ServerSettings.layerTest({
            textGenerators: {
              [ProviderInstanceId.make("gen")]: {
                kind: "openaiCompatible",
                baseUrl: "https://models.example.test/v1",
                apiKey: "",
                enabled: true,
              },
            },
          }),
          Layer.succeed(
            TextGenerators.TextGenerators,
            TextGenerators.TextGenerators.of({
              runner: () => Effect.undefined,
              listModels: () =>
                Effect.succeed({ models: models.map((id) => ({ id, name: id }) as never) }),
            }),
          ),
        ),
      ),
    );

  it.effect("the runner fails closed when every reviewer shares an author family", () =>
    Effect.gen(function* () {
      const runner = yield* GateReviewRunner;
      const error = yield* Effect.flip(
        runner.run({ prompt: "p", authorFamilies: ["claude", "openai"] }),
      );
      assert.match(String((error.cause as Error).message), /every model family/);
    }).pipe(Effect.provide(runnerLayer(["gpt-5.5"]))),
  );
});

describe("F7 default protected paths", () => {
  it.each([
    ".github/actions/setup/action.yml",
    ".github/CODEOWNERS",
    ".github/dependabot.yml",
    "CODEOWNERS",
    "scripts/release.ts",
    "apps/server/scripts/seed.ts",
    "evals/cases/merge.json",
    "apps/server/src/persistence/Migrations/167_ThreadConstitutions.ts",
    "oxlint-plugin-deva/rules/no-low-value-comments.ts",
    "knip.config.ts",
    "codecov.yml",
    "apps/server/src/mcp/McpToolAccess.ts",
    "apps/server/src/mcp/governanceToolGate.ts",
    "packages/contracts/src/governanceShellGuard.ts",
  ])("protects %s", (path) => {
    assert.isTrue(matchesProtectedPath(path, DEFAULT_MAIN_MERGE_PROTECTED_PATHS));
  });

  it.effect("a grant stored with old paths still protects the current defaults", () => {
    const value = setup(({ forge }) => {
      forge.files = [
        { path: ".github/actions/setup/action.yml", status: "modified", patch: "+x" },
        ...forge.files,
      ];
    });
    return run(
      value,
      Effect.gen(function* () {
        const result = yield* evaluate(value, { ...standard, protectedPaths: ["infra/**"] });
        assert.include(failed(result.invariantResults), "protected_paths_untouched");
      }),
    );
  });
});

describe("F8 skip and focus markers", () => {
  const ratchet = (line: string) =>
    evaluateTestRatchet({
      files: [{ path: "src/a.test.ts", status: "modified", patch: `@@ -1 +1 @@\n+${line}` }],
      baseMetrics: { testCount: 1, coveragePct: 1, appId: CHECK_APP_ID },
      headMetrics: { testCount: 1, coveragePct: 1, appId: CHECK_APP_ID },
      requireTestsForNonDoc: false,
    }).passed;

  it.each([
    "it.skip('x', () => {})",
    "describe.only('x', () => {})",
    "test.todo('x')",
    "it.skipIf(process.env.CI)('x', () => {})",
    "it.runIf(false)('x', () => {})",
    "describe.skip.each([1])('x', () => {})",
    "test.only.each`a`('x', () => {})",
    "xit('x', () => {})",
    "xtest('x', () => {})",
    "xdescribe('x', () => {})",
    "fit('x', () => {})",
    "fdescribe('x', () => {})",
    "test('x', { skip: true }, () => {})",
    "test('x', { only: true }, () => {})",
    "it('x', { todo: 'later' }, () => {})",
    "@pytest.mark.skip(reason='x')",
    "t.Skip()",
  ])("fails on %s", (line) => {
    assert.isFalse(ratchet(line));
  });

  it.each([
    "process.exit(1)",
    "state.todo = 1",
    "const skip = options.skip ?? false",
    "outfit('x')",
    "it('skips nothing', () => {})",
  ])("passes %s", (line) => {
    assert.isTrue(ratchet(line));
  });
});
