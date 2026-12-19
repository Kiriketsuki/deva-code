import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  RELEASE_PACKAGE_FILES,
  bumpReleasePackageVersions,
  computeNextSemver,
  resolveBumpLevel,
  writeGitHubOutputs,
} from "./bump-release-version.mjs";
import { releasePackageFiles } from "./lib/tagged-source-version.ts";

const writeManifestFixtures = Effect.fn("writeManifestFixtures")(function* (
  rootDir: string,
  version: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (const relativePath of releasePackageFiles) {
    const filePath = path.join(rootDir, relativePath);
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(
      filePath,
      `${JSON.stringify({ name: relativePath, version, private: true }, null, 2)}\n`,
    );
  }
});

const readManifestVersions = Effect.fn("readManifestVersions")(function* (rootDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const versions = new Map<string, string>();

  for (const relativePath of releasePackageFiles) {
    const filePath = path.join(rootDir, relativePath);
    const content = yield* fs.readFileString(filePath);
    const parsed = JSON.parse(content) as { version: string };
    versions.set(relativePath, parsed.version);
  }

  return versions;
});

it.layer(NodeServices.layer)("bump-release-version", (it) => {
  it.effect("keeps RELEASE_PACKAGE_FILES identical to tagged-source-version", () =>
    Effect.sync(() => {
      assert.deepStrictEqual([...RELEASE_PACKAGE_FILES], [...releasePackageFiles]);
    }),
  );

  it.effect("prioritizes explicit bump labels over branch prefixes and titles", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        resolveBumpLevel({
          labels: ["  Bump:None ", "bump:major"],
          headRef: "feature/new-thing",
          title: "feat!: breaking change",
          body: "BREAKING CHANGE: removed legacy API",
        }),
        { level: "none", reason: "label bump:none" },
      );

      assert.deepStrictEqual(
        resolveBumpLevel({
          labels: ["bump:major"],
          headRef: "fix/typo",
          title: "fix: typo",
        }),
        { level: "major", reason: "label bump:major" },
      );

      assert.deepStrictEqual(
        resolveBumpLevel({
          labels: ["BUMP:MINOR"],
          headRef: "chore/cleanup",
          title: "chore: cleanup",
        }),
        { level: "minor", reason: "label bump:minor" },
      );

      assert.deepStrictEqual(
        resolveBumpLevel({
          labels: ["bump:patch"],
          headRef: "feature/big-one",
          title: "feat!: rewrite",
        }),
        { level: "patch", reason: "label bump:patch" },
      );
    }),
  );

  it.effect("resolves bump level from head branch prefix", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        resolveBumpLevel({ headRef: "feature/42-auto-bump", title: "chore: tweak" }),
        { level: "minor", reason: "branch prefix feature/" },
      );
      assert.deepStrictEqual(
        resolveBumpLevel({ headRef: "FEAT/43-shortcut", title: "fix: tweak" }),
        { level: "minor", reason: "branch prefix feat/" },
      );

      for (const prefix of [
        "bug/",
        "hotfix/",
        "fix/",
        "task/",
        "chore/",
        "refactor/",
        "docs/",
        "test/",
        "ci/",
      ]) {
        assert.deepStrictEqual(
          resolveBumpLevel({ headRef: `${prefix}10-work`, title: "feat!: should lose to branch" }),
          { level: "patch", reason: `branch prefix ${prefix}` },
        );
      }
    }),
  );

  it.effect("falls back to conventional commit title and body rules", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        resolveBumpLevel({ headRef: "main-update", title: "feat(server)!: drop old API" }),
        { level: "major", reason: "conventional commit breaking title" },
      );
      assert.deepStrictEqual(
        resolveBumpLevel({
          headRef: "misc/update",
          title: "refactor: clean contract",
          body: "Details\n\nBREAKING CHANGE: payload shape changed",
        }),
        { level: "major", reason: "BREAKING CHANGE in PR body" },
      );
      assert.deepStrictEqual(resolveBumpLevel({ headRef: "misc/add", title: "feat: add panel" }), {
        level: "minor",
        reason: "conventional commit feat title",
      });
      assert.deepStrictEqual(
        resolveBumpLevel({ headRef: "misc/add", title: "feat(web): add panel" }),
        { level: "minor", reason: "conventional commit feat title" },
      );
      assert.deepStrictEqual(
        resolveBumpLevel({ headRef: "misc/tidy", title: "Update README notes" }),
        { level: "patch", reason: "default patch bump" },
      );
    }),
  );

  it.effect("computes next semver across bump levels and prerelease suffixes", () =>
    Effect.sync(() => {
      assert.strictEqual(computeNextSemver("0.2.8", "patch"), "0.2.9");
      assert.strictEqual(computeNextSemver("0.2.8", "minor"), "0.3.0");
      assert.strictEqual(computeNextSemver("0.2.8", "major"), "1.0.0");
      assert.strictEqual(computeNextSemver("0.2.8", "none"), "0.2.8");
      assert.strictEqual(computeNextSemver("0.2.7-b", "patch"), "0.2.8");
      assert.strictEqual(computeNextSemver("0.2.7-b+build.4", "minor"), "0.3.0");
      assert.strictEqual(computeNextSemver("1.4.2-rc.1", "major"), "2.0.0");

      assert.throws(() => computeNextSemver("v0.2.8", "patch"), /Invalid semver version/);
      assert.throws(() => computeNextSemver("0.2", "patch"), /Invalid semver version/);
      assert.throws(() => computeNextSemver("not-a-version", "minor"), /Invalid semver version/);
      assert.throws(() => computeNextSemver("0.2.8", "invalid" as "patch"), /Unsupported bump/);
    }),
  );

  it.effect(
    "writes bumped versions, preserves pretty JSON, and handles dry-run/none/idempotency",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "bump-release-version-" });

        yield* writeManifestFixtures(rootDir, "0.2.7-b");

        const skipped = bumpReleasePackageVersions({ rootDir, level: "none" });
        assert.deepStrictEqual(skipped, {
          oldVersion: "0.2.7-b",
          newVersion: "0.2.7-b",
          changed: false,
          updatedFiles: [],
        });

        const dryRun = bumpReleasePackageVersions({ rootDir, level: "patch", dryRun: true });
        assert.deepStrictEqual(dryRun, {
          oldVersion: "0.2.7-b",
          newVersion: "0.2.8",
          changed: true,
          updatedFiles: [...releasePackageFiles],
        });
        assert.deepStrictEqual(
          Array.from((yield* readManifestVersions(rootDir)).entries()),
          releasePackageFiles.map((relativePath) => [relativePath, "0.2.7-b"]),
        );

        const applied = bumpReleasePackageVersions({ rootDir, level: "patch" });
        assert.deepStrictEqual(applied, {
          oldVersion: "0.2.7-b",
          newVersion: "0.2.8",
          changed: true,
          updatedFiles: [...releasePackageFiles],
        });
        assert.deepStrictEqual(
          Array.from((yield* readManifestVersions(rootDir)).entries()),
          releasePackageFiles.map((relativePath) => [relativePath, "0.2.8"]),
        );

        const serverManifest = yield* fs.readFileString(
          path.join(rootDir, "apps/server/package.json"),
        );
        assert.isTrue(serverManifest.endsWith("\n"));
        assert.isTrue(serverManifest.includes('  "version": "0.2.8"'));

        const minorApplied = bumpReleasePackageVersions({ rootDir, level: "minor" });
        assert.strictEqual(minorApplied.newVersion, "0.3.0");
        assert.isTrue(minorApplied.changed);

        // Re-writing a manifest that already matches the target version skips it.
        yield* fs.writeFileString(
          path.join(rootDir, "apps/server/package.json"),
          `${JSON.stringify({ name: "apps/server/package.json", version: "0.2.8", private: true }, null, 2)}\n`,
        );
        const partial = bumpReleasePackageVersions({ rootDir, level: "patch" });
        assert.deepStrictEqual(partial, {
          oldVersion: "0.2.8",
          newVersion: "0.2.9",
          changed: true,
          updatedFiles: [...releasePackageFiles],
        });

        yield* fs.writeFileString(
          path.join(rootDir, "apps/web/package.json"),
          `${JSON.stringify({ name: "apps/web/package.json", version: "0.2.10", private: true }, null, 2)}\n`,
        );
        const idempotentPartial = bumpReleasePackageVersions({ rootDir, level: "patch" });
        assert.deepStrictEqual(idempotentPartial.updatedFiles, [
          "apps/server/package.json",
          "apps/desktop/package.json",
          "packages/contracts/package.json",
        ]);
      }),
  );

  it.effect("appends sanitized single-line entries to GITHUB_OUTPUT", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "bump-release-gh-output-" });
      const outputPath = path.join(tempDir, "github_output");

      writeGitHubOutputs(outputPath, {
        old_version: "0.2.8",
        new_version: "0.2.9",
        bump_level: "patch",
        reason: "line 1\nline 2",
        changed: true,
      });

      const content = yield* fs.readFileString(outputPath);
      assert.strictEqual(
        content,
        [
          "old_version=0.2.8",
          "new_version=0.2.9",
          "bump_level=patch",
          "reason=line 1 line 2",
          "changed=true",
          "",
        ].join("\n"),
      );
    }),
  );
});
