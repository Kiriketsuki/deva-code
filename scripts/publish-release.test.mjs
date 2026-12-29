import * as NodeFS from "node:fs";
import { expect, it } from "vite-plus/test";

const workflow = NodeFS.readFileSync(
  new URL("../.github/workflows/build-platforms.yml", import.meta.url),
  "utf8",
);
const job = workflow.slice(workflow.indexOf("\n  publish-release:"));
const platforms = ["build-linux", "build-windows", "build-macos", "build-android"];

it("checks migrations before builds and separates upload from publication on dispatch only", () => {
  expect(workflow).not.toMatch(/^  release:|github\.event/m);
  const meta = workflow.slice(workflow.indexOf("\n  meta:"), workflow.indexOf("\n  build-bundle:"));
  expect(meta).toContain("node scripts/publish-release.mjs check");
  for (const block of [meta, job]) {
    expect(block).toContain("scripts/publish-release.mjs\n");
    expect(block).toContain("apps/server/src/persistence/Migrations\n");
  }
  expect(job).toContain("group: publish-latest\n      cancel-in-progress: false");
  expect(job).toMatch(
    /mjs stage\s+- name: [^\n]+\s+if: \$\{\{ success\(\) && !cancelled\(\) \}\}[\s\S]*mjs publish/,
  );
});

it("evaluates the publish condition for every combination of build results", () => {
  const condition = (/^    if: (.+(?:\n      .+)*)/m.exec(job)?.[1] ?? "")
    .replace(/^>-\s+/, "")
    .replace(/\s+/g, " ");
  const expression = condition
    .replace(/^\$\{\{ (.*) \}\}$/, "$1")
    .replace(/needs\.([a-z-]+)\./g, 'needs["$1"].');
  const evaluate = new Function("needs", "inputs", "cancelled", "always", `return ${expression};`);
  const names = ["meta", "build-bundle", ...platforms];
  const results = ["success", "skipped", "failure", "cancelled"];
  for (let i = 0; i < 4 ** names.length; i++) {
    const values = names.map((_, index) => results[Math.floor(i / 4 ** index) % 4]);
    const needs = Object.fromEntries(names.map((key, index) => [key, { result: values[index] }]));
    const builds = values.slice(2);
    const valid =
      values[0] === "success" &&
      values[1] === "success" &&
      builds.includes("success") &&
      builds.every((x) => x === "success" || x === "skipped");
    for (const publish of [true, false]) {
      for (const cancelled of [false, true]) {
        needs.meta.outputs = { should_publish: String(publish) };
        const actual = evaluate(
          needs,
          { publish_release: publish },
          () => cancelled,
          () => true,
        );
        expect(actual, `${values} publish=${publish} cancelled=${cancelled}`).toBe(
          valid && publish && !cancelled,
        );
      }
    }
  }
  for (const name of names) expect(/^    needs: (.+)$/m.exec(job)?.[1]).toContain(name);
});

const tag = "v1.2.3";
const sha = "a".repeat(40);
const env = { TAG: tag, GITHUB_SHA: sha, WINDOWS_RESULT: "success" };
const assets = ["SHA256SUMS", "app.zip", "latest.yml"];
const old = ["001_Start.ts", "003_End.ts"];
const migrations = [...old, "002_Start.test.ts", "004_Next.ts"];
const root = "repos/{owner}/{repo}";
const latest = "api graphql";
const contents = `api ${root}/contents/apps/server/src/persistence/Migrations?ref=refs%2Ftags%2Fv1.2.2`;
const view = `release view ${tag} --json isDraft,databaseId`;
const refs = `api ${root}/git/matching-refs/tags/${tag}`;
const remove = `api --method DELETE ${root}/releases/42`;
const create = `release create ${tag} --draft --target ${sha} --generate-notes --title`;
const upload = `release upload ${tag} release-assets/SHA256SUMS release-assets/app.zip release-assets/latest.yml`;
const publish = `release edit ${tag} --draft=false --latest --target ${sha}`;
const check = [latest, contents];
const stage = [view, refs, create, upload];
const finish = [...check, refs, publish, refs];

