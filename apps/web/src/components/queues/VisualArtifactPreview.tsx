import type {
  CoordinatorVisualArtifact,
  CoordinatorVisualDiffArtifact,
  CoordinatorVisualImageArtifact,
  EnvironmentId,
  ScopedThreadRef,
} from "@deva/contracts";
import { T, useGT, Var } from "gt-react";
import { Maximize2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { HtmlRenderFrame } from "~/components/chat/HtmlRenderFrame";
import { ZoomableImage } from "~/components/chat/ZoomableImage";
import { StyledDiffCodeView } from "~/components/diffs/StyledDiffCodeView";
import { AttachmentImage } from "~/components/media/AttachmentImage";
import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { Skeleton } from "~/components/ui/skeleton";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { buildFileDiffEntries, getRenderablePatch, useDiffThemeName } from "~/lib/diffRendering";

function normalizeDiffPatch(artifact: CoordinatorVisualDiffArtifact): string {
  const trimmed = artifact.diff.trim();
  if (
    trimmed.startsWith("diff --git ") ||
    (trimmed.includes("\n--- ") && trimmed.includes("\n+++ ")) ||
    (trimmed.startsWith("--- ") && trimmed.includes("\n+++ "))
  ) {
    return artifact.diff;
  }
  const path = artifact.filePath ?? artifact.title ?? "changes.diff";
  const before = artifact.beforeLabel ?? `a/${path}`;
  const after = artifact.afterLabel ?? `b/${path}`;
  return `diff --git a/${path} b/${path}\n--- ${before}\n+++ ${after}\n${artifact.diff}`;
}

function ImageArtifactPreview({
  environmentId,
  artifact,
}: {
  readonly environmentId: EnvironmentId;
  readonly artifact: CoordinatorVisualImageArtifact;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const imageName = artifact.alt ?? artifact.caption ?? gt`Visual decision artifact`;
  const assetUrl = useLongLivedAssetUrl(environmentId, {
    _tag: "attachment",
    attachmentId: artifact.attachmentId,
    fileName: imageName,
    mimeType: artifact.mimeType,
    disposition: "inline",
  });

  if (assetUrl._tag === "Loading") {
    return <Skeleton className="h-40 w-full" />;
  }

  if (assetUrl._tag === "Failure" || imageFailed) {
    return (
      <div className="rounded-md border border-border/70 bg-muted/30 px-3 py-4 text-center text-muted-foreground text-xs">
        <T>Unable to load visual artifact image.</T>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="group/artifact-image relative overflow-hidden rounded-md border border-border/70 bg-muted/20">
        <button
          type="button"
          className="block w-full cursor-zoom-in text-left focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
          aria-label={gt`Expand ${{ name: imageName }}`}
          onClick={() => setExpanded(true)}
        >
          <AttachmentImage
            name={imageName}
            mimeType={artifact.mimeType}
            src={assetUrl.url}
            alt={imageName}
            width={artifact.width}
            height={artifact.height}
            className="max-h-72 w-full object-contain"
            onError={() => setImageFailed(true)}
          />
        </button>
        <div className="pointer-events-none absolute end-2 top-2 opacity-0 transition-opacity duration-150 group-hover/artifact-image:opacity-100">
          <span className="inline-flex items-center gap-1 rounded-md bg-background/85 px-1.5 py-0.5 text-2xs text-foreground shadow-xs ring-1 ring-border/70">
            <Maximize2Icon className="size-3" />
            <T>Expand</T>
          </span>
        </div>
      </div>
      {artifact.caption ? (
        <p className="text-muted-foreground text-xs">{artifact.caption}</p>
      ) : null}
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogPopup variant="media" showCloseButton={false}>
          <div className="flex flex-col items-center gap-2 p-4">
            <div className="flex w-full items-center justify-between gap-2 text-white">
              <span className="truncate text-sm font-medium">{imageName}</span>
              <Button
                size="icon"
                variant="media-close"
                aria-label={gt`Close image preview`}
                onClick={() => setExpanded(false)}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            <ZoomableImage
              src={assetUrl.url}
              name={imageName}
              mimeType={artifact.mimeType}
              onError={() => {
                setImageFailed(true);
                setExpanded(false);
              }}
            />
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function DiffArtifactPreview({ artifact }: { readonly artifact: CoordinatorVisualDiffArtifact }) {
  const appearance = useRenderedAppearance();
  const theme = useDiffThemeName(appearance);
  const parsed = getRenderablePatch(normalizeDiffPatch(artifact), "coordinator-queue-diff");

  return (
    <div className="flex flex-col gap-1.5">
      {artifact.title || artifact.filePath ? (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="truncate font-medium text-foreground">
            {artifact.title ?? artifact.filePath}
          </span>
          {artifact.beforeLabel || artifact.afterLabel ? (
            <span className="shrink-0 text-muted-foreground">
              {artifact.beforeLabel && artifact.afterLabel ? (
                <T>
                  <Var>{artifact.beforeLabel}</Var> → <Var>{artifact.afterLabel}</Var>
                </T>
              ) : (
                (artifact.afterLabel ?? artifact.beforeLabel)
              )}
            </span>
          ) : null}
        </div>
      ) : null}
      {parsed?.kind === "files" ? (
        <div className="max-h-80 overflow-auto rounded-md border border-border/70">
          <StyledDiffCodeView
            className="min-h-24 w-full"
            items={buildFileDiffEntries(parsed.files).map(({ fileDiff, fileKey, fileVersion }) => ({
              type: "diff",
              id: fileKey,
              fileDiff,
              version: fileVersion,
            }))}
            options={{ theme, diffStyle: "unified" }}
          />
        </div>
      ) : (
        <pre className="max-h-72 overflow-auto rounded-md border border-border/70 bg-muted/30 p-3 font-mono text-xs text-foreground">
          <code>{artifact.diff}</code>
        </pre>
      )}
    </div>
  );
}

export function VisualArtifactPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly artifact: CoordinatorVisualArtifact;
  readonly threadRef?: ScopedThreadRef | undefined;
}) {
  const { artifact, environmentId, threadRef } = props;
  switch (artifact.kind) {
    case "html":
      return (
        <div className="overflow-hidden rounded-md border border-border/70 bg-background">
          <HtmlRenderFrame
            environmentId={environmentId}
            htmlRender={{
              attachmentId: artifact.attachmentId,
              title: artifact.title,
              height: artifact.height,
              ...(artifact.heights === undefined ? {} : { heights: artifact.heights }),
            }}
            threadRef={threadRef}
          />
        </div>
      );
    case "image":
      return <ImageArtifactPreview environmentId={environmentId} artifact={artifact} />;
    case "diff":
      return <DiffArtifactPreview artifact={artifact} />;
  }
}
