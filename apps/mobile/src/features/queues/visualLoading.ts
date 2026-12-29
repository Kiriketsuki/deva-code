import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { NavigationContext } from "@react-navigation/native";
import { Atom } from "effect/reactivity";
import { createContext, use, useId, useState, useSyncExternalStore } from "react";

import { SheetOpenContext } from "../../components/ui/SheetOpenContext";
import { awaySheetOpenAtom } from "../agent-awareness/awaySheet";

/**
 * When a card may load its visual. A list keeps cards mounted beyond the screen, so it says
 * "hidden" for those. A sheet passes a choice that names the one visual the user opened.
 */
export type VisualLoading = "visible" | "hidden" | ReturnType<typeof makeSheetVisual>;

export function makeSheetVisual(digest = false) {
  let cancel: (() => void) | null = null;
  return {
    digest,
    choice: Atom.make<string | null>(null),
    onDrag: () => cancel?.(),
    setPending: (close: (() => void) | null) => {
      cancel = close;
    },
  };
}

export const VisualLoadingContext = createContext<VisualLoading>("visible");

const NO_CHOICE = Atom.make<string | null>(null);
const NO_LISTENER = () => {};

/** False while another screen or an away sheet covers this one. */
function useInFront(): boolean {
  const screen = use(NavigationContext);
  const sheetOpen = use(SheetOpenContext);
  const awaySheetOpen = useAtomValue(awaySheetOpenAtom);
  const focused = useSyncExternalStore(
    (listener) => {
      if (!screen) return NO_LISTENER;
      const stopFocus = screen.addListener("focus", listener);
      const stopBlur = screen.addListener("blur", listener);
      return () => {
        stopFocus();
        stopBlur();
      };
    },
    () => screen?.isFocused() ?? true,
  );
  // Content without a screen is in an away sheet itself.
  return sheetOpen && (screen === undefined || (focused && !awaySheetOpen));
}

/** False while the visual must stop its work. */
export function useVisualVisible(): boolean {
  const loading = use(VisualLoadingContext);
  return useInFront() && loading !== "hidden";
}

/** Null outside a sheet, where a visual always shows. */
export function useVisualFold(digestOnly = false) {
  const loading = use(VisualLoadingContext);
  const id = useId();
  const choiceAtom = typeof loading === "string" ? NO_CHOICE : loading.choice;
  const open = useAtomValue(choiceAtom) === id;
  const choose = useAtomSet(choiceAtom);
  return typeof loading === "string" || (digestOnly && !loading.digest)
    ? null
    : { open, toggle: () => choose(open ? null : id) };
}

/** Keeps the last value from while the visual was on the screen, so a hidden card keeps its height. */
export function useLastVisible<T>(visible: boolean, value: T): T {
  const [last, setLast] = useState(value);
  if (visible && !Object.is(last, value)) setLast(value);
  return visible ? value : last;
}
