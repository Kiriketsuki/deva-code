import { currentConstitutionProposal } from "@deva/client-runtime/state/constitution-proposal";
import type { ScopedThreadRef } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { coordinatorQueuesEnvironment } from "../../state/coordinatorQueues";
import { ConstitutionProposalCard } from "../queues/ConstitutionProposalCard";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

/** The last proposal of a helper thread. It stays after the decision and shows the result. */
export function ThreadConstitutionProposal({
  environmentId,
  threadId,
  maxHeight,
  onInputFocusChange,
  queues = coordinatorQueuesEnvironment,
}: ScopedThreadRef & {
  readonly maxHeight: number;
  readonly onInputFocusChange: (focused: boolean) => void;
  readonly queues?: typeof coordinatorQueuesEnvironment;
}) {
  const openThread = useOpenLinkedThread();
  const result = useAtomValue(
    queues.threadSnapshotAtom(environmentId, threadId, { includeResolved: true }),
  );
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const item = snapshot && currentConstitutionProposal(snapshot.needsYou, threadId);
  if (!item) return null;
  return (
    <ConstitutionProposalCard
      environmentId={environmentId}
      item={item}
      maxHeight={maxHeight}
      onInputFocusChange={onInputFocusChange}
      onOpenTarget={() =>
        openThread({ environmentId, threadId: item.constitutionProposal.targetThreadId })
      }
      queues={queues}
    />
  );
}
