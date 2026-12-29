import { flushSync } from "react-dom";
import {
  cloneElement,
  useState,
  type ComponentPropsWithRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { Menu, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function SidebarActionMenu({
  button,
  label,
  wrapperClassName,
  open,
  onOpenChange,
  children,
}: {
  button: ReactElement<ComponentPropsWithRef<"button">>;
  wrapperClassName?: string;
  label?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  // Keep the action in the tab order and accessibility tree. Only the first interaction
  // needs a menu store, floating tree, focus guards and document listeners.
  const [ready, setReady] = useState<"focus" | "pointer" | null>(null);
  if (open && !ready) setReady("pointer");
  if (!ready && !open) {
    const action = cloneElement(button, {
      "aria-haspopup": "menu",
      "aria-expanded": false,
      onPointerEnter: (event) => {
        // Replace the button before pointerdown. A swap between press and release loses the click.
        if (event.pointerType === "mouse" && event.buttons === 0)
          flushSync(() => setReady("pointer"));
      },
      onFocus: (event) => {
        if (event.currentTarget.matches(":focus-visible")) setReady("focus");
      },
      onClick: (event) => {
        // A touch or assistive click can arrive without a hover or keyboard focus.
        event.stopPropagation();
        onOpenChange(true);
      },
    });
    return wrapperClassName ? <span className={wrapperClassName}>{action}</span> : action;
  }
  const trigger = <MenuTrigger render={button} autoFocus={ready === "focus"} />;
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      {wrapperClassName ? (
        <span className={wrapperClassName}>{trigger}</span>
      ) : (
        <SharedTooltipTrigger render={trigger} label={label} />
      )}
      {children}
    </Menu>
  );
}
