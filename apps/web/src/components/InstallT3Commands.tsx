import { T } from "gt-react";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

const RELEASES_URL = "https://github.com/Kiriketsuki/deva-code/releases";

/**
 * Setup steps for another computer: install `deva`, then run `command`.
 */
export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <p className="text-xs text-muted-foreground">
        <T>
          Install <code className="font-mono">deva</code> from{" "}
          <a className="underline" href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
            GitHub Releases
          </a>{" "}
          or your built workspace, then run:
        </T>
      </p>
      <CommandBlock command={command} />
      <p className="text-xs text-muted-foreground">
        <T>
          Skip the install if you already have <code className="font-mono">deva</code>. If{" "}
          <code className="font-mono">deva</code> is not found after installing, add its bin folder
          to your PATH.
        </T>
      </p>
    </div>
  );
}
