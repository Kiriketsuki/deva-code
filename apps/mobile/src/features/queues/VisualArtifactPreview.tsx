import {
  visualDiffLines,
  visualDiffTitle,
  visualImageName,
} from "@deva/client-runtime/state/visual-artifacts";
import type {
  CoordinatorVisualArtifact,
  CoordinatorVisualDiffArtifact,
  CoordinatorVisualHtmlArtifact,
  CoordinatorVisualImageArtifact,
  EnvironmentId,
  ThreadId,
} from "@deva/contracts";
import { htmlRenderFrameHeight } from "@deva/shared/htmlRender";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { PresentationSource } from "../../components/ui/NativePresentation";
import { PillAction } from "../../components/ui/PillAction";
import { assetImageSource } from "../../lib/assetImageSource";
import { cn } from "../../lib/cn";
import {
  filePreviewSourceIdentifier,
  remoteAttachmentImageSource,
} from "../../lib/filePreviewGallery";
import { useImageAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { changeTone } from "../review/reviewDiffRendering";
import { htmlRenderRowHeight, ThreadHtmlRender } from "../threads/HtmlRenderWebView";
import { useVisualLoading } from "./visualLoading";

const IMAGE_MAX_HEIGHT = 240;
/** Fixed for an image of unknown size, so the card keeps its height when the image arrives. */
const UNKNOWN_IMAGE_HEIGHT = 200;
const HTML_FOLDED_HEIGHT = 320;
const DIFF_FOLDED_LINES = 12;
const DIFF_FOLDED_CHARS = 1_500;
/** Bounds the mounted rows. A diff can hold tens of thousands of short lines. */
const DIFF_PAGE_LINES = 150;

function Unavailable(props: { readonly message: string; readonly onRetry: () => void }) {
  const gt = useGT();
  return (
    <View className="grow items-center justify-center gap-2 p-3">
      <Text
        accessibilityRole="alert"
        textRole="footnote"
        className="text-center text-foreground-secondary"
      >
        {props.message}
      </Text>
      <PillAction icon="arrow.clockwise" label={gt`Retry`} onPress={props.onRetry} />
    </View>
  );
}

function PageUnavailable(props: { readonly onRetry: () => void }) {
  const gt = useGT();
  return <Unavailable message={gt`Could not load the page.`} onRetry={props.onRetry} />;
}

function Frame(props: { readonly children: ReactNode }) {
  return <View className="overflow-hidden rounded-xl bg-subtle">{props.children}</View>;
}

function LoadButton(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <View className="flex-row justify-center p-3">
      <PillAction label={props.label} onPress={props.onPress} />
    </View>
  );
}

/** One box for the loading and the loaded image. It is never larger than the image itself. */
function imageBox({ width, height }: CoordinatorVisualImageArtifact) {
  if (width === undefined || height === undefined) return null;
  const shownHeight = Math.min(height, IMAGE_MAX_HEIGHT);
  return {
    width: (shownHeight * width) / height,
    aspectRatio: width / height,
    maxWidth: "100%",
  } as const;
}

function ImageArtifact(props: {
  readonly environmentId: EnvironmentId;
  readonly artifact: CoordinatorVisualImageArtifact;
}) {
  const { artifact, environmentId } = props;
  const gt = useGT();
  const { seen, load } = useVisualLoading();
  const name = visualImageName(artifact) ?? gt`Visual decision artifact`;
  const source = remoteAttachmentImageSource(environmentId, artifact.attachmentId, {
    name,
    mimeType: artifact.mimeType,
  });
  const sourceIdentifier = filePreviewSourceIdentifier(source);
  const asset = useImageAssetUrlState(environmentId, seen ? source.resource : null);
  const refresh = useRefreshAssetUrl(environmentId, source.resource);
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const url = asset._tag === "Success" ? asset.url : null;
  const failed = !retrying && (asset._tag === "Failure" || (url !== null && url === failedUrl));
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
      {load ? (
        <Frame>
          <LoadButton label={gt`Show picture`} onPress={load} />
        </Frame>
      ) : failed ? (
        <Frame>
          <Unavailable message={gt`Could not load the picture.`} onRetry={retry} />
        </Frame>
      ) : url === null || retrying ? (
        <View className="min-h-[44px] justify-center">
          <View
            className="items-center justify-center overflow-hidden rounded-xl bg-subtle"
            style={box}
          >
            <AppActivityIndicator />
          </View>
        </View>
      ) : (
        <PresentationSource identifier={sourceIdentifier}>
          <Pressable
            accessibilityRole="imagebutton"
            accessibilityLabel={gt`Open ${{ name }}`}
            className="min-h-[44px] justify-center active:opacity-70"
            onPress={() => setPreview({ ...source, sourceIdentifier })}
          >
            <View className="overflow-hidden rounded-xl" style={box}>
              <Image
                source={assetImageSource(environmentId, source.resource, url)}
                cachePolicy="memory-disk"
                accessible={false}
                // "contain" would enlarge a small image whose size the card does not know.
                contentFit={knownBox ? "contain" : "scale-down"}
                contentPosition="left"
                style={{ width: "100%", height: "100%" }}
                onLoad={() => setLoadedUrl(url)}
                onError={() => setFailedUrl(url)}
              />
              {loadedUrl === null ? (
                <View
                  pointerEvents="none"
                  className="absolute inset-0 items-center justify-center bg-subtle"
                >
                  <AppActivityIndicator />
                </View>
              ) : null}
            </View>
          </Pressable>
        </PresentationSource>
      )}
      {artifact.caption ? (
        <Text textRole="footnote" className="text-foreground-secondary">
          {artifact.caption}
        </Text>
      ) : null}
      {preview ? (
        <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      ) : null}
    </View>
  );
}

