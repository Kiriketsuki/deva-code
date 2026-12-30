import "~/index.css";

import {
  WS_METHODS,
  type GovernanceBranchProtectionCheckInput,
  type GovernanceBranchProtectionCheckResult,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { OwnerMainMergePanel } from "./OwnerMainMergePanel";
import {
  createConstitutionHarness,
  ENVIRONMENT_ID,
  THREAD_ID,
} from "./threadConstitution.test-support";

async function renderPanel(options: {
  readonly protection:
    | GovernanceBranchProtectionCheckResult
    | ((input: GovernanceBranchProtectionCheckInput) => GovernanceBranchProtectionCheckResult);
  readonly baseRef?: string | undefined;
}) {
  const checkedInputs: Array<GovernanceBranchProtectionCheckInput> = [];
  const env = await createConstitutionHarness({
    canEdit: true,
    governance: {
      [WS_METHODS.governanceBranchProtectionCheck]: (input: GovernanceBranchProtectionCheckInput) =>
        Effect.sync(() => {
          checkedInputs.push(input);
          return typeof options.protection === "function"
            ? options.protection(input)
            : options.protection;
        }),
    },
  });
  const screen = await render(
    <RegistryContext.Provider value={env.registry}>
      <OwnerMainMergePanel
        environmentId={ENVIRONMENT_ID}
        ownerThreadId={THREAD_ID}
        grant={null}
        canEditGrant
        busy={false}
        onGrantChange={() => {}}
        baseRef={options.baseRef}
        governanceEnvironment={env.governanceEnvironment}
      />
    </RegistryContext.Provider>,
  );
  return {
    env,
    screen,
    checkedInputs,
    async [Symbol.asyncDispose]() {
      try {
        await screen[Symbol.asyncDispose]();
      } finally {
        env[Symbol.dispose]();
      }
    },
  };
}

describe("OwnerMainMergePanel branch protection", () => {
  it("shows unknown protection with the server reason and omits a guessed main badge", async () => {
    const noRepoReason =
      "No linked GitHub pull request names the repository, so the check cannot run.";
    let callCount = 0;
    await using harness = await renderPanel({
      protection: () => {
        callCount += 1;
        return callCount === 1
          ? { status: "unknown", protected: false, issues: [noRepoReason] }
          : {
              status: "unknown",
              protected: false,
              issues: [
                "GitHub gave no clear protection state for main. Merge rules treat it as main. Check the token scope.",
              ],
            };
      },
    });

    const panel = page.getByRole("region", { name: "Main merges" });
    await expect.element(panel.getByText("GitHub branch protection is unknown")).toBeVisible();
    await expect.element(panel.getByText(noRepoReason)).toBeVisible();
    expect(
      harness.screen.container.querySelector("[data-branch-protection-status]"),
    ).toHaveAttribute("data-branch-protection-status", "unknown");
    expect(harness.screen.container.querySelector("[data-branch-protection-warning]")).toBeNull();
    expect(panel.element().textContent).not.toContain("has no GitHub branch protection");
    expect(panel.element().textContent).not.toContain("Turn on branch protection");
    await expect.element(panel.getByText("main", { exact: true })).not.toBeInTheDocument();

    await userEvent.click(panel.getByRole("button", { name: "Check again" }));
    await expect
      .element(
        panel.getByText(
          "GitHub gave no clear protection state for main. Merge rules treat it as main. Check the token scope.",
        ),
      )
      .toBeVisible();
    expect(harness.checkedInputs).toEqual([
      { threadId: THREAD_ID, baseRef: "main" },
      { threadId: THREAD_ID, baseRef: "main" },
    ]);
  });

  it("shows plan-unavailable protection apart from unprotected and renders the server reason", async () => {
    const planReason =
      "The plan of this repository has no branch protection API. GitHub cannot protect main. Merge rules treat the default branch as main and other branches as integration branches.";
    await using harness = await renderPanel({
      protection: {
        status: "unprotected",
        protected: false,
        issues: [planReason],
      },
    });

    const panel = page.getByRole("region", { name: "Main merges" });
    await expect.element(panel.getByText("GitHub branch protection is unavailable")).toBeVisible();
    await expect.element(panel.getByText(planReason)).toBeVisible();
    expect(
      harness.screen.container.querySelector("[data-branch-protection-status]"),
    ).toHaveAttribute("data-branch-protection-status", "plan_unavailable");
    expect(harness.screen.container.querySelector("[data-branch-protection-warning]")).toBeNull();
    expect(panel.element().textContent).not.toContain("Turn on branch protection");
    await expect.element(panel.getByText("main", { exact: true })).not.toBeInTheDocument();
  });

  it("shows unprotected branches with warning advice and server issues", async () => {
    await using harness = await renderPanel({
      baseRef: "release",
      protection: {
        status: "unprotected",
        protected: false,
        issues: [
          "Branch release has no GitHub branch protection.",
          "Branch release allows force pushes.",
        ],
      },
    });

    const panel = page.getByRole("region", { name: "Main merges" });
    await expect.element(panel.getByText("release", { exact: true })).toBeVisible();
    await expect.element(panel.getByText("release has no GitHub branch protection")).toBeVisible();
    await expect
      .element(
        panel.getByText(
          "A shell token can merge around the local gates. Turn on branch protection with required checks on GitHub.",
        ),
      )
      .toBeVisible();
    await expect.element(panel.getByText("Branch release allows force pushes.")).toBeVisible();
    expect(
      harness.screen.container.querySelector("[data-branch-protection-status]"),
    ).toHaveAttribute("data-branch-protection-status", "unprotected");
    expect(harness.checkedInputs).toEqual([{ threadId: THREAD_ID, baseRef: "release" }]);
  });

  it("shows protected branches with optional issues and respects an explicit baseRef", async () => {
    await using harness = await renderPanel({
      protection: {
        status: "protected",
        protected: true,
        issues: ["Branch main requires no status checks."],
      },
    });

    const panel = page.getByRole("region", { name: "Main merges" });
    await expect.element(panel.getByText("GitHub branch protection is on.")).toBeVisible();
    await expect.element(panel.getByText("Branch main requires no status checks.")).toBeVisible();
    expect(
      harness.screen.container.querySelector("[data-branch-protection-status]"),
    ).toHaveAttribute("data-branch-protection-status", "protected");
    await expect.element(panel.getByText("main", { exact: true })).not.toBeInTheDocument();
  });

  it("shows an explicit baseRef for protected and older-server responses", async () => {
    await using harness = await renderPanel({
      baseRef: "release",
      protection: {
        protected: true,
        issues: [],
      },
    });

    const panel = page.getByRole("region", { name: "Main merges" });
    await expect.element(panel.getByText("release", { exact: true })).toBeVisible();
    await expect.element(panel.getByText("release has GitHub branch protection.")).toBeVisible();
    expect(
      harness.screen.container.querySelector("[data-branch-protection-status]"),
    ).toHaveAttribute("data-branch-protection-status", "protected");
  });
});
