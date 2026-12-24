import { View } from "react-native";

import { useReduceMotionEnabled } from "../../lib/appState";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { SymbolView } from "./AppSymbol";

/** A small native spinner, or a still mark when the user reduces motion. The text says the state. */
export function BusyMark(props: { readonly colorClassName: string }) {
  const reducedMotion = useReduceMotionEnabled();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="size-5 items-center justify-center"
    >
      {reducedMotion ? (
        <SymbolView name="ellipsis" size={16} tintColorClassName={props.colorClassName} />
      ) : (
        <AppActivityIndicator size="small" colorClassName={props.colorClassName} />
      )}
    </View>
  );
}
