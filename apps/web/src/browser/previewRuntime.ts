import type { EnvironmentId } from "@t3tools/contracts";

import { isPreviewSupportedInRuntime } from "~/previewStateStore";

export function isPreviewAvailableFor(environmentId: EnvironmentId | null): boolean {
  return environmentId !== null && isPreviewSupportedInRuntime();
}
