import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
} from "@deva/client-runtime/state/runtime";
import {
  isManagedSettingPath,
  type EnvironmentId,
  type ServerConfig,
  type ServerSettingsPatch,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Equal from "effect/Equal";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export interface Computer {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly config: ServerConfig | null;
}

interface Save<T> {
  readonly value: T;
  readonly replacesSecret: boolean;
  readonly status: "saving" | "sent" | "unknown" | "failed" | "saved" | "matched";
}

// Keep the live value separate from the request. Either the reply or the settings can arrive first.
export function useComputerSetting<T>(
  computer: Computer,
  paths: readonly string[],
  value: T,
  denial: string | undefined,
) {
  const gt = useGT();
  const { environmentId, connected, config } = computer;
  const allowed = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const initial = useAtomValue(environmentSession.initialConfigValueAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
    reportDefect: false,
  });
  const [previous, setPrevious] = useState<ServerConfig | null>(null);
  const [save, setSave] = useState<Save<T> | null>(null);
  const pending = useRef(false);
  if (!connected && previous !== config) setPrevious(config);
  const policy = config?.managedPolicy;
  const ready =
    connected &&
    config !== null &&
    (previous !== config ||
      (initial &&
        Equal.equals(initial.settings, config.settings) &&
        Equal.equals(initial.managedPolicy, policy)));
  const blocked = !connected
    ? gt`Reconnect to change this setting.`
    : !ready
      ? gt`Loading settings…`
      : policy && paths.some((path) => isManagedSettingPath(policy, path))
        ? gt`Managed by ${{ organization: policy.organization }}.`
        : (denial ?? (!allowed ? gt`This connection cannot change settings.` : null));
  const matches = ready && save && Equal.equals(save.value, value);
  if (matches && (save.status === "sent" || (!save.replacesSecret && save.status === "unknown")))
    setSave({ ...save, status: save.status === "sent" ? "saved" : "matched" });
  if (ready && !matches && (save?.status === "saved" || save?.status === "matched")) setSave(null);
  const busy = save?.status === "saving";
  const status =
    blocked ??
    (busy
      ? gt`Saving…`
      : save?.status === "sent"
        ? gt`Waiting for the computer to show the new value…`
        : save?.status === "saved"
          ? save.replacesSecret
            ? gt`The computer accepted the key.`
            : gt({ context: "status, the setting is saved" })`Saved`
          : save?.status === "unknown"
            ? gt`No answer. Check the current value before you save again.`
            : save?.status === "matched"
              ? gt`No reply. The computer’s settings match your changes.`
              : save?.status === "failed"
                ? gt`Could not save this setting. Try again.`
                : null);
  async function submit(next: T, patch: ServerSettingsPatch, replacesSecret = false) {
    if (blocked || busy || pending.current || (!replacesSecret && Equal.equals(next, value)))
      return;
    pending.current = true;
    setSave({ value: next, replacesSecret, status: "saving" });
    const result = await update({ environmentId, input: { patch } });
    pending.current = false;
    // A replacement key has the same mask as its predecessor. A removed generator can no
    // longer accept it, even if the update command succeeded and the cached mask still matches.
    const missingGenerator =
      replacesSecret &&
      result._tag === "Success" &&
      Object.keys(patch.textGenerators ?? {}).some(
        (id) => !Object.hasOwn(result.value.textGenerators, id),
      );
    setSave({
      value: next,
      replacesSecret,
      status:
        result._tag === "Success"
          ? missingGenerator
            ? "failed"
            : "sent"
          : isAtomCommandInterrupted(result) || isAtomCommandOutcomeUnknown(result)
            ? "unknown"
            : "failed",
    });
  }
  return { disabled: blocked !== null || busy, status, submit };
}
