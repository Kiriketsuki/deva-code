import { useGT } from "gt-react-native";
import { useLayoutEffect, useRef, useState } from "react";
import { Pressable, useWindowDimensions, View, type ViewInstance } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { resolveScaledTextRole } from "../../lib/appearancePreferences";
import { markdownWithoutEmbeds } from "../../lib/markdownDocument";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

// Both show about 5 lines. A heading takes more room than a line and brings a margin that the card has already.
const TEXT_FOLD = { lines: 5, marginTop: 0 };
const HEADING_FOLD = { lines: 7, marginTop: -8 };
const FADE_LINES = 2;

// Invisible marks on single characters. The native view reports their boxes, and so where each line ends.
const LINE_PROBES = Array.from({ length: 120 }, (_, index) => ({
  start: index * 8,
  end: index * 8 + 1,
  color: "transparent",
}));

// The native parser can find an image that ours missed. An empty address keeps its placeholder and sends no request.
const blockImage = () => ({ uri: "" });

/** One text of a Constitution, formatted. An agent can write it, so nothing in it loads by itself. */
export function ConstitutionText({ title, value }: Record<"title" | "value", string>) {
  const gt = useGT();
  const { fontScale } = useWindowDimensions();
  const { appearance, themeVariables } = useAppearancePreferences();
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  const openLink = useOpenPullRequest();
  const bodyRef = useRef<ViewInstance>(null);
  const [height, setHeight] = useState(0);
  const [rendered, setRendered] = useState(false);
  const [lineEnd, setLineEnd] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const text = resolveScaledTextRole("footnote", appearance.baseFontSize);
  const headingSize = resolveScaledTextRole("body", appearance.baseFontSize).fontSize;
  const line = text.lineHeight * fontScale;
  const { lines, marginTop } = /^\s*#{1,6}\s/.test(value) ? HEADING_FOLD : TEXT_FOLD;
  const foldedHeight = lines * line;
  const fadeTop = foldedHeight - FADE_LINES * line;
  const long = height > foldedHeight + 1;
  const card = themeVariables["--color-grouped-card"];

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- the toggle depends on the rendered height; measuring before paint keeps the cards below in place
  useLayoutEffect(() => {
    setHeight(bodyRef.current?.getBoundingClientRect().height ?? 0);
  }, []);

  return (
    <>
      {/* overflow: "scroll" makes Yoga clip this box without a limit on the height of its child. */}
      <View style={expanded ? undefined : { maxHeight: foldedHeight, overflow: "scroll" }}>
        <View ref={bodyRef} onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
          <SelectableMarkdownText
            markdown={markdownWithoutEmbeds(value)}
            preserveSoftBreaks
            linkFilePaths={false}
            textStyle={{
              ...nativeTextStyle,
              ...text,
              color: themeVariables["--color-foreground-secondary"],
              headingFontSizes: [headingSize, ...Array<number>(5).fill(text.fontSize)],
            }}
            onLinkPress={(href) => void openLink(href)}
            resolveImageSource={blockImage}
            marginTop={marginTop}
            // Android reports the boxes of marks that arrive after its text, not of earlier ones.
            onRenderedTextChange={() => setRendered(true)}
            highlights={rendered && !expanded ? LINE_PROBES : undefined}
            onHighlightLayout={({ highlights }) => {
              if (highlights.length === 0) return;
              const ends = highlights.map((box) => marginTop + box.y + box.height);
              const last = Math.max(...ends.filter((end) => end <= foldedHeight + 1));
              // A tall code block is one box. Without a line end near the fold, the text fades out.
              setLineEnd(last >= fadeTop ? last : null);
            }}
          />
        </View>
        {long && !expanded ? (
          // Takes the touch, so a tap cannot open a link that the cover hides.
          <Pressable
            accessible={false}
            onPress={() => setExpanded(true)}
            className="absolute inset-x-0 bottom-0"
            style={{
              top: lineEnd ?? fadeTop,
              experimental_backgroundImage: `linear-gradient(to bottom, ${lineEnd === null ? themeColorWithAlpha(card, 0) : card}, ${card} 60%)`,
            }}
          />
        ) : null}
      </View>
      {long ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? gt`Show less, ${{ title }}` : gt`Show more, ${{ title }}`}
          accessibilityState={{ expanded }}
          hitSlop={12}
          className="min-h-[22px] self-start justify-center active:opacity-70"
          onPress={() => setExpanded(!expanded)}
        >
          <Text className="font-t3-medium text-primary-text">
            {expanded ? gt`Show less` : gt`Show more`}
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}
