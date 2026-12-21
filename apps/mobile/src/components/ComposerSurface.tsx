import { useState, type ReactNode } from "react";
import { I18nManager, Platform, View } from "react-native";
import {
  FadeIn,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAdaptiveWorkspaceLayout } from "../features/layout/AdaptiveWorkspaceLayout";
import { useSidebarWorkspaceTabs } from "../features/layout/workspace/useSystemWorkspaceTabBar";
import {
  useAndroidFloatingTabs,
  useAppearancePreferences,
} from "../features/settings/appearance/AppearancePreferencesProvider";
import { compactEditorInsets } from "../features/threads/compactEditorInsets";
import {
  useDeviceType,
  useDuoBottomBarInset,
  useNativeLayoutMetrics,
} from "../native/native-layout-metrics";
import type { ScaledTextRole } from "../features/settings/appearance/useScaledTextRole";
import { MOBILE_TYPOGRAPHY } from "../lib/typography";
import { useUniwindTheme } from "../lib/useUniwindTheme";
import { DEFAULT_MOBILE_THEME_ID } from "../lib/mobileTheme";
import { CHRYSAKI_BORDER } from "../lib/chrysaki";
import { GlassSurface } from "./ui/GlassSurface";

// A long model name truncates before it can squeeze the one-line draft.
export const INLINE_EDITOR_MIN_WIDTH = "40%";
const INLINE_EDITOR_HEIGHT = 36;
const COLLAPSED_EDITOR_DEFAULT_INSET = 6;
// iOS puts line-height slack above glyphs. DM Sans's lowercase midline is
// descender (0.31em) + half x-height (0.504em) above the line bottom.
const LOWERCASE_MIDLINE_EM = 0.562;

function lowercaseMidline(text: ScaledTextRole): number {
  return text.lineHeight - LOWERCASE_MIDLINE_EM * text.fontSize;
}

function collapsedEditorInset(text: ScaledTextRole): number {
  const shift = lowercaseMidline(text) - lowercaseMidline(MOBILE_TYPOGRAPHY.body);
  return Math.max(0, Math.round(COLLAPSED_EDITOR_DEFAULT_INSET - shift));
}

const EXPANDED_EDITOR_INSET = 14;
// Room under the expanded editor for the toolbar row.
const EXPANDED_EDITOR_BOTTOM = 52;

