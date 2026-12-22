import type { AssetResource, EnvironmentId } from "@deva/contracts";
import { useGT } from "gt-react-native";
import { use, useEffect, useEffectEvent, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { FilePreviewModal } from "../../components/ui/FilePreviewModal";
import { downloadAttachmentForPreview } from "../../lib/attachmentDownload";
import { refreshAssetUrl } from "../../state/assets";
import { VisualLoadingContext } from "./visualLoading";

/**
 * Opens the picture of a card large from a local file. The Android viewer remembers each URI it
 * measured after it closes, so it must not get the signed URL.
 */
export function CardImageViewer(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: AssetResource;
  readonly name: string;
  readonly mimeType: string;
  readonly sourceIdentifier: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const loading = use(VisualLoadingContext);
  const sheet = typeof loading === "string" ? null : loading;
  const close = useEffectEvent(() => props.onClose());
  const [uri, setUri] = useState<string | null>(null);
  const load = useEffectEvent(async (signal: AbortSignal) => {
    const url = await refreshAssetUrl(props.environmentId, props.resource, signal);
    if (url === null) throw new Error("No connection.");
    const attachment = { name: props.name, mimeType: props.mimeType };
    return downloadAttachmentForPreview({ url, attachment, signal });
  });
  const fail = useEffectEvent(() => {
    Dialog.alert(gt`Could not open preview`, gt`The file could not be loaded. Please try again.`);
    props.onClose();
  });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- owns the downloaded file and deletes it when the viewer closes
  useEffect(() => {
    const controller = new AbortController();
    sheet?.setPending(() => {
      controller.abort();
      close();
    });
    let dispose = () => {};
    // The error can hold the signed URL, so nothing logs it.
    void load(controller.signal).then(
      (file) => {
        if (file === null) return;
        if (controller.signal.aborted) {
          file.dispose();
          return;
        }
        sheet?.setPending(null);
        dispose = file.dispose;
        setUri(file.uri);
      },
      () => {
        if (!controller.signal.aborted) fail();
      },
    );
    return () => {
      sheet?.setPending(null);
      controller.abort();
      dispose();
    };
  }, [sheet]);
  if (uri === null) return null;
  const { environmentId, resource, name, mimeType, sourceIdentifier } = props;
  return (
    <FilePreviewModal
      source={{
        kind: "image",
        uri,
        name,
        mimeType,
        sourceIdentifier,
        actionsSource: { name, mimeType, environmentId, resource },
      }}
      onRequestClose={props.onClose}
    />
  );
}
