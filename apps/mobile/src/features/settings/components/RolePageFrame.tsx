import { use, useState, type ReactNode } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { ScreenScrollViewBottomInset } from "../../../components/ui/ScreenScrollView";
import { cn } from "../../../lib/cn";
import { NativeScrollViewMarker } from "../../../native/NativeScrollViewMarker";

const FIELD_CLEARANCE = 24;

/** A page with a bar of buttons that stays above the keyboard, and a field in use above the bar. */
export function RolePageFrame(props: {
  readonly children: ReactNode;
  /** Why the main button is off, or why the last try failed. */
  readonly message: string | null;
  readonly failed?: boolean;
  readonly buttons: readonly [ReactNode, ReactNode?];
}) {
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  // The narrowest space, in the size of normal text, that holds two buttons beside each other.
  const sideBySide = width / fontScale >= 200;
  const tabInset = use(ScreenScrollViewBottomInset);
  const [barHeight, setBarHeight] = useState(0);
  const bottom = Math.max(insets.bottom, 16) + (Platform.OS === "ios" ? tabInset : 0);
  const [first, second] = props.buttons;
  const scrollView = (
    <KeyboardAwareScrollView
      bottomOffset={barHeight + FIELD_CLEARANCE}
      keyboardShouldPersistTaps="handled"
      contentInsetAdjustmentBehavior="automatic"
      showsVerticalScrollIndicator={false}
      style={{ flex: 1 }}
      contentContainerStyle={{
        width: "100%",
        maxWidth: 720,
        alignSelf: "center",
        gap: 24,
        paddingHorizontal: 20,
        paddingTop: 16,
        paddingBottom: 24,
      }}
    >
      {props.children}
    </KeyboardAwareScrollView>
  );
  return (
    <>
      {Platform.OS === "ios" ? (
        <NativeScrollViewMarker style={{ flex: 1 }}>{scrollView}</NativeScrollViewMarker>
      ) : (
        scrollView
      )}
      <KeyboardStickyView offset={{ closed: 0, opened: bottom - 12 }}>
        <View
          className="gap-3 border-t border-border-subtle bg-sheet-solid px-5 pt-3"
          style={{ paddingBottom: bottom }}
          onLayout={({ nativeEvent }) => setBarHeight(nativeEvent.layout.height)}
        >
          {props.message ? (
            <Text
              textRole="footnote"
              accessibilityRole={props.failed ? "alert" : undefined}
              accessibilityLiveRegion="polite"
              className={props.failed ? "text-danger-foreground" : "text-foreground-muted"}
            >
              {props.message}
            </Text>
          ) : null}
          <View className={cn("gap-3", sideBySide && "flex-row")}>
            <View className={sideBySide ? "flex-1" : undefined}>{first}</View>
            {second ? <View className={sideBySide ? "flex-1" : undefined}>{second}</View> : null}
          </View>
        </View>
      </KeyboardStickyView>
    </>
  );
}
