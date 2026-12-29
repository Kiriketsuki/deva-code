import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
} from "@deva/client-runtime/state/runtime";
import { isManagedSettingPath } from "@deva/contracts";
import { satisfiesSemverRange } from "@deva/shared/semver";
import { useAtomValue } from "@effect/atom-react";
import * as Equal from "effect/Equal";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

export function ProviderUpdates({ permitted }: { readonly permitted: ReadonlySet<string> }) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const { selectedIds } = useSettingsEnvironmentFilter();
  const shown = environments.filter(
    (e) => selectedIds === null || selectedIds.has(e.environmentId),
  );
  if (!shown.length) return null;
  return (
    <SettingsSection
      title={gt`Automatically update provider CLIs`}
      footer={gt`Install newer provider CLIs when no agent is working. Requires provider update checks. Skips pinned and manually installed CLIs.`}
    >
      {shown.map((environment, index) => (
        <View
          key={environment.environmentId}
          className={index ? "border-t border-border-subtle" : undefined}
        >
          <UpdateRow
            environment={environment}
            permitted={permitted.has(environment.environmentId)}
          />
        </View>
      ))}
    </SettingsSection>
  );
}

type Save = {
  readonly value: boolean;
  readonly status: "saving" | "sent" | "unknown" | "failed";
  readonly error?: string;
  readonly matched?: boolean;
};

function UpdateRow({
  environment,
  permitted,
}: {
  readonly environment: EnvironmentPresentation;
  readonly permitted: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, label, connection, serverConfig } = environment;
  const allowed = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const initial = useAtomValue(environmentSession.initialConfigValueAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [previous, setPrevious] = useState<typeof serverConfig>(null);
  const [asking, setAsking] = useState(false);
  const [save, setSave] = useState<Save | null>(null);
  const pending = useRef(false);
  const connected = connection.phase === "connected";
  if (!connected && previous !== serverConfig) setPrevious(serverConfig);
  const settings = serverConfig?.settings;
  const value = settings?.autoUpdateProviders;
  const policy = serverConfig?.managedPolicy;
  const ready =
    connected &&
    serverConfig !== null &&
    (previous !== serverConfig ||
      (initial &&
        initial.settings.autoUpdateProviders === value &&
        Equal.equals(initial.managedPolicy, policy)));
  // Older servers decode the missing switch as false. The first release with it was 0.1.17.
  const blocked = !connected
    ? gt`Reconnect to change this setting.`
    : !ready
      ? gt`Loading settings…`
      : !satisfiesSemverRange(serverConfig.environment.serverVersion, ">=0.1.17")
        ? gt`Update this computer to manage automatic provider updates.`
        : policy && isManagedSettingPath(policy, "autoUpdateProviders")
          ? gt`Managed by ${{ organization: policy.organization }}.`
          : !allowed || !permitted
            ? gt`This connection cannot change provider settings.`
            : null;
  if (asking && (blocked || value)) setAsking(false);
  const matches = Boolean(ready && save && value === save.value);
  const busy = save?.status === "saving";
  if (matches && (save?.status === "sent" || save?.status === "unknown") && !save.matched)
    setSave({ ...save, matched: true });
  if (save?.matched && ready && !matches) setSave(null);
  const status = busy
    ? gt`Saving…`
    : save?.status === "sent"
      ? matches
        ? gt({ context: "status, the setting is saved" })`Saved`
        : gt`Waiting for the computer to show the new value…`
      : save?.status === "unknown"
        ? matches
          ? gt`No reply. The computer’s settings match your changes.`
          : gt`No answer. Check the current value before you save again.`
        : save?.error;
  async function submit(next: boolean) {
    if (pending.current || blocked || busy || value === next || (next && !asking)) return;
    pending.current = true;
    setAsking(false);
    setSave({ value: next, status: "saving" });
    const result = await update({ environmentId, input: { patch: { autoUpdateProviders: next } } });
    pending.current = false;
    if (result._tag === "Success") setSave({ value: next, status: "sent" });
    else if (isAtomCommandInterrupted(result) || isAtomCommandOutcomeUnknown(result))
      setSave({ value: next, status: "unknown" });
    else setSave({ value: next, status: "failed", error: atomCommandFailureMessage(result, m) });
  }
  return (
    <>
      <SettingsSwitchRow
        label={label}
        icon="arrow.clockwise"
        accessibilityLabel={gt`Automatically update provider CLIs on ${{ environment: label }}`}
        value={value ?? false}
        disabled={Boolean(blocked || busy || asking)}
        subtitle={
          blocked ??
          (settings?.enableProviderUpdateChecks === false
            ? gt`Update checks are off in Maintenance.`
            : undefined)
        }
        onValueChange={(next) => {
          if (blocked || busy || asking || next === value) return;
          if (next) {
            setSave(null);
            setAsking(true);
          } else void submit(false);
        }}
      />
      {asking ? (
        <View className="gap-3 px-4 pb-4">
          <Text className="text-sm text-foreground">{gt`Allow ${{ environment: label }} to install provider updates automatically?`}</Text>
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button label={gt`Cancel`} onPress={() => setAsking(false)} />
            <Button label={gt`Turn on`} tone="primary" onPress={() => void submit(true)} />
          </View>
        </View>
      ) : null}
      {!blocked && status ? (
        <Text accessibilityLiveRegion="polite" className="px-4 pb-3 text-sm text-foreground-muted">
          {status}
        </Text>
      ) : null}
    </>
  );
}
