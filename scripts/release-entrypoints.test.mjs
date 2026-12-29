import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

const read = (path) => NodeFS.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const workflow = read(".github/workflows/build-platforms.yml");
const workflows = new URL("../.github/workflows/", import.meta.url);

it("keeps dispatch as the only release trigger across template syncs", () => {
  const callers = NodeFS.readdirSync(workflows).filter((file) => /\.ya?ml$/.test(file));
  expect(callers).not.toContain("release.yml");
  for (const file of callers) {
    expect(read(`.github/workflows/${file}`)).not.toContain("reusable-release.yml");
  }
  expect(JSON.parse(read("ktemplate.json")).modules.release.enabled).toBe(false);
  const lock = JSON.parse(read(".ktemplate/lock.json"));
  expect(lock.modules).not.toContain("release");
  expect(lock.files[".github/workflows/release.yml"]).toBeUndefined();
  expect(workflow).toMatch(/^on:\n  workflow_dispatch:/m);
  expect(workflow).not.toMatch(/^  (release|push):/m);
});

it("checks the exact main branch before the first publish step, after platform builds", () => {
  const publish = workflow.slice(workflow.indexOf("\n  publish-release:"));
  const guard =
    /^    steps:\n      - name: [^\n]+\n        shell: bash\n        run: \|\n((?:          [^\n]*\n)+)/m.exec(
      publish,
    );
  expect(guard).toBeTruthy();
  // Windows may resolve "bash" to the subsystem launcher instead of Git Bash.
  const gitExecPath = NodeChildProcess.execFileSync("git", ["--exec-path"], { encoding: "utf8" });
  const gitBash = NodePath.resolve(gitExecPath.trim(), "../../../bin/bash.exe");
  const bash = NodeFS.existsSync(gitBash) ? gitBash : "bash";
  for (const ref of [
    "refs/heads/main",
    "refs/heads/Main",
    "refs/heads/feature",
    "refs/tags/main",
  ]) {
    const result = NodeChildProcess.spawnSync(bash, ["--noprofile", "--norc", "-ec", guard[1]], {
      env: { GITHUB_REF: ref },
      encoding: "utf8",
    });
    expect(result.status, ref).toBe(ref === "refs/heads/main" ? 0 : 1);
    if (result.status === 1) expect(result.stderr).toContain("publish_release=false");
  }
});

it("gives the same dispatch command in the bump summary and release guide", () => {
  for (const path of [".github/workflows/version-bump.yml", ".github/CI-CD-Guide.md"]) {
    const text = read(path);
    expect(text).toContain(
      "gh workflow run build-platforms.yml --ref main -f publish_release=true -f build_android=true",
    );
    expect(text).not.toMatch(
      /release-tag\.sh|release --dry-run|git tag v|tag manually|push(?:es)? the tag\b/i,
    );
  }
});
