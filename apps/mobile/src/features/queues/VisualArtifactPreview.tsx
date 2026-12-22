import {
  trimVisualDiff,
  VISUAL_DIFF_START,
  visualDiffPage,
  visualDiffTitle,
  visualImageName,
  type VisualDiffCursor,
} from "@deva/client-runtime/state/visual-artifacts";
import type {
  AssetResource,
  CoordinatorVisualArtifact,
  CoordinatorVisualDiffArtifact,
  CoordinatorVisualImageArtifact,
  EnvironmentId,
  ThreadId,
} from "@deva/contracts";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useId, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { PresentationSource } from "../../components/ui/NativePresentation";
import { PillAction } from "../../components/ui/PillAction";
import { assetImageSource } from "../../lib/assetImageSource";
import { cn } from "../../lib/cn";
import { useImageAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { changeTone } from "../review/reviewDiffRendering";
import { CardImageViewer } from "./CardImageViewer";
import { HtmlArtifact } from "./HtmlArtifact";
import { useLastVisible, useVisualFold, useVisualVisible } from "./visualLoading";
import { VisualUnavailable } from "./VisualUnavailable";

const IMAGE_MAX_HEIGHT = 240;
/** Fixed for an image of unknown size, so the card keeps its height when the image arrives. */
const UNKNOWN_IMAGE_HEIGHT = 200;
/** Past this ratio one side of the box would shrink to almost nothing on a phone. */
const IMAGE_MAX_RATIO = 16;
const NAME_MAX_CHARS = 80;
const DIFF_FOLDED = { rows: 12, chars: 600 };
/** Bounds the mounted text. A diff can hold tens of thousands of short lines, or one long line. */
const DIFF_PAGE = { rows: 150, chars: 6_000 };

const shortName = (name: string) => Array.from(name).slice(0, NAME_MAX_CHARS).join("");

/** One box for the loading and the loaded image. It is never larger than the image itself. */
function imageBox({ width, height }: CoordinatorVisualImageArtifact) {
  if (width === undefined || height === undefined) return null;
  const aspectRatio = width / height;
  if (aspectRatio > IMAGE_MAX_RATIO || aspectRatio < 1 / IMAGE_MAX_RATIO) return null;
  return {
    width: Math.min(height, IMAGE_MAX_HEIGHT) * aspectRatio,
    aspectRatio,
    maxWidth: "100%",
  } as const;
}

function ImageArtifact(props: {
  readonly environmentId: EnvironmentId;
  readonly artifact: CoordinatorVisualImageArtifact;
}) {
  const { artifact, environmentId } = props;
  const gt = useGT();
  const sourceIdentifier = useId();
  const visible = useVisualVisible();
  const label = visualImageName(artifact) ?? gt`Visual decision artifact`;
  const resource: AssetResource = {
    _tag: "attachment",
    attachmentId: artifact.attachmentId,
    mimeType: artifact.mimeType,
  };
  const asset = useImageAssetUrlState(environmentId, visible ? resource : null);
  const refresh = useRefreshAssetUrl(environmentId, resource);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Also cancels a large picture that still loads, so it cannot open over something else.
  if (viewerOpen && !visible) setViewerOpen(false);
  const url = visible && !retrying && asset._tag === "Success" ? asset.url : null;
  const failed = useLastVisible(
    visible,
    !retrying && (asset._tag === "Failure" || (url !== null && url === failedUrl)),
  );
  const knownBox = imageBox(artifact);
  const box = knownBox ?? { height: UNKNOWN_IMAGE_HEIGHT };
  const retry = () => {
    setRetrying(true);
    void refresh().finally(() => {
      setFailedUrl(null);
      setRetrying(false);
    });
  };

  return (
    <View className="gap-1.5">
      {failed ? (
        <View className="overflow-hidden rounded-xl bg-subtle">
          <VisualUnavailable message={gt`Could not load the picture.`} onRetry={retry} />
        </View>
      ) : url === null ? (
        <View className="min-h-[44px] justify-center">
          <View
            className="items-center justify-center overflow-hidden rounded-xl bg-subtle"
            style={box}
          >
            {visible ? <AppActivityIndicator /> : null}
          </View>
        </View>
      ) : (
        <PresentationSource identifier={sourceIdentifier}>
          <Pressable
            accessibilityRole="imagebutton"
            accessibilityLabel={gt`Open ${{ name: label }}`}
            className="min-h-[44px] justify-center active:opacity-70"
            onPress={() => setViewerOpen(true)}
          >
            <View className="overflow-hidden rounded-xl" style={box}>
              <Image
                source={assetImageSource(environmentId, resource, url)}
                cachePolicy="memory-disk"
                accessible={false}
                // "contain" would enlarge a small image whose size the card does not know.
                contentFit={knownBox ? "contain" : "scale-down"}
                contentPosition="left"
                style={{ width: "100%", height: "100%" }}
                onLoad={() => setLoaded(true)}
                onError={() => setFailedUrl(url)}
              />
              {!loaded || viewerOpen ? (
                <View
                  pointerEvents="none"
                  className={cn(
                    "absolute inset-0 items-center justify-center",
                    !loaded && "bg-subtle",
                  )}
                >
                  <AppActivityIndicator />
                </View>
              ) : null}
            </View>
          </Pressable>
        </PresentationSource>
      )}
      {artifact.caption?.trim() ? (
        <Text textRole="footnote" className="text-foreground-secondary">
          {artifact.caption}
        </Text>
      ) : null}
      {viewerOpen && visible ? (
        <CardImageViewer
          environmentId={environmentId}
          resource={resource}
          name={shortName(label)}
          mimeType={artifact.mimeType}
          sourceIdentifier={sourceIdentifier}
          onClose={() => setViewerOpen(false)}
        />
      ) : null}
    </View>
  );
}

function DiffArtifact({ artifact }: { readonly artifact: CoordinatorVisualDiffArtifact }) {
  const gt = useGT();
  /** The start of each page up to the shown one. Empty while the diff is folded. */
  const [starts, setStarts] = useState<ReadonlyArray<VisualDiffCursor>>([]);
  const { beforeLabel: before, afterLabel: after } = artifact;
  const title = visualDiffTitle(artifact);
  const { text, lines: total } = trimVisualDiff(artifact.diff);
  const start = starts.at(-1) ?? null;
  const folded = start === null;
  const { rows, next } = visualDiffPage(
    text,
    start ?? VISUAL_DIFF_START,
    folded ? DIFF_FOLDED : DIFF_PAGE,
  );

  return (
    <View className="gap-1.5">
      {title ? (
        <Text textRole="footnote" className="font-t3-medium">
          {title}
        </Text>
      ) : null}
      {before || after ? (
        <Text textRole="footnote" className="text-foreground-secondary">
          {before && after ? gt`${{ before }} → ${{ after }}` : (after ?? before)}
        </Text>
      ) : null}
      <View className="overflow-hidden rounded-xl border border-border py-1">
        {rows.map((row) => (
          <Text
            key={row.offset}
            className={cn(
              "px-2 font-mono text-xs",
              row.tone === "meta" ? "text-foreground-muted" : changeTone(row.tone),
            )}
          >
            {row.text || " "}
          </Text>
        ))}
      </View>
      {folded && next === null ? null : (
        <View className="flex-row flex-wrap items-center gap-2">
          <PillAction
            label={folded ? gt`Show full diff` : gt`Show less`}
            onPress={() => setStarts(folded ? [VISUAL_DIFF_START] : [])}
          />
          {!folded && (starts.length > 1 || next !== null) ? (
            <>
              <PillAction
                label={gt`Earlier lines`}
                disabled={starts.length === 1}
                onPress={() => setStarts(starts.slice(0, -1))}
              />
              <PillAction
                label={gt`Later lines`}
                disabled={next === null}
                onPress={() => {
                  if (next) setStarts([...starts, next]);
                }}
              />
              <Text
                accessibilityLiveRegion="polite"
                textRole="footnote"
                className="text-foreground-secondary"
              >
                {gt`Lines ${{ first: rows[0]?.line ?? 1 }} to ${{ last: rows.at(-1)?.line ?? 1 }} of ${{ total }}`}
              </Text>
            </>
          ) : null}
        </View>
      )}
    </View>
  );
}

interface VisualProps {
  readonly closed?: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly artifact: CoordinatorVisualArtifact;
}

function OpenVisual({ artifact, environmentId, threadId, closed = false }: VisualProps) {
  if (artifact.kind === "diff") return <DiffArtifact artifact={artifact} />;
  return artifact.kind === "image" ? (
    <ImageArtifact environmentId={environmentId} artifact={artifact} />
  ) : (
    <HtmlArtifact
      closed={closed}
      environmentId={environmentId}
      threadId={threadId}
      artifact={artifact}
    />
  );
}

/** In a sheet the visual starts folded, so the question and its options show first. */
function FoldableVisual(props: VisualProps) {
  const { artifact } = props;
  const gt = useGT();
  const fold = useVisualFold();
  if (fold === null) return <OpenVisual {...props} />;
  const name = shortName(
    artifact.kind === "image"
      ? (visualImageName(artifact) ?? gt`picture`)
      : artifact.kind === "html"
        ? artifact.title
        : (visualDiffTitle(artifact) ?? gt`changes`),
  );
  return (
    <View className="gap-1.5">
      <View className="flex-row">
        <PillAction
          label={fold.open ? gt`Hide ${{ name }}` : gt`Show ${{ name }}`}
          expanded={fold.open}
          onPress={fold.toggle}
        />
      </View>
      {fold.open ? <OpenVisual {...props} /> : null}
    </View>
  );
}

/** The visual that an agent attached to a decision. `environmentId` is the machine that has it. */
export function VisualArtifactPreview(props: VisualProps) {
  const { artifact, environmentId } = props;
  const source = artifact.kind === "diff" ? artifact.diff : artifact.attachmentId;
  return <FoldableVisual key={JSON.stringify([environmentId, artifact.kind, source])} {...props} />;
}
