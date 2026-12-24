import { errorDisplayMessage, errorI18nMessage } from "@deva/client-runtime/errors";
import { useMessages, useGT } from "gt-react-native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import {
  maskEnvironmentSecrets,
  providerInstanceFieldsDropped,
} from "@deva/client-runtime/provider-environment";
import {
  EnvironmentAuthorizationError,
  type ProviderInstanceMutation,
  ServerSettingsError,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import { useRef, useState } from "react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { SettingsTarget } from "./settings-environment-filter";

const isSettingsRefusal = Schema.is(
  Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
);

export function useProviderInstanceMutation(environment: SettingsTarget, provider = "Claude") {
  const m = useMessages();
  const gt = useGT();
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(providerInstanceMutation: ProviderInstanceMutation) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const result = await mutate({
      environmentId: environment.environmentId,
      input: { patch: {}, providerInstanceMutation },
    });
    pendingRef.current = false;
    setPending(false);
    if (result._tag === "Success") {
      if (
        providerInstanceMutation.operation === "remove" ||
        !providerInstanceFieldsDropped(
          providerInstanceMutation.instance,
          result.value.providerInstances?.[providerInstanceMutation.instanceId],
        )
      )
        return true;
      setError(gt`This environment does not support this setting. Update Deva Code on it.`);
      return false;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      // Any other error, such as a failed decode, can quote the request and its secrets.
      const message =
        isSettingsRefusal(failure) || errorI18nMessage(failure) !== undefined
          ? errorDisplayMessage(failure, m)
          : null;
      const sent =
        providerInstanceMutation.operation === "remove"
          ? []
          : (providerInstanceMutation.instance.environment ?? []);
      setError(
        message === null
          ? gt`Could not save the ${{ provider }} account.`
          : maskEnvironmentSecrets(sent, message),
      );
    }
    return false;
  }
  return { run, pending, error, setError };
}
