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

const FOLDED_LINES = 6;
const FADE_LINES = 1.5;

// The native parser can find an image that ours missed. An empty address keeps its placeholder and sends no request.
const blockImage = () => ({ uri: "" });

/** One text of a Constitution, formatted. An agent can write it, so nothing in it loads by itself. */
export function ConstitutionText(props: { readonly title: string; readonly value: string }) {
  const { title, value } = props;
  const gt = useGT();
  const { fontScale } = useWindowDimensions();
  const { appearance, themeVariables } = useAppearancePreferences();
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  const openLink = useOpenPullRequest();
  const bodyRef = useRef<ViewInstance>(null);
  const [height, setHeight] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const text = resolveScaledTextRole("footnote", appearance.baseFontSize);
  const heading = resolveScaledTextRole("body", appearance.baseFontSize).fontSize;
  const line = text.lineHeight * fontScale;
  const long = height > FOLDED_LINES * line + 1;
  const card = themeVariables["--color-grouped-card"];

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- the toggle depends on the rendered height; measuring before paint keeps the cards below in place
  useLayoutEffect(() => {
    setHeight(bodyRef.current?.getBoundingClientRect().height ?? 0);
  }, [value, line]);

  return (
    <>
      {/* overflow: "scroll" makes Yoga clip this box without a limit on the height of its child. */}
      <View style={expanded ? undefined : { maxHeight: FOLDED_LINES * line, overflow: "scroll" }}>
        <View ref={bodyRef} onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
          <SelectableMarkdownText
            markdown={markdownWithoutEmbeds(value)}
            preserveSoftBreaks
            textStyle={{
              ...nativeTextStyle,
              ...text,
              color: themeVariables["--color-foreground-secondary"],
              headingFontSizes: [heading, ...Array<number>(5).fill(text.fontSize)],
            }}
            onLinkPress={(href) => void openLink(href)}
            resolveImageSource={blockImage}
          />
        </View>
        {long && !expanded ? (
          <View
            pointerEvents="none"
            className="absolute inset-x-0 bottom-0"
            style={{
              height: FADE_LINES * line,
              experimental_backgroundImage: `linear-gradient(to bottom, ${themeColorWithAlpha(card, 0)}, ${card})`,
            }}
          />
        ) : null}
      </View>
      {long ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            expanded ? gt`Show less, ${{ title }}` : gt`Show more, ${{ title }}`
          }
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
