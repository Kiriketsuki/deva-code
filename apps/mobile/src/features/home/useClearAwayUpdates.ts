import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { useStableCallback } from "../../lib/useStableCallback";
import { away, pendingDigestsAtom } from "../../state/awayNotifications";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { clearAwayUpdates } from "./clear-away-updates";

export function useClearAwayUpdates() {
  const m = useMessages();
  const digests = useAtomValue(pendingDigestsAtom);
  const ack = useAtomCommand(away.ack);
  const visit = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markUnread = useAtomCommand(threadEnvironment.markUnread, { reportFailure: false });
  return useStableCallback((threads: ReadonlyArray<EnvironmentThreadShell>) =>
    clearAwayUpdates({ visit, markUnread, alert: Dialog.alert, m, ack }, threads, digests),
  );
}
