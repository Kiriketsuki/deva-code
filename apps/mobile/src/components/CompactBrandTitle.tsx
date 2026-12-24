import { NATIVE_WORKSPACE_COLUMNS_SUPPORTED } from "../native/NativeWorkspaceColumns";
import Constants from "expo-constants";
import { useGT } from "gt-react-native";
import { Platform, useWindowDimensions, View } from "react-native";

import { AppText as Text } from "./ui/AppText";
import { DevaWordmark } from "./DevaWordmark";
import { cn } from "../lib/cn";
import { IPAD_HOME_TITLE_OFFSET } from "../lib/layoutMetrics";
import { resolveMobileStageLabel } from "../lib/mobileBranding";
import { useAndroidControlSizing } from "./ui/useAndroidControlSizing";

const BRAND_MAX_FONT_SCALE = 1.4;
const WORDMARK_SUFFIX = "Code";
const TITLE_LINE_HEIGHT = 30;
// A line always takes its first item, so this one lets the wordmark wrap too.
const LINE_START_WIDTH = 1;

export function brandTitleOffset(): number {
  if (Platform.OS !== "ios") return 0;
  return Platform.isPad && !NATIVE_WORKSPACE_COLUMNS_SUPPORTED ? IPAD_HOME_TITLE_OFFSET : 0;
}

export function CompactBrandTitle(
  props: {
    readonly allowFontScaling?: boolean;
    readonly accessibilityLabel?: string;
    /**
     * Fills the row and shows only the parts that fit: the stage badge goes first, then "Code",
     * then the wordmark. A part that does not fit wraps to a line below the clipped edge.
     */
    readonly fit?: boolean;
  } = {},
) {
  const gt = useGT();
  const stageLabel = resolveMobileStageLabel(Constants.expoConfig?.extra?.appVariant);
  const titleOffset = brandTitleOffset();
  const { scale } = useAndroidControlSizing();
  const { fontScale } = useWindowDimensions();
  const gap = 5.25 * scale;
  const lineHeight =
    TITLE_LINE_HEIGHT *
    scale *
    (props.allowFontScaling === false ? 1 : Math.min(fontScale, BRAND_MAX_FONT_SCALE));

  const title = (
    <View
      aria-level={1}
      accessibilityLabel={props.accessibilityLabel ?? gt`Deva Code, Threads`}
      accessible
      role="heading"
      className={cn(
        "flex-row items-center",
        props.fit && "min-w-0 flex-1 flex-wrap content-start overflow-hidden",
      )}
      style={[
        { marginLeft: titleOffset - (props.fit ? LINE_START_WIDTH : 0) },
        props.fit && { height: lineHeight },
      ]}
    >
      {props.fit ? <View style={{ width: LINE_START_WIDTH, height: lineHeight }} /> : null}
      <DevaWordmark
        allowFontScaling={props.allowFontScaling}
        maxFontSizeMultiplier={BRAND_MAX_FONT_SCALE}
        colorClassName="accent-primary"
        fontSize={21 * scale}
      />
      <Text
        allowFontScaling={props.allowFontScaling}
        maxFontSizeMultiplier={BRAND_MAX_FONT_SCALE}
        className="font-t3-medium text-foreground-muted"
        numberOfLines={1}
        style={{ marginLeft: gap, fontSize: 21 * scale, letterSpacing: -0.5 * scale }}
      >
        {WORDMARK_SUFFIX}
      </Text>
      {stageLabel !== null ? (
        <View
          className="rounded-full bg-subtle px-1.5 py-0.5"
          style={[
            { marginLeft: gap },
            Platform.OS === "android" && {
              paddingHorizontal: 5.25 * scale,
              paddingVertical: 1.75 * scale,
            },
          ]}
        >
          <Text
            allowFontScaling={props.allowFontScaling}
            maxFontSizeMultiplier={BRAND_MAX_FONT_SCALE}
            className="font-t3-bold text-foreground-muted uppercase"
            style={{ fontSize: 9 * scale, letterSpacing: 0.9 * scale }}
          >
            {stageLabel}
          </Text>
        </View>
      ) : null}
    </View>
  );

  return props.fit ? <View className="min-w-0 flex-1 flex-row items-center">{title}</View> : title;
}
