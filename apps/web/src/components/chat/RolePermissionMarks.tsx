import type { GovernanceAuthority } from "@deva/contracts";
import { useGT } from "gt-react";
import { CheckIcon, XIcon } from "lucide-react";

import { Badge } from "../ui/badge";

/** What a role may do. The drawer of a thread and the settings page show the same three marks. */
export function RolePermissionMarks({ authority }: { readonly authority: GovernanceAuthority }) {
  const gt = useGT();
  return (
    <span className="flex flex-wrap gap-1.5">
      {(
        [
          [gt`Write`, authority.canWrite],
          [gt`Merge`, authority.canMerge],
          [gt`Start threads`, authority.canSpawn],
        ] as const
      ).map(([label, allowed]) => (
        <Badge key={label} variant={allowed ? "success" : "outline"} data-allowed={allowed}>
          {allowed ? <CheckIcon aria-hidden /> : <XIcon aria-hidden />}
          <span>
            {label}
            <span className="sr-only">: {allowed ? gt`allowed` : gt`denied`}</span>
          </span>
        </Badge>
      ))}
    </span>
  );
}
