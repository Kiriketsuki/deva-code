import { computePromptLineDiff } from "@deva/client-runtime/state/thread-governance";
import { T } from "gt-react";

import { cn } from "~/lib/utils";

export interface PromptLineDiffProps {
  readonly before: string;
  readonly after: string;
  readonly className?: string | undefined;
}

/** A line diff of two role prompts. The prompt text is agent-facing, so it stays verbatim. */
export function PromptLineDiff({ before, after, className }: PromptLineDiffProps) {
  const lines = computePromptLineDiff(before, after);
  const changed = lines.some((line) => line.kind !== "same");
  return (
    <div
      data-prompt-line-diff
      className={cn(
        "overflow-x-auto rounded-lg border border-border/70 bg-muted/20 p-2 font-mono text-xs leading-relaxed",
        className,
      )}
    >
      {!changed ? (
        <p className="px-1 text-muted-foreground">
          <T>No differences.</T>
        </p>
      ) : (
        lines.map((line, index) => (
          <div
            // Diff lines have no identity beyond their position in this render.
            // oxlint-disable-next-line react/no-array-index-key -- positional diff rows
            key={index}
            data-diff-kind={line.kind}
            className={cn(
              "whitespace-pre-wrap px-1",
              line.kind === "added" && "bg-success/8 text-success-foreground",
              line.kind === "removed" &&
                "bg-destructive/8 text-destructive-foreground line-through",
              line.kind === "same" && "text-muted-foreground",
            )}
          >
            {line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  "}
            {line.text}
          </div>
        ))
      )}
    </div>
  );
}