async function scenario(options = {}) {
  const { run } = await import("./publish-release.mjs");
  const calls = [];
  let published = false;
  function gh(...args) {
    const command =
      args[1] === "graphql"
        ? latest
        : args[1] === "create"
          ? args.slice(0, -1).join(" ")
          : args.join(" ");
    calls.push(command);
    if (calls.length === options.failAt) throw new Error("API failure");
    switch (command) {
      case latest:
        expect(args.join(" ")).toContain("latestRelease");
        return JSON.stringify({
          data: { repository: { latestRelease: options.first ? null : { tagName: "v1.2.2" } } },
        });
      case contents:
        return JSON.stringify(old.map((name) => ({ name })));
      case view:
        if (!options.release) throw Object.assign(new Error(), { stderr: "release not found\n" });
        return JSON.stringify({ isDraft: options.release === "draft", databaseId: 42 });
      case refs: {
        const commit = published ? (options.after ?? sha) : options.before;
        return JSON.stringify(
          commit ? [{ ref: `refs/tags/${tag}`, object: { type: "commit", sha: commit } }] : [],
        );
      }
      case publish:
        published = true;
        break;
      case remove:
      case create:
      case upload:
        break;
      default:
        throw new Error(`Unexpected gh command: ${command}`);
    }
    return "";
  }
  let error;
  try {
    run("check", env, gh, options.files ?? migrations);
    run("stage", env, gh, options.assets ?? assets);
    if (!options.cancel) run("publish", env, gh, options.finalFiles ?? migrations);
  } catch (cause) {
    error = cause.message;
  }
  return { calls, published, error };
}

it("publishes only after all uploads, with or without a matching tag or previous release", async () => {
  for (const options of [{}, { before: sha }, { first: true }, { release: "draft" }]) {
    const reads = options.first ? [latest] : check;
    const writes = options.release ? [view, refs, remove, create, upload] : stage;
    expect(await scenario(options)).toEqual({
      calls: [...reads, ...writes, ...reads, refs, publish, refs],
      published: true,
      error: undefined,
    });
  }
});

it("leaves public files and conflicting tags alone", async () => {
  expect(await scenario({ release: "public" })).toEqual({
    calls: [...check, view],
    published: false,
    error: expect.stringContaining("already public"),
  });
  expect(await scenario({ before: "other", release: "draft" })).toEqual({
    calls: [...check, view, refs],
    published: false,
    error: expect.stringContaining("other"),
  });
  expect(await scenario({ after: "other" })).toEqual({
    calls: [...check, ...stage, ...finish],
    published: true,
    error: expect.stringContaining("other"),
  });
});

it("leaves a draft on cancellation and stops at each failing command", async () => {
  expect(await scenario({ cancel: true })).toEqual({
    calls: [...check, ...stage],
    published: false,
    error: undefined,
  });
  const commands = [...check, view, refs, remove, create, upload, ...finish];
  for (let failAt = 1; failAt <= commands.length; failAt++) {
    expect(await scenario({ release: "draft", failAt })).toEqual({
      calls: commands.slice(0, failAt),
      published: failAt === commands.length,
      error: "API failure",
    });
  }
});

it("requires the Windows feed before it touches a release", async () => {
  expect(await scenario({ assets: ["SHA256SUMS"] })).toEqual({
    calls: check,
    published: false,
    error: expect.stringContaining("latest.yml"),
  });
});

it("rejects missing, reused and late migration ids before the build and again before publish", async () => {
  for (const [files, problem, reads = check] of [
    [[old[0]], /003_End.ts.*[Rr]estore/],
    [[...old, "002_Late.ts"], /002_Late.ts.*above 3/],
    [[...old, "003_Reuse.ts"], /003_Reuse.ts.*repeats 003_End.ts/, [latest]],
    [[...migrations, "004_Duplicate.ts"], /004_Duplicate.ts.*repeats 004_Next.ts/, [latest]],
  ]) {
    expect(await scenario({ files })).toEqual({
      calls: reads,
      published: false,
      error: expect.stringMatching(problem),
    });
    expect(await scenario({ finalFiles: files })).toEqual({
      calls: [...check, ...stage, ...reads],
      published: false,
      error: expect.stringMatching(problem),
    });
  }
});
