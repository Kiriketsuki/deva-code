import type { AssetResource, CoordinatorVisualImageArtifact, EnvironmentId } from "@deva/contracts";
import { useState } from "react";

import { useImageAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { useLastVisible, useVisualVisible } from "./visualLoading";

export function useCardImage(
  environmentId: EnvironmentId,
  artifact: CoordinatorVisualImageArtifact,
) {
  const visible = useVisualVisible();
  const resource: AssetResource = {
    _tag: "attachment",
    attachmentId: artifact.attachmentId,
    mimeType: artifact.mimeType,
  };
  const asset = useImageAssetUrlState(environmentId, visible ? resource : null);
  const refresh = useRefreshAssetUrl(environmentId, resource);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const url = visible && !retrying && asset._tag === "Success" ? asset.url : null;
  const failed = useLastVisible(
    visible,
    !retrying && (asset._tag === "Failure" || (url !== null && url === failedUrl)),
  );
  const retry = () => {
    setRetrying(true);
    void refresh().finally(() => {
      setFailedUrl(null);
      setRetrying(false);
    });
  };

  return { visible, resource, url, failed, setFailedUrl, retry };
}
