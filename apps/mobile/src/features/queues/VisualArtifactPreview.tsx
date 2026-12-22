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
  CoordinatorVisualHtmlArtifact,
  CoordinatorVisualImageArtifact,
  EnvironmentId,
  ThreadId,
} from "@deva/contracts";
import { htmlRenderFileName, htmlRenderFrameHeight } from "@deva/shared/htmlRender";
import { NavigationContext } from "@react-navigation/native";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { use, useId, useState, type ReactNode } from "react";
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
import { StaticHtmlView, useStaticHtml } from "./StaticHtmlPreview";
import { useLastVisible, useVisualLoading } from "./visualLoading";

const IMAGE_MAX_HEIGHT = 240;
/** Fixed for an image of unknown size, so the card keeps its height when the image arrives. */
const UNKNOWN_IMAGE_HEIGHT = 200;
/** Past this ratio one side of the box would shrink to almost nothing on a phone. */
const IMAGE_MAX_RATIO = 16;
const FILE_NAME_MAX_CHARS = 80;
const HTML_FOLDED_HEIGHT = 320;
const DIFF_FOLDED = { rows: 12, chars: 600 };
/** Bounds the mounted text. A diff can hold tens of thousands of short lines, or one long line. */
const DIFF_PAGE = { rows: 150, chars: 6_000 };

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

function Frame(props: { readonly minHeight?: number; readonly children: ReactNode }) {
  return (
    <View
      className="justify-center overflow-hidden rounded-xl bg-subtle"
      style={{ minHeight: props.minHeight }}
    >
      {props.children}
    </View>
  );
}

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
  const { visible, load } = useVisualLoading();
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
      {load ? (
        <Frame
          minHeight={knownBox ? Math.min(artifact.height!, IMAGE_MAX_HEIGHT) : UNKNOWN_IMAGE_HEIGHT}
        >
          <View className="flex-row justify-center p-3">
            <PillAction label={gt`Show picture`} onPress={load} />
          </View>
        </Frame>
      ) : failed ? (
        <Frame>
          <Unavailable message={gt`Could not load the picture.`} onRetry={retry} />
        </Frame>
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
      {viewerOpen ? (
        <CardImageViewer
          environmentId={environmentId}
          resource={resource}
          name={Array.from(label).slice(0, FILE_NAME_MAX_CHARS).join("")}
          mimeType={artifact.mimeType}
          sourceIdentifier={sourceIdentifier}
          onClose={() => setViewerOpen(false)}
        />
      ) : null}
    </View>
  );
}

/** Mounted only while the card is on the screen, so the page and its web view go with it. */
function LiveHtml(props: {
  readonly environmentId: EnvironmentId;
  readonly artifact: CoordinatorVisualHtmlArtifact;
  readonly height: number;
}) {
  const gt = useGT();
  const { attachmentId, title } = props.artifact;
  const page = useStaticHtml(props.environmentId, attachmentId);
  if (page.failed) {
    return <Unavailable message={gt`Could not load the page.`} onRetry={page.retry} />;
  }
  if (page.html === null) {
    return (
      <View className="grow justify-center">
        <AppActivityIndicator />
      </View>
    );
  }
  return (
    <View style={{ height: props.height }}>
      <StaticHtmlView html={page.html} title={title} onError={page.fail} />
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
  // An away sheet has no screen. It can open from a notification, so it offers no live page.
  const screen = use(NavigationContext);
  const { visible, load } = useVisualLoading();
  const [width, setWidth] = useState(0);
  const [folded, setFolded] = useState(true);
  const height = htmlRenderFrameHeight(artifact, width);
  const long = height > HTML_FOLDED_HEIGHT;
  const visibleHeight = folded ? Math.min(height, HTML_FOLDED_HEIGHT) : height;

  return (
    <View className="gap-1.5" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View
        className="overflow-hidden rounded-xl border border-border"
        // A tall page keeps its full height behind the cut, so the page itself has no vertical
        // scroll. The unavailable message can need more than the height of a short page.
        style={{ minHeight: visibleHeight, maxHeight: Math.max(visibleHeight, HTML_FOLDED_HEIGHT) }}
      >
        {load ? (
          <View className="flex-row justify-center p-3">
            <PillAction label={gt`Show ${{ name: artifact.title }}`} onPress={load} />
          </View>
        ) : width > 0 && visible ? (
          <LiveHtml environmentId={props.environmentId} artifact={artifact} height={height} />
        ) : null}
      </View>
      <Text textRole="footnote" className="text-foreground-secondary">
        {gt`Static preview. Scripts, links and remote files are off.`}
      </Text>
      {screen || (long && !load) ? (
        <View className="flex-row flex-wrap gap-2">
          {long && !load ? (
            <PillAction
              label={folded ? gt`Show full height` : gt`Show less`}
              onPress={() => setFolded(!folded)}
            />
          ) : null}
          {screen ? (
            <PillAction
              label={gt({ context: "verb, opens a file" })`Open`}
              accessibilityLabel={gt`Open ${{ name: artifact.title }}`}
              onPress={() =>
                screen.navigate("ThreadAttachment", {
                  environmentId: String(props.environmentId),
                  threadId: String(props.threadId),
                  attachmentId: artifact.attachmentId,
                  name: htmlRenderFileName(artifact.title),
                  mimeType: "text/html",
                  sizeBytes: "0",
                  htmlRender: "1",
                })
              }
            />
          ) : null}
        </View>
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
