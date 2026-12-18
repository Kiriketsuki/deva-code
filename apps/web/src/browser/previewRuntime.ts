import type { EnvironmentId } from "@deva/contracts";

import { isPreviewSupportedInRuntime } from "~/previewStateStore";

export function isPreviewAvailableFor(environmentId: EnvironmentId | null): boolean {
  return environmentId !== null && isPreviewSupportedInRuntime();
}
