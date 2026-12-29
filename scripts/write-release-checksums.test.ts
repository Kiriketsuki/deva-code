// oxlint-disable effecttsgo/node-builtin-import -- runs the release script on real files.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  parseChecksums,
} from "@deva/shared/cliRelease";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { CHECKSUMS_FILE, writeReleaseChecksums } from "./write-release-checksums.mjs";

const version = "1.2.3";
const linux = cliArchiveFileName(version, "linux-x64");
const windows = cliArchiveFileName(version, "win32-x64");
const requiredPlatforms = ["linux-x64", "win32-x64"];
const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

let directory = "";
const write = (name: string, text: string) =>
  NodeFSP.writeFile(NodePath.join(directory, name), text);

beforeEach(async () => {
  directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "deva-checksums-"));
});
afterEach(() => NodeFSP.rm(directory, { recursive: true, force: true }));

describe("writeReleaseChecksums", () => {
  it("gives the updater the hash of each CLI archive, and of no other file", async () => {
    await write(linux, "linux archive");
    await write(windows, "windows archive");
    await write("Deva-Code-x86_64.AppImage", "desktop app");
    await write("latest.yml", "feed");
    await writeReleaseChecksums({ directory, version, requiredPlatforms });

    expect(CHECKSUMS_FILE).toBe(CLI_RELEASE_CHECKSUMS_FILE);
    const text = await NodeFSP.readFile(
      NodePath.join(directory, CLI_RELEASE_CHECKSUMS_FILE),
      "utf8",
    );
    expect(parseChecksums(text)).toEqual(
      new Map([
        [linux, sha256("linux archive")],
        [windows, sha256("windows archive")],
      ]),
    );
    // install.sh and the SSH start find the line with this pattern.
    for (const name of [linux, windows]) expect(text).toMatch(new RegExp(` \\*?${name}$`, "m"));
  });

  it.each([
    { reason: "a required archive is missing", files: [linux], message: `missing: ${windows}` },
    {
      reason: "an archive is of another version",
      files: [linux, windows, "deva-1.2.2-linux-x64.tar.gz"],
      message: "not of version 1.2.3: deva-1.2.2-linux-x64.tar.gz",
    },
  ])("fails and writes no file when $reason", async ({ files, message }) => {
    for (const name of files) await write(name, name);
    await expect(writeReleaseChecksums({ directory, version, requiredPlatforms })).rejects.toThrow(
      message,
    );
    expect(await NodeFSP.readdir(directory)).toEqual([...files].sort());
  });

  it("writes no file for a release without a CLI archive", async () => {
    await write("Deva-Code-1.2.3-android-arm64.apk", "app");
    expect(await writeReleaseChecksums({ directory, version, requiredPlatforms: [] })).toBeNull();
    expect(await NodeFSP.readdir(directory)).toEqual(["Deva-Code-1.2.3-android-arm64.apk"]);
  });

  it("ends with an error code on the command line, so the publish job stops", async () => {
    const script = NodePath.join(import.meta.dirname, "write-release-checksums.mjs");
    const run = (...platforms: ReadonlyArray<string>) =>
      NodeChildProcess.spawnSync(process.execPath, [script, directory, version, ...platforms], {
        encoding: "utf8",
      });
    await write(linux, "linux archive");
    expect(run("linux-x64")).toMatchObject({
      status: 0,
      stdout: `${sha256("linux archive")}  ${linux}\n`,
    });
    expect(run("linux-x64", "win32-x64").status).not.toBe(0);
  });
});

it("runs in the publish job before the release exists", async () => {
  const workflow = await NodeFSP.readFile(
    NodePath.join(import.meta.dirname, "../.github/workflows/build-platforms.yml"),
    "utf8",
  );
  const job = workflow.slice(workflow.indexOf("\n  publish-release:\n"));
  const checkout = job.indexOf("scripts/write-release-checksums.mjs\n");
  const run = job.indexOf("node scripts/write-release-checksums.mjs release-assets");
  expect(checkout).toBeGreaterThan(0);
  expect(run).toBeGreaterThan(checkout);
  expect(job.indexOf("node scripts/publish-release.mjs stage")).toBeGreaterThan(run);
});
