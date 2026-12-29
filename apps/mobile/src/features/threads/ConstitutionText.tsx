import { useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { resolveScaledTextRole } from "../../lib/appearancePreferences";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { FoldedAgentMarkdown } from "./AgentText";

const FOLDED_LINES = 5;

/** One text of a Constitution, formatted. */
export function ConstitutionText({ title, value }: Record<"title" | "value", string>) {
  const gt = useGT();
  const { appearance, themeVariables } = useAppearancePreferences();
  const openLink = useOpenPullRequest();
  const text = resolveScaledTextRole("footnote", appearance.baseFontSize);
  const headingSize = resolveScaledTextRole("body", appearance.baseFontSize).fontSize;

  return (
    <FoldedAgentMarkdown
      value={value}
      lines={FOLDED_LINES}
      surface={themeVariables["--color-grouped-card"]}
      style={{
        ...text,
        color: themeVariables["--color-foreground-secondary"],
        headingFontSizes: [headingSize, ...Array<number>(5).fill(text.fontSize)],
      }}
      onLinkPress={(href) => void openLink(href)}
      renderToggle={(expanded, onPress) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? gt`Show less, ${{ title }}` : gt`Show more, ${{ title }}`}
          accessibilityState={{ expanded }}
          hitSlop={12}
          className="min-h-[22px] self-start justify-center active:opacity-70"
          onPress={onPress}
        >
          <Text className="font-t3-medium text-primary-text">
            {expanded ? gt`Show less` : gt`Show more`}
          </Text>
        </Pressable>
      )}
    />
  );
}
