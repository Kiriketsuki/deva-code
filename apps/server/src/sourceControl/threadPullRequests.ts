import type { OrchestrationV2AppThread, ThreadPullRequestLink } from "@deva/contracts";
import { visibleThreadPullRequests } from "@deva/shared/threadPullRequests";
import { makeThreadPullRequests } from "@deva/source-control-core/shared/threadPullRequests";

import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";

export { visibleThreadPullRequests } from "@deva/shared/threadPullRequests";

export const {
  normalizeThreadPullRequestKey,
  legacyThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestKeyOf,
  resolveThreadPullRequestChains,
  threadPullRequestsOf,
  applyThreadPullRequestLinkUpdate,
} = makeThreadPullRequests(sourceControlDefinitions);

type PullRequestThread = Pick<OrchestrationV2AppThread, "branchPullRequest" | "pullRequests">;

// Agents also link PRs they handle from another checkout. A branch name alone
// can match a different repository or a fork.
export function threadOwnsPullRequest(thread: PullRequestThread) {
  const branch = thread.branchPullRequest && legacyThreadPullRequestKey(thread.branchPullRequest);
  return (link: ThreadPullRequestLink) =>
    link.source === "created" ||
    link.source === "manual" ||
    link.reviewTarget === true ||
    (branch != null && threadPullRequestKeysEqual(link, branch));
}

/** A reviewer does not own its review target, so that link does not hold a finished review. */
export function ownsOpenPullRequest(thread: PullRequestThread): boolean {
  const owns = threadOwnsPullRequest(thread);
  return visibleThreadPullRequests(thread.pullRequests ?? []).some(
    (link) =>
      (link.snapshot === null || link.snapshot.state === "open") &&
      link.reviewTarget !== true &&
      owns(link),
  );
}
