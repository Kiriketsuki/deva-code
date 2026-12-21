import type { ReactNode } from "react";

import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function SidebarUtilityItem({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    // A 1.5rem basis decides where the row wraps, so the items shrink to fit one row before
    // the row wraps. Each item then grows back to its full 2rem when there is room.
    <SidebarMenuItem className="max-w-8 min-w-6 shrink grow basis-6">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">
            {icon}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}