/** `hasContent`: a draft, or a placeholder that wraps (`placeholderHint`), so it may need the row. */
export function useCompactComposerEditor(
  text: ScaledTextRole,
  hasContent: boolean,
  animate: boolean,
) {
  const [contentSize, setContentSize] = useState({ width: 0, height: 0 });
  const [compactWidth, setCompactWidth] = useState(0);
  const contentHeight = contentSize.height;
  const rowWidth = useSharedValue(0);
  const editorX = useSharedValue(0);
  const editorWidth = useSharedValue(0);
  const inset =
    Platform.OS === "android" ? COLLAPSED_EDITOR_DEFAULT_INSET : collapsedEditorInset(text);
  const minimum = Math.max(INLINE_EDITOR_HEIGHT, Math.ceil(text.lineHeight) + 2 * inset);
  const height = Math.max(
    minimum,
    Math.min(text.lineHeight * 4 + 2 * inset, contentHeight + 2 * inset),
  );
  // A line that fits the expanded editor may still overflow its compact slot.
  // Compare its measured width too so widening cannot trigger a collapse loop.
  const isExpanded =
    hasContent &&
    (contentHeight > text.lineHeight * 1.5 ||
      (compactWidth > 0 && contentSize.width > compactWidth));
  const compactRowHeight = Math.max(44, minimum);
  const compactBottom = (compactRowHeight - minimum) / 2;
  const isRTL = I18nManager.isRTL;
  const expandedRowHeight = height + EXPANDED_EDITOR_BOTTOM;
  const target = isExpanded ? 1 : 0;
  const expansion = useSharedValue(target);
  const expansionTarget = useSharedValue(target);
  // Only a new target moves the editor. A send blurs it mid-collapse, and stopping to snap there
  // would drop the composer, and the feed resting on it, in one frame.
  useAnimatedReaction(
    () => target,
    (next) => {
      if (next === expansionTarget.get()) return;
      expansionTarget.set(next);
      expansion.set(
        animate
          ? withTiming(next, {
              duration: COMPOSER_TRANSITION_DURATION_MS,
              reduceMotion: ReduceMotion.System,
            })
          : next,
      );
    },
    [target, animate],
  );
  const editorStyle = useAnimatedStyle(() => {
    const compactInsets = compactEditorInsets({
      slotX: editorX.value,
      slotWidth: editorWidth.value,
      rowWidth: rowWidth.value,
      isRTL,
    });
    const progress = expansion.value;
    // Hanging from the row top lets the text ride the growing edge and ignore the stale
    // height measured while it still wrapped in the compact slot. Layout props only:
    // Reanimated applies transforms frames ahead of layout, which tore the text from its frame.
    return {
      position: "absolute",
      overflow: "hidden",
      // The compact slot is unknown until its first layout, so the editor would draw over the + button.
      opacity: isExpanded || editorWidth.value > 0 ? 1 : 0,
      height,
      top: compactBottom * (1 - progress),
      left: compactInsets.left + (EXPANDED_EDITOR_INSET - compactInsets.left) * progress,
      // Snapping the far edge keeps the line from rewrapping while the near edge moves.
      right: isExpanded ? EXPANDED_EDITOR_INSET : compactInsets.right,
    };
  });
  const rowHeight = useDerivedValue(
    () => compactRowHeight + (expandedRowHeight - compactRowHeight) * expansion.value,
  );
  const containerStyle = useAnimatedStyle(() => ({ height: rowHeight.value }));
  return {
    isExpanded,
    rowHeight,
    containerStyle,
    // The expanded toolbar takes the row the text is leaving; reveal it once the text has lifted.
    // An entering animation hides it from its first frame, which a shared-value opacity cannot.
    toolbarControlsEntering:
      animate && isExpanded
        ? FadeIn.delay(COMPOSER_TRANSITION_DURATION_MS / 2)
            .duration(COMPOSER_TRANSITION_DURATION_MS / 2)
            .reduceMotion(ReduceMotion.System)
        : undefined,
    editorStyle,
    onRowLayout: (event: { nativeEvent: { layout: { width: number } } }) => {
      rowWidth.set(event.nativeEvent.layout.width);
    },
    onEditorLayout: (event: { nativeEvent: { layout: { x: number; width: number } } }) => {
      // The expanded toolbar gives this slot to the model control. Keep the
      // compact geometry for the return transition, rather than recording zero.
      if (!isExpanded) {
        editorX.set(event.nativeEvent.layout.x);
        editorWidth.set(event.nativeEvent.layout.width);
        setCompactWidth(Math.max(0, event.nativeEvent.layout.width - 8));
      }
    },
    editorProps: {
      singleLineCentered: !isExpanded,
      scrollEnabled: Platform.OS === "android" || contentHeight >= text.lineHeight * 4,
      contentInsetVertical: inset,
      onContentSizeChange: (size: { width: number; height: number }) => {
        setContentSize(size);
      },
      style: { flex: 1 },
    },
  };
}

export const COMPOSER_TRANSITION_DURATION_MS = 220;