function HtmlArtifact(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly artifact: CoordinatorVisualHtmlArtifact;
}) {
  const { artifact } = props;
  const gt = useGT();
  const { visible, load } = useVisualLoading();
  const [width, setWidth] = useState(0);
  const [folded, setFolded] = useState(true);
  const height = htmlRenderFrameHeight(artifact, width);
  const long = height > HTML_FOLDED_HEIGHT;
  const visibleHeight = folded ? Math.min(height, HTML_FOLDED_HEIGHT) : height;

  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {load ? (
        <Frame>
          <LoadButton label={gt`Show ${{ name: artifact.title }}`} onPress={load} />
        </Frame>
      ) : width > 0 && visible ? (
        <ThreadHtmlRender
          environmentId={props.environmentId}
          threadId={props.threadId}
          render={artifact}
          frameWidth={width}
          card={{
            visibleHeight,
            Unavailable: PageUnavailable,
          }}
        />
      ) : (
        <View style={{ height: htmlRenderRowHeight(visibleHeight) }} />
      )}
      {long && !load ? (
        <View className="flex-row">
          <PillAction
            label={folded ? gt`Show full height` : gt`Show less`}
            onPress={() => setFolded(!folded)}
          />
        </View>
      ) : null}
    </View>
  );
}

function DiffArtifact({ artifact }: { readonly artifact: CoordinatorVisualDiffArtifact }) {
  const gt = useGT();
  /** Null while the diff is folded. */
  const [page, setPage] = useState<number | null>(null);
  const { beforeLabel: before, afterLabel: after } = artifact;
  const title = visualDiffTitle(artifact);
  const lines = visualDiffLines(artifact.diff);
  const total = lines.length;
  const long = total > DIFF_FOLDED_LINES || artifact.diff.length > DIFF_FOLDED_CHARS;
  const folded = long && page === null;
  const start = (page ?? 0) * DIFF_PAGE_LINES;
  const end = Math.min(total, folded ? DIFF_FOLDED_LINES : start + DIFF_PAGE_LINES);
  const rows = lines
    .slice(start, end)
    .map((line, index) => ({ ...line, number: start + index + 1 }));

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
            key={row.number}
            numberOfLines={folded ? 3 : undefined}
            className={cn(
              "px-2 font-mono text-xs",
              row.tone === "meta" ? "text-foreground-muted" : changeTone(row.tone),
            )}
          >
            {row.text || " "}
          </Text>
        ))}
      </View>
      {long ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <PillAction
            label={folded ? gt`Show full diff` : gt`Show less`}
            onPress={() => setPage(folded ? 0 : null)}
          />
          {page !== null && total > DIFF_PAGE_LINES ? (
            <>
              <PillAction
                label={gt`Earlier lines`}
                disabled={page === 0}
                onPress={() => setPage(page - 1)}
              />
              <PillAction
                label={gt`Later lines`}
                disabled={end === total}
                onPress={() => setPage(page + 1)}
              />
              <Text
                accessibilityLiveRegion="polite"
                textRole="footnote"
                className="text-foreground-secondary"
              >
                {gt`Lines ${{ first: start + 1 }} to ${{ last: end }} of ${{ total }}`}
              </Text>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** The visual that an agent attached to a decision. `environmentId` is the machine that has it. */
export function VisualArtifactPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly artifact: CoordinatorVisualArtifact;
}) {
  const { artifact, environmentId } = props;
  if (artifact.kind === "diff") return <DiffArtifact key={artifact.diff} artifact={artifact} />;
  const key = JSON.stringify([environmentId, artifact.attachmentId]);
  return artifact.kind === "image" ? (
    <ImageArtifact key={key} environmentId={environmentId} artifact={artifact} />
  ) : (
    <HtmlArtifact
      key={key}
      environmentId={environmentId}
      threadId={props.threadId}
      artifact={artifact}
    />
  );
}
