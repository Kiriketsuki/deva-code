import { describe, expect, it } from "vite-plus/test";

import {
  NO_GOVERNANCE_AUTHORITY,
  detectRawGitHubMerge,
  evaluateLocalShellMergeGuard,
  renderEffectiveAuthorityHeader,
  resolveConstitutionAuthority,
  type ThreadConstitutionContent,
} from "./index.ts";

// A merge counts when `gh` runs in command position: at the start of a command, after a
// wrapper such as `sudo`, `env`, or `xargs`, or inside a nested shell script or substitution.
const MERGES = [
  'bash -c "gh pr merge 7"',
  "sh -c 'gh pr merge 7'",
  'bash -lc "cd repo && gh pr merge 7"',
  `bash -c "bash -c 'gh pr merge 7'"`,
  'pwsh -c "gh pr merge 7"',
  'powershell -Command "gh pr merge 7"',
  "pwsh -Command gh pr merge 7",
  "cmd /c gh pr merge 7",
  "xargs gh pr merge",
  "sudo gh pr merge 7",
  "sudo -u bot gh pr merge 7",
  "timeout 30 gh pr merge 7",
  "env GH_TOKEN=x gh pr merge 7",
  "GH_TOKEN=x gh pr merge 7",
  "gh pr merge",
  "gh pr merge 7 --squash",
  "gh pr merge 7 2>&1",
  "gh --repo acme/app pr merge 7",
  "gh -R o/r pr merge",
  "gh -R acme/app pr merge 7 --admin",
  "gh --hostname github.com pr merge 7",
  "gh.exe pr merge 7",
  "/usr/bin/gh pr merge 7",
  "C:\\tools\\gh.exe pr merge 7",
  '"C:/Program Files/GitHub CLI/gh.exe" pr merge 7',
  "& gh pr merge 7",
  "gh api -X PUT repos/acme/app/pulls/7/merge",
  "gh api --method PUT /repos/acme/app/pulls/{number}/merge",
  "git push && gh pr merge 7",
  "foo && gh pr merge 7",
  "true || gh pr merge 7",
  "echo ok; gh pr merge 7",
  "echo ok | gh pr merge 7",
  "(gh pr merge 7)",
  "if true; then gh pr merge 7; fi",
  "$(gh pr merge 7)",
  "echo $(gh pr merge 7)",
  'echo "$(gh pr merge 7)"',
  "echo `gh pr merge 7`",
  "cd repo\ngh pr merge 7",
  "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
  "gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'",
  // An unterminated quote falls back to the loose scan, so it still blocks.
  'echo "oops && gh pr merge 7',
  // A shell that reads a pipe or a substitution runs text the parser cannot see.
  'echo "gh pr merge 7" | bash',
  "echo gh pr merge 7 | sh",
  'eval "$(echo gh pr merge 7)"',
  // Programs outside the inert set may run a later unquoted `gh` word.
  "find . -exec gh pr merge 7 \\;",
  "wsl gh pr merge 7",
  'env -S "gh pr merge 7"',
  'ssh host "gh pr merge 7"',
];

const SAFE = [
  "gh pr view 7",
  "gh pr list",
  "gh api repos/acme/app/pulls/7",
  "git merge main",
  "gh pr create --title merge",
  'git commit -m "close gh pr merge"',
  'git commit -m "fix: gh pr merge 7 && done"',
  'grep -rn "gh pr merge" .',
  'echo "gh pr merge"',
  "echo gh pr merge",
  "echo 'gh pr merge 7'",
  "echo '$(gh pr merge 7)'",
  'rg "gh api repos/a/b/pulls/7/merge"',
  'git log --grep="gh pr merge"',
  "bash scripts/check.sh",
];

describe("F1 raw GitHub merge detection", () => {
  it.each(MERGES)("detects %s", (command) => {
    expect(detectRawGitHubMerge(command)).toBe(true);
  });

  it.each(SAFE)("ignores %s", (command) => {
    expect(detectRawGitHubMerge(command)).toBe(false);
  });

  it("blocks a raw merge with an unknown base, whatever the grant", () => {
    for (const command of MERGES) {
      expect(evaluateLocalShellMergeGuard({ command, enabled: true }).blocked).toBe(true);
    }
  });

  it("blocks the default and protected bases and allows an integration base", () => {
    const base = { command: "gh pr merge 7", enabled: true, defaultBranch: "main" };
    expect(evaluateLocalShellMergeGuard({ ...base, baseRef: "main" }).blocked).toBe(true);
    expect(
      evaluateLocalShellMergeGuard({
        ...base,
        baseRef: "release",
        protectedBranches: ["release"],
      }).blocked,
    ).toBe(true);
    expect(evaluateLocalShellMergeGuard({ ...base, baseRef: "feature/x" }).blocked).toBe(false);
    expect(evaluateLocalShellMergeGuard({ ...base, enabled: false }).blocked).toBe(false);
  });
});

const content = (
  overrides: Partial<ThreadConstitutionContent> = {},
): ThreadConstitutionContent => ({
  threadRole: "none",
  stakeholders: [],
  mainMergeGrant: null,
  promptSnapshot: "",
  threadDoc: "",
  ...overrides,
});

describe("F5 dangling custom role", () => {
  it("resolves a missing custom role to no authority", () => {
    expect(resolveConstitutionAuthority("owner", "deleted-role", null)).toEqual(
      NO_GOVERNANCE_AUTHORITY,
    );
    expect(resolveConstitutionAuthority("owner", undefined, null).canMerge).toBe(true);
  });

  it("says so in the authority header", () => {
    const header = renderEffectiveAuthorityHeader(
      content({ threadRole: "owner", customRoleId: "deleted-role" }),
      null,
    );
    expect(header).toContain("missing from settings");
    expect(header).toContain("Write: denied [server-enforced]");
    expect(header).toContain("Spawn threads: denied [server-enforced]");
  });
});

describe("F4 honest authority header", () => {
  it("labels the limits the server enforces", () => {
    const reviewer = renderEffectiveAuthorityHeader(content({ threadRole: "reviewer" }));
    expect(reviewer).toContain("Write: denied [server-enforced]");
    expect(reviewer).toContain("read-only plan mode");
    expect(reviewer).toContain("Reporting, review, and settling this thread stay allowed.");
    expect(reviewer).toContain("Native provider subagents are advisory.");
    const owner = renderEffectiveAuthorityHeader(
      content({ threadRole: "owner", ownerScope: { kind: "repo", target: "acme/app", paths: [] } }),
    );
    expect(owner).toContain("gh pr merge");
    expect(owner).toContain("Owner scope (advisory)");
  });
});
