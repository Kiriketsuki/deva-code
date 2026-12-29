import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { constitutionTuneOffer } from "@deva/client-runtime/state/constitution-proposal";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import {
  ThreadConstitutionValidationError,
  type ScopedThreadRef,
  type ThreadId,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { BotIcon } from "lucide-react";
import { use, useState } from "react";

import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import type { serverEnvironment as defaultServerEnvironment } from "~/state/server";
import type { threadConstitutionEnvironment } from "~/state/threadConstitution";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

const isValidationError = Schema.is(ThreadConstitutionValidationError);

/** Starts the helper thread for the Constitution of a thread, or opens the open one. */
export function TuneWithAgent({
  environmentId,
  threadId,
  constitutionEnvironment,
  serverEnvironment,
  onOpenHelper,
}: ScopedThreadRef & {
  readonly constitutionEnvironment: typeof threadConstitutionEnvironment;
  readonly serverEnvironment: Pick<typeof defaultServerEnvironment, "configValueAtom">;
  readonly onOpenHelper: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { global } = use(CoordinatorQueuesRuntimeContext);
  const [starting, setStarting] = useState(false);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const connected = useAtomValue(global.connectedAtom(environmentId));
  const allowed = useAtomValue(constitutionEnvironment.answerer.permissionAtom(environmentId));
  const run = useAtomCommand(constitutionEnvironment.answerer, { reportFailure: false });
  const offer = useAtomValue(environmentThreadShells.quietThreadShellsAtom, (all) => {
    const threads = all.filter((thread) => thread.environmentId === environmentId);
    return constitutionTuneOffer(threads.find(({ id }) => id === threadId) ?? null, threads);
  });
  const supported = config?.environment.capabilities.constitutionTune === true;
  if (!supported || !connected || !allowed || offer === null) return null;

  const start = async () => {
    setStarting(true);
    // The server gives the open helper, so a second click or a lost reply never makes two.
    const result = await run({ environmentId, input: { threadId, action: "tune" } });
    setStarting(false);
    if (result._tag === "Success") return onOpenHelper(result.value.threadId);
    const unknown = isAtomCommandOutcomeUnknown(result);
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: unknown ? "warning" : "error",
      title: unknown ? gt`Connection lost` : gt`Could not open the helper`,
      description: unknown
        ? gt`The helper can be there already. Click the button again after the app reconnects.`
        : isValidationError(error)
          ? error.reason
          : errorDisplayMessage(error, messages),
    });
  };

  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button size="sm" disabled={offer === "closed" || starting} onClick={() => void start()}>
        {starting ? <Spinner /> : <BotIcon aria-hidden />}
        {offer === "open" ? <T>Open the helper thread</T> : <T>Tune with an agent</T>}
      </Button>
      {offer === "closed" ? (
        <p className="text-xs text-muted-foreground">
          <T>This thread is closed. Open it again to tune it with an agent.</T>
        </p>
      ) : null}
    </div>
  );
}
