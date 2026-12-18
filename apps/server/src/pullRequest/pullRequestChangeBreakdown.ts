import type { PullRequestChangeBreakdown } from "@deva/contracts";
import { summarizeChangedFiles } from "@deva/shared/changedFileKind";
import type { ProviderFileStats } from "@deva/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
