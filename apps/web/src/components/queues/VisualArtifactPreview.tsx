import {
  normalizeVisualDiffPatch,
  visualDiffTitle,
  visualImageName,
} from "@deva/client-runtime/state/visual-artifacts";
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
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Skeleton } from "~/components/ui/skeleton";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { buildFileDiffEntries, getRenderablePatch, useDiffThemeName } from "~/lib/diffRendering";

type GalleryImage = { id: string; label: string; image: CoordinatorVisualImageArtifact };

function useImageUrl(
  environmentId: EnvironmentId,
  artifact: CoordinatorVisualImageArtifact,
  name: string,
) {
  return useLongLivedAssetUrl(environmentId, {
    _tag: "attachment",
    attachmentId: artifact.attachmentId,
    fileName: name.slice(0, 255),
    mimeType: artifact.mimeType,
    disposition: "inline",
  });
}

function ExpandedImage({
  environmentId,
  entry,
}: {
  environmentId: EnvironmentId;
  entry: Pick<GalleryImage, "image" | "label">;
}) {
  const [failed, setFailed] = useState(false);
  const url = useImageUrl(environmentId, entry.image, entry.label);
  if (url._tag === "Loading") return <Skeleton className="h-40 w-64" />;
  if (url._tag === "Failure" || failed) {
    return (
      <p className="text-white">
        <T>Unable to load visual artifact image.</T>
      </p>
    );
  }
  return (
    <ZoomableImage
      src={url.url}
      name={entry.image.alt || entry.label}
      mimeType={entry.image.mimeType}
      onError={() => setFailed(true)}
    />
  );
}

export function ImageArtifactPreview({
  environmentId,
  artifact,
  label,
  optionId,
  gallery,
}: {
  readonly environmentId: EnvironmentId;
  readonly artifact: CoordinatorVisualImageArtifact;
  readonly label?: string;
  readonly optionId?: string;
  readonly gallery?: readonly GalleryImage[];
}) {
  const gt = useGT();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const imageName = label ?? visualImageName(artifact) ?? gt`Visual decision artifact`;
  const assetUrl = useImageUrl(environmentId, artifact, imageName);
  const expanded = (expandedId && gallery?.find((item) => item.id === expandedId)) || {
    image: artifact,
    label: imageName,
  };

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
      <div
        className={
          gallery
            ? "relative overflow-hidden border-b bg-background"
            : "group/artifact-image relative overflow-hidden rounded-md border border-border/70 bg-muted/20"
        }
      >
        <button
          type="button"
          className="block w-full cursor-zoom-in text-left focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
          aria-label={gt`Expand ${{ name: imageName }}`}
          onClick={() => setExpandedId(optionId ?? artifact.attachmentId)}
        >
          <AttachmentImage
            name={imageName}
            mimeType={artifact.mimeType}
            src={assetUrl.url}
            alt={artifact.alt || imageName}
            width={artifact.width}
            height={artifact.height}
            className={
              gallery
                ? "aspect-square max-h-52 w-full object-contain"
                : "max-h-72 w-full object-contain"
            }
            loading="lazy"
            onError={() => setImageFailed(true)}
          />
        </button>
        {gallery ? (
          <span className="pointer-events-none absolute bottom-2 end-2 rounded-md bg-black/75 p-1.5 text-white">
            <Maximize2Icon aria-hidden="true" className="size-3.5" />
          </span>
        ) : (
          <div className="pointer-events-none absolute end-2 top-2 opacity-0 transition-opacity duration-150 group-hover/artifact-image:opacity-100">
            <span className="inline-flex items-center gap-1 rounded-md bg-background/85 px-1.5 py-0.5 text-2xs text-foreground shadow-xs ring-1 ring-border/70">
              <Maximize2Icon className="size-3" />
              <T>Expand</T>
            </span>
          </div>
        )}
      </div>
      {artifact.caption ? (
        <p className="wrap-anywhere px-1.5 text-muted-foreground text-xs">{artifact.caption}</p>
      ) : null}
      <Dialog
        open={expandedId !== null}
        onOpenChange={(open) => {
          if (!open) setExpandedId(null);
        }}
      >
        <DialogPopup variant="media" showCloseButton={false}>
          <div className="flex min-w-0 max-w-[92vw] flex-col items-center gap-2 p-2">
            <div className="flex w-full items-center justify-between gap-2 text-white">
              <DialogTitle className="min-w-0">
                <span className="block truncate">{expanded.label}</span>
              </DialogTitle>
              <Button
                size="icon"
                variant="media-close"
                aria-label={gt`Close image preview`}
                onClick={() => setExpandedId(null)}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            <ExpandedImage
              key={expanded.image.attachmentId}
              environmentId={environmentId}
              entry={expanded}
            />
            {gallery && gallery.length > 1 && (
              <div className="flex max-w-full overflow-x-auto">
                {gallery.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="grid size-8 shrink-0 place-items-center rounded-full focus-visible:outline-ring focus-visible:-outline-offset-2"
                    aria-label={gt`Expand ${{ name: item.label }}`}
                    aria-pressed={item.id === expandedId}
                    onClick={() => setExpandedId(item.id)}
                  >
                    <span
                      className={
                        item.id === expandedId
                          ? "size-2 rounded-full bg-white"
                          : "size-2 rounded-full bg-white/35"
                      }
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function DiffArtifactPreview({ artifact }: { readonly artifact: CoordinatorVisualDiffArtifact }) {
  const appearance = useRenderedAppearance();
  const theme = useDiffThemeName(appearance);
  const title = visualDiffTitle(artifact);
  const parsed = getRenderablePatch(normalizeVisualDiffPatch(artifact), "coordinator-queue-diff");

  return (
    <div className="flex flex-col gap-1.5">
      {title ? (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="truncate font-medium text-foreground">{title}</span>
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
            staticPreview
            key={artifact.attachmentId}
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
