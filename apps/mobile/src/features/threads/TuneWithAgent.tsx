import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { constitutionTuneOffer } from "@deva/client-runtime/state/constitution-proposal";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { ThreadConstitutionValidationError, type ScopedThreadRef } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { queueConnectedAtom } from "../../state/coordinatorQueues";
import { serverEnvironment } from "../../state/server";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

const isValidationError = Schema.is(ThreadConstitutionValidationError);

/** Starts the helper thread for the Constitution of a thread, or opens the open one. */
export function TuneWithAgent({ environmentId, threadId }: ScopedThreadRef) {
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenLinkedThread();
  const [starting, setStarting] = useState(false);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const connected = useAtomValue(queueConnectedAtom(environmentId));
  const allowed = useAtomValue(
    threadConstitutionEnvironment.answerer.permissionAtom(environmentId),
  );
  const run = useAtomCommand(threadConstitutionEnvironment.answerer, { reportFailure: false });
  const offer = useAtomValue(environmentThreadShells.quietThreadShellsAtom, (all) => {
    const threads = all.filter((thread) => thread.environmentId === environmentId);
    return constitutionTuneOffer(threads.find(({ id }) => id === threadId) ?? null, threads);
  });
  const supported = config?.environment.capabilities.constitutionTune === true;
  if (!supported || !connected || !allowed || offer === null) return null;

  const start = async () => {
    setStarting(true);
    // The server gives the open helper, so a second tap or a lost reply never makes two.
    const result = await run({ environmentId, input: { threadId, action: "tune" } });
    setStarting(false);
    if (result._tag === "Success") {
      openThread({ environmentId, threadId: result.value.threadId });
      return;
    }
    if (isAtomCommandOutcomeUnknown(result)) {
      Dialog.alert(
        gt`Connection lost`,
        gt`The helper can be there already. Tap the button again after the app reconnects.`,
      );
      return;
    }
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not open the helper`,
      isValidationError(error) ? error.reason : (errorDisplayMessage(error, m) ?? undefined),
    );
  };

  const closed = offer === "closed";
  const label = offer === "open" ? gt`Open the helper thread` : gt`Tune with an agent`;
  return (
    <View className="gap-1.5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={gt`A separate thread helps you with the role prompt and the rules. Only you can save them.`}
        accessibilityState={{ disabled: closed || starting, busy: starting }}
        disabled={closed || starting}
        onPress={() => void start()}
        className="min-h-[52px] flex-row items-center gap-2.5 rounded-2xl border border-primary-text/40 bg-primary/20 px-4 py-3 active:opacity-70 disabled:opacity-50"
      >
        {starting ? (
          <AppActivityIndicator colorClassName="accent-foreground" />
        ) : (
          <SymbolView name="robot" size={18} tintColorClassName="accent-foreground" />
        )}
        <Text className="min-w-0 shrink font-t3-semibold">{label}</Text>
      </Pressable>
      {closed ? (
        <Text textRole="footnote" className="px-1 text-foreground-secondary">
          {gt`This thread is closed. Open it again to tune it with an agent.`}
        </Text>
      ) : null}
    </View>
  );
}
