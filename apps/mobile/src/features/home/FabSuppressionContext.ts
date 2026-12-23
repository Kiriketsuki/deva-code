import { createContext, useContext, useLayoutEffect } from "react";

export const FabSuppressionContext = createContext<(() => () => void) | undefined>(undefined);

export function useSuppressAndroidHomeFab(suppressed: boolean) {
  const acquire = useContext(FabSuppressionContext);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- holds a suppression lease on the enclosing AndroidHomeFabLayout while a descendant overlay owns the bottom slot
  useLayoutEffect(() => {
    if (!suppressed || !acquire) return;
    return acquire();
  }, [suppressed, acquire]);
}
