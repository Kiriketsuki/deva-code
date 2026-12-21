import type { ColorValue } from "react-native";
import { useResolveClassNames, withUniwind } from "uniwind";

import { AppText as Text } from "./ui/AppText";

export const DEVA_WORDMARK_TEXT = "Deva";

function DevaWordmarkText(props: {
  readonly fontSize: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
  readonly allowFontScaling?: boolean;
  readonly maxFontSizeMultiplier?: number;
}) {
  // The repo has no Deva vector mark, so the wordmark is text in the theme accent.
  const { color: accentColor } = useResolveClassNames("text-primary");
  return (
    <Text
      accessible={false}
      allowFontScaling={props.allowFontScaling ?? false}
      maxFontSizeMultiplier={props.maxFontSizeMultiplier}
      className="font-t3-bold"
      numberOfLines={1}
      style={{
        color: props.color ?? accentColor,
        fontSize: props.fontSize,
        letterSpacing: -0.04 * props.fontSize,
      }}
    >
      {DEVA_WORDMARK_TEXT}
    </Text>
  );
}

export const DevaWordmark = withUniwind(DevaWordmarkText);
