import type { CoordinatorVisualHtmlArtifact, EnvironmentId, ThreadId } from "@deva/contracts";
import { htmlRenderFileName, htmlRenderFrameHeight } from "@deva/shared/htmlRender";
import { NavigationContext } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { use, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { PillAction } from "../../components/ui/PillAction";
import { StaticHtmlView, useStaticHtml } from "./StaticHtmlPreview";
import { useVisualVisible } from "./visualLoading";
import { VisualUnavailable } from "./VisualUnavailable";

const HTML_FOLDED_HEIGHT = 320;

/** Mounted only while the card is on the screen, so the page and its web view go with it. */
function LiveHtml(props: {
  readonly environmentId: EnvironmentId;
  readonly closed: boolean;
  readonly artifact: CoordinatorVisualHtmlArtifact;
  readonly height: number;
  readonly canOpen: boolean;
}) {
  const gt = useGT();
  const { attachmentId, title } = props.artifact;
  const page = useStaticHtml(props.environmentId, attachmentId);
  if (page.tooLarge) {
    return (
      <VisualUnavailable
        message={
          props.canOpen
            ? gt`This page is too large for the preview. Use Open to see it.`
            : props.closed
              ? gt`This page is too large for the preview. In Needs You, select Show resolved, then Open.`
              : gt`This page is too large for the preview. Open the thread to see it.`
        }
      />
    );
  }
  if (page.failed) {
    return <VisualUnavailable message={gt`Could not load the page.`} onRetry={page.retry} />;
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
      <StaticHtmlView html={page.html} name={title} onError={page.fail} />
    </View>
  );
}

/** The mock of a card as a picture, and the way to its live page. */
export function HtmlArtifact(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly closed: boolean;
  readonly artifact: CoordinatorVisualHtmlArtifact;
}) {
  const { artifact } = props;
  const gt = useGT();
  // An away sheet has no screen. It can open from a notification, so it offers no live page.
  const screen = use(NavigationContext);
  const visible = useVisualVisible();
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
        {width > 0 && visible ? (
          <LiveHtml
            environmentId={props.environmentId}
            artifact={artifact}
            height={height}
            closed={props.closed}
            canOpen={screen !== undefined}
          />
        ) : null}
      </View>
      <Text textRole="footnote" className="text-foreground-secondary">
        {gt`Static preview. Scripts, links and remote files are off.`}
      </Text>
      {screen || long ? (
        <View className="flex-row flex-wrap gap-2">
          {long ? (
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