export function ComposerSurface(props: {
  readonly children: ReactNode;
  readonly chrome: Pick<
    ReturnType<typeof useComposerChrome>,
    "paddingVertical" | "usesLargeControls"
  >;
  readonly tone?: "warning";
}) {
  const { themeId, themeVariables, mobileLook } = useAppearancePreferences();
  const { paddingVertical, usesLargeControls } = props.chrome;
  const warning = props.tone === "warning";
  if (themeId !== DEFAULT_MOBILE_THEME_ID) {
    const borderRadius = usesLargeControls ? 31 : 27;
    return (
      <View
        className={
          Platform.OS === "android"
            ? undefined
            : "shadow-[0_6px_28px] shadow-adaptive-black-a15-a35"
        }
        style={{ borderRadius, borderCurve: "circular", overflow: "hidden" }}
      >
        <GlassSurface
          chrome="none"
          fallbackColor={themeVariables["--color-composer-surface"]}
          fallbackClassName="border border-composer-border"
          glassEffectStyle="regular"
          pointerEvents="none"
          tintColor="transparent"
          style={{ position: "absolute", inset: 0, borderRadius, borderCurve: "circular" }}
        >
          {null}
        </GlassSurface>
        <View
          collapsable={false}
          className={warning ? "bg-warning" : undefined}
          style={{ borderRadius, borderCurve: "circular", overflow: "hidden", paddingVertical }}
        >
          {props.children}
        </View>
      </View>
    );
  }
  const atlas = mobileLook === "atlas";
  const radius = atlas ? 22 : 15;
  return (
    <View
      className={warning ? "bg-warning-border" : "bg-border"}
      style={{
        borderRadius: radius,
        overflow: "hidden",
        experimental_backgroundImage: warning
          ? undefined
          : CHRYSAKI_BORDER[atlas ? "atlas" : "dispatch"],
      }}
    >
      <View
        className={warning ? "bg-warning" : "bg-card"}
        style={{
          borderRadius: radius - 1,
          margin: 1,
          paddingVertical,
          overflow: "hidden",
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

/** Space below the composer, inside the bottom inset it is given. */
export const COMPOSER_BOTTOM_GUTTER = 6;

/** Use larger controls beside a sidebar tab picker and on iPad. */
export function useComposerChrome() {
  const { layout } = useAdaptiveWorkspaceLayout();
  const floatingSidebarComposer = useAndroidFloatingTabs() && layout.usesSplitView;
  const sidebarWorkspaceTabs = useSidebarWorkspaceTabs();
  const deviceType = useDeviceType();
  const usesLargeControls = sidebarWorkspaceTabs === "picker" || deviceType === "pad";
  return {
    usesLargeControls,
    controlSize: usesLargeControls ? ("large" as const) : ("regular" as const),
    paddingVertical: usesLargeControls ? 9 : floatingSidebarComposer ? 6 : 2,
  };
}

/**
 * The inset below a composer pinned to the bottom of a page. Fixed while the keyboard animates:
 * changing it at keyboardDidHide makes the composer land low, then jump back above the safe area.
 */
export function useComposerBottomInset() {
  const insets = useSafeAreaInsets();
  const windowMetrics = useNativeLayoutMetrics();
  const { layout } = useAdaptiveWorkspaceLayout();
  const bottomBarInset = useDuoBottomBarInset();
  const hasSidebarTabBar = useSidebarWorkspaceTabs() === "picker";
  // A pushed screen temporarily inherits the outgoing tab bar's safe area.
  // Use the window edge so hiding that bar cannot move the composer mid-push.
  const bottomSafeArea =
    Platform.OS === "ios" ? (windowMetrics?.safeArea.bottom ?? insets.bottom) : insets.bottom;
  // The pill already adds its own gutter; iPad and Duo align its edge with the native bar.
  const alignedBottomInset =
    bottomBarInset ??
    (Platform.OS === "ios" && Platform.isPad
      ? Math.max(bottomSafeArea, 12) - (layout.usesSplitView ? 5 : 0)
      : undefined);
  // The Duo's floating sidebar pill ends three points below the composer's usual gutter.
  return Math.max(
    0,
    (alignedBottomInset !== undefined
      ? alignedBottomInset - COMPOSER_BOTTOM_GUTTER
      : Math.max(bottomSafeArea, 12)) - (hasSidebarTabBar ? 3 : 0),
  );
}

/** The editor's text style: the composer's scaled role in the theme's foreground color. */
export function useComposerTextStyle(text: ScaledTextRole) {
  return { ...text, color: useUniwindTheme()["--color-foreground"] };
}
