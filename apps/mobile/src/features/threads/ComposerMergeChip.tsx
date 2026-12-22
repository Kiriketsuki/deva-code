import {
  MERGE_OVERRIDE_COPY,
  mergeOverrideArmed,
} from "@deva/client-runtime/state/thread-governance";
import { useAtom } from "@effect/atom-react";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { Chip } from "../../components/ui/Chip";
import { PillAction } from "../../components/ui/PillAction";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";

/**
 * The one sign that the message in the composer permits a merge, and nothing otherwise. A queued
 * message keeps the permission it was sent with, so its edit shows that one without an action.
 */
export function ComposerMergeChip(props: {
  readonly threadKey: string;
  readonly editedMessage: { readonly allowsMerge: boolean } | null;
}) {
  const m = useMessages();
  const [armed, setArmed] = useAtom(mergeOverrideArmed(props.threadKey));
  if (!(props.editedMessage?.allowsMerge ?? armed)) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      className="flex-row flex-wrap items-center gap-x-1.5 px-2 pt-1.5"
    >
      <Chip
        strong
        size="small"
        icon={PullRequestGlyph.merged}
        label={m(MERGE_OVERRIDE_COPY.armed)}
      />
      {props.editedMessage === null ? (
        <PillAction
          label={m(MERGE_OVERRIDE_COPY.turnOff)}
          accessibilityLabel={m(MERGE_OVERRIDE_COPY.turnOffLabel)}
          onPress={() => setArmed(false)}
        />
      ) : null}
    </View>
  );
}
