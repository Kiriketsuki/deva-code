import { use, useCallback, useState, type ComponentProps } from "react";
import { useWindowDimensions, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { ScrollComposeButton } from "../../components/ScrollComposeButton.android";
import type { AndroidHomeFabLayout as SharedAndroidHomeFabLayout } from "./AndroidHomeFab.shared";
import { useWorkspaceState } from "../../state/workspace";
import { FabSuppressionContext } from "./FabSuppressionContext";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import {
  WorkspaceTabsContext,
  useWorkspaceTabControls,
} from "../layout/workspace/WorkspaceTabsContext";
import {
  FLOATING_TABS,
  floatingTabsBarWidth,
  floatingTabsComposePosition,
  floatingTabsMetrics,
} from "../layout/workspace/floating-workspace-tabs";
import { useEnabledNavigationTabs } from "../layout/workspace/navigation-tabs";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import {
  useAppearancePreferences,
  useAndroidFloatingTabs,
} from "../settings/appearance/AppearancePreferencesProvider";

/** Floating tabs have a New thread button beside them. The bottom bar and the rail hold their own. */
export function AndroidHomeFabLayout(props: ComponentProps<typeof SharedAndroidHomeFabLayout>) {
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const insets = useSafeAreaInsets();
  const { appearance } = useAppearancePreferences();
  const { fontScale } = useWindowDimensions();
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null);
  const { state } = useWorkspaceState();
  const { scale, fabSize } = useAndroidControlSizing();
  const enabledTabs = useEnabledNavigationTabs();
  const floatingWidth = props.paneWidth ?? layoutWidth;
  const barWidth =
    floatingWidth === null ? undefined : floatingTabsBarWidth(floatingWidth, insets.left);
  const size = floatingTabsMetrics(enabledTabs.length + 1, scale, fabSize, barWidth).height;
  const workspace = useWorkspaceTabControls();
  const keyboardVisible = useSoftKeyboardShowing();

  const parentAcquireSuppression = use(FabSuppressionContext);
  const [suppressedCount, setSuppressedCount] = useState(0);
  const acquireSuppression = useCallback(() => {
    let released = false;
    setSuppressedCount((count) => count + 1);
    return () => {
      if (released) return;
      released = true;
      setSuppressedCount((count) => Math.max(0, count - 1));
    };
  }, []);
  const suppressionContext = props.disabled ? parentAcquireSuppression : acquireSuppression;

  const active = !props.disabled && floatingTabsEnabled;
  const showFab =
    active &&
    suppressedCount === 0 &&
    state.hasConnections &&
    !keyboardVisible &&
    floatingWidth !== null;
  const bottomClearance = insets.bottom + FLOATING_TABS.bottom + FLOATING_TABS.edge + size;
  const context = active && workspace ? { ...workspace, bottomClearance } : workspace;
  const contentInsets =
    active && props.reserveSafeAreaBottom ? { ...insets, bottom: bottomClearance } : insets;

  // Remount only the FAB when its font or pane changes to clear the cached expanded width.
  return (
    <View className="flex-1" onLayout={(event) => setLayoutWidth(event.nativeEvent.layout.width)}>
      <WorkspaceTabsContext value={context}>
        <FabSuppressionContext value={suppressionContext}>
          <SafeAreaInsetsContext value={contentInsets}>{props.children}</SafeAreaInsetsContext>
        </FabSuppressionContext>
      </WorkspaceTabsContext>
      {showFab ? (
        <ScrollComposeButton
          key={`${appearance.baseFontSize}:${fontScale}:${floatingWidth}`}
          size={size}
          expanded={false}
          onPress={props.onStartNewTask}
          className="absolute"
          style={floatingTabsComposePosition(insets.bottom, size, props.paneWidth)}
        />
      ) : null}
    </View>
  );
}
