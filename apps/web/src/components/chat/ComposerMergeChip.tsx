import { MERGE_OVERRIDE_COPY } from "@deva/client-runtime/state/thread-governance";
import { useMessages } from "gt-react";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

/** The one sign that the next message permits a merge. Render it only while the switch is on. */
export function ComposerMergeChip(props: { readonly onTurnOff: () => void }) {
  const m = useMessages();
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2">
      <Badge size="control" variant="warning" role="status">
        <PullRequestGlyph.merged aria-hidden />
        {m(MERGE_OVERRIDE_COPY.armed)}
      </Badge>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-label={m(MERGE_OVERRIDE_COPY.turnOffLabel)}
        onClick={props.onTurnOff}
      >
        {m(MERGE_OVERRIDE_COPY.turnOff)}
      </Button>
    </div>
  );
}
