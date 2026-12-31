import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ModelSelection,
  type ThreadId,
} from "@deva/contracts";

import { scopedThreadKey } from "../lib/scopedEntities";
import * as Dialog from "../components/ui/Dialog";
import { type M, msg } from "gt-react-native";
import { appAtomRegistry } from "./atom-registry";
import { activeComposerDraftKey, getQueuedRunEdit, isQueuedRunEditSaving } from "./queued-run-edit";
import { readEnvironmentScope } from "./session";
import { environmentThreadShells, threadEnvironment } from "./threads";
import { updateComposerDraftSettings } from "./use-composer-drafts";

/** Sets an existing thread's pick on the thread, so any next turn runs on it. */
export function selectThreadModel(
  ref: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly draftKey?: string;
  },
  modelSelection: ModelSelection,
  m: M,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  const draftKey = activeComposerDraftKey(
    threadKey,
    ref.draftKey ?? threadKey,
    getQueuedRunEdit(threadKey),
  );
  if (draftKey !== threadKey && isQueuedRunEditSaving(threadKey)) return;
  updateComposerDraftSettings(draftKey, { modelSelection });
  if (draftKey !== threadKey) return;
  const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  if (!thread || !readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)) {
    return;
  }
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setModelSelection,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, modelSelection } },
    { label: "change model", reportFailure: true, reportDefect: true },
  ).then((result) => {
    // Only live shell reconciliation can distinguish a confirmed pick from an optimistic one.
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        m(msg("Could not apply model selection")),
        m(
          msg`This model pick was not saved. ${{ detail: errorDisplayMessage(error, m) ?? m(msg("Try again.")) }}`,
        ),
      );
    }
  });
}
