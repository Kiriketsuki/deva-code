import { MERGE_OVERRIDE_COPY } from "@deva/client-runtime/state/thread-governance";
import { useMessages } from "gt-react";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

/**
 * The one sign that the message in the composer permits a merge. Render it only while it does.
 * Without `onTurnOff` it reports a permission that is already sent and cannot change.
 */
export function ComposerMergeChip(props: { readonly onTurnOff?: () => void }) {
  const m = useMessages();
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 px-3 pb-2"
      // A focused chip button must not expand the collapsed phone composer under the pointer.
      data-chat-composer-collapsed-controls="true"
    >
      <Badge size="control" variant="warning" role="status">
        <PullRequestGlyph.merged aria-hidden />
        {m(MERGE_OVERRIDE_COPY.armed)}
      </Badge>
      {props.onTurnOff ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label={m(MERGE_OVERRIDE_COPY.turnOffLabel)}
          onPointerDown={(event) => event.preventDefault()}
          onClick={props.onTurnOff}
        >
          {m(MERGE_OVERRIDE_COPY.turnOff)}
        </Button>
      ) : null}
    </div>
  );
}
