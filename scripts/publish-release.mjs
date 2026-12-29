import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

const repo = "repos/{owner}/{repo}";
const directory = "apps/server/src/persistence/Migrations";

function migrationIds(files) {
  const ids = new Map();
  for (const name of files) {
    const match = /^(\d+)_.+\.ts$/.exec(name);
    if (!match || name.endsWith(".test.ts")) continue;
    const id = Number(match[1]);
    if (ids.has(id)) throw new Error(`${name} repeats ${ids.get(id)}. Choose a new migration id.`);
    ids.set(id, name);
  }
  return ids;
}

function checkMigrations(gh, files) {
  const query =
    "query($owner:String!, $name:String!) {repository(owner:$owner,name:$name) {latestRelease {tagName}}}";
  const variables = ["-F", "owner={owner}", "-F", "name={repo}"];
  const result = gh("api", "graphql", ...variables, "-f", `query=${query}`);
  const { latestRelease } = JSON.parse(result).data.repository;
  const current = migrationIds(files);
  if (latestRelease === null) return;

  const ref = encodeURIComponent(`refs/tags/${latestRelease.tagName}`);
  const entries = JSON.parse(gh("api", `${repo}/contents/${directory}?ref=${ref}`));
  if (entries.length >= 1000)
    throw new Error("The migration directory reached the contents API limit.");
  const released = migrationIds(entries.map(({ name }) => name));
  const highest = Math.max(0, ...released.keys());
  for (const [id, name] of released) {
    if (current.get(id) !== name) throw new Error(`${name} is missing. Restore the released file.`);
  }
  for (const [id, name] of current) {
    if (!released.has(id) && id <= highest)
      throw new Error(`${name} needs an id above ${highest}.`);
  }
  console.log(`Migration order matches ${latestRelease.tagName} through id ${highest}.`);
}

function checkTag(gh, tag, sha, required = false) {
  const refs = JSON.parse(gh("api", `${repo}/git/matching-refs/tags/${tag}`));
  const ref = refs.find((item) => item.ref === `refs/tags/${tag}`);
  if (!ref && !required) return;
  const actual =
    ref?.object.type === "tag"
      ? JSON.parse(gh("api", `${repo}/commits/refs/tags/${tag}`)).sha
      : ref?.object.sha;
  if (actual !== sha)
    throw new Error(`Expected ${tag} at ${sha}, found ${actual ?? "no tag"}. Use a new version.`);
}

function existingRelease(gh, tag) {
  try {
    return JSON.parse(gh("release", "view", tag, "--json", "isDraft,databaseId"));
  } catch (error) {
    if (error.stderr?.trim() === "release not found") return undefined;
    throw error;
  }
}

export function run(mode, env, gh, files) {
  const { TAG: tag, GITHUB_SHA: sha } = env;
  if (mode === "check") return checkMigrations(gh, files);
  if (!tag || !sha) throw new Error("Set TAG and GITHUB_SHA.");
  if (mode === "publish") {
    checkMigrations(gh, files);
    checkTag(gh, tag, sha);
    gh("release", "edit", tag, "--draft=false", "--latest", "--target", sha);
    checkTag(gh, tag, sha, true);
    return;
  }
  if (mode !== "stage") throw new Error("Choose check, stage or publish.");
  const required = [];
  if (env.WINDOWS_RESULT === "success") required.push("latest.yml");
  if (env.LINUX_RESULT === "success") required.push("latest-linux.yml");
  if (env.MACOS_RESULT === "success") required.push("latest-mac.yml");
  if (required.length) required.push("SHA256SUMS");
  if (env.ANDROID_RESULT === "success" && !files.some((name) => name.endsWith(".apk"))) {
    throw new Error("Missing Android APK.");
  }
  for (const file of required) {
    if (!files.includes(file)) throw new Error(`Missing ${file}.`);
  }
  if (!files.length) throw new Error("No release assets.");
  const release = existingRelease(gh, tag);
  if (release && !release.isDraft) throw new Error(`${tag} is already public. Use a new version.`);
  checkTag(gh, tag, sha);
  if (release) gh("api", "--method", "DELETE", `${repo}/releases/${release.databaseId}`);
  const title = `Deva Code ${tag}`;
  gh("release", "create", tag, "--draft", "--target", sha, "--generate-notes", "--title", title);
  gh("release", "upload", tag, ...files.map((name) => `release-assets/${name}`));
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  const files = NodeFS.readdirSync(mode === "stage" ? "release-assets" : directory, {
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  const gh = (...args) =>
    NodeChildProcess.execFileSync("gh", args, { encoding: "utf8", stdio: "pipe" });
  run(mode, process.env, gh, files);
}
