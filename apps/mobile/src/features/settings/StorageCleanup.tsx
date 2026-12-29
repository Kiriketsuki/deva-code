import type { StorageCleanupSettings, WorktreeKeepWhen } from "@deva/contracts";
import { resolveWorktreeCleanup } from "@deva/shared/projectSettings";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { SettingsTarget } from "./settings-environment-filter";
import { managedSettingReason, resolveMobileSettingsTargets } from "./settings-scoped-server";
import { endSave, IDLE_LOCATION_EDIT, observeLocation, startSave } from "./worktree-location.logic";

type Field = keyof StorageCleanupSettings;
type Value = StorageCleanupSettings[Field];
export interface StorageFieldProps {
  readonly target: SettingsTarget;
  readonly connected: boolean;
  readonly readOnly: boolean;
}

export function StorageCleanup(props: StorageFieldProps) {
  const gt = useGT();
  const {
    settings,
    environment: { capabilities },
  } = props.target.serverConfig;
  const [advanced, setAdvanced] = useState(false);
  const m = useMessages();
  const targets = resolveMobileSettingsTargets([props.target], null);
  const rules = { ...settings.storageCleanup, ...resolveWorktreeCleanup(settings, null) };
  const row = (field: Field, title: string, help: string) => (
    <CleanupRow
      key={field}
      {...props}
      field={field}
      value={rules[field]}
      title={title}
      help={help}
      managed={managedSettingReason(
        targets,
        field.startsWith("worktree")
          ? ["worktreeCleanup", `storageCleanup.${field}`]
          : [`storageCleanup.${field}`],
        m,
      )}
    />
  );
  const protection =
    rules.worktreeKeepWhen === "any-local-files"
      ? gt`Cleanup keeps worktrees with local files, including ignored files except node_modules.`
      : rules.worktreeKeepWhen === "tracked-changes"
        ? gt`Cleanup keeps tracked edits but deletes untracked and ignored files, including .env.`
        : gt`Cleanup keeps edits and untracked files but deletes ignored files, including .env.`;
  return (
    <View className="gap-1 border-t border-border pt-3">
      <Text className="text-base font-t3-medium text-foreground">{gt`Cleanup`}</Text>
      {!props.connected ? (
        <Text className="text-sm text-foreground-muted">{gt`Last known cleanup settings may be out of date.`}</Text>
      ) : null}
      <Text className="text-sm text-foreground-muted">
        {gt`Saving a rule can start cleanup immediately. The server keeps branches and thread history.`}{" "}
        {protection}
      </Text>
      {row(
        "worktreeOnDelete",
        gt`Delete worktrees with deleted threads`,
        gt`Remove unused worktrees when you delete active or archived threads. The rule for local changes still applies.`,
      )}
      {row(
        "worktreeOnMerge",
        gt`Delete merged worktrees`,
        gt`Remove worktrees whose pull request is merged and whose commits are included in the default branch.`,
      )}
      {row(
        "worktreeAfterDays",
        gt`Delete inactive worktrees`,
        gt`Remove worktrees after their threads have been inactive for this many days.`,
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: advanced }}
        onPress={() => setAdvanced(!advanced)}
        className="min-h-11 flex-row items-center justify-between"
      >
        <Text className="font-t3-medium text-primary-text">{gt`Advanced`}</Text>
        <Text className="text-primary-text">{advanced ? "−" : "+"}</Text>
      </Pressable>
      <View className={advanced ? "gap-1" : "hidden"}>
        {capabilities.settledWorktreeCleanup === true
          ? row(
              "worktreeSettledAfterDays",
              gt`Delete settled worktrees`,
              gt`Remove worktrees this many days after their thread settles. Set 0 days to remove them at the next cleanup.`,
            )
          : null}
        {row(
          "worktreeUnchanged",
          gt`Delete unchanged worktrees`,
          gt`Remove worktrees with no commits beyond the default branch.`,
        )}
        {capabilities.storageCleanupRun === true
          ? row("worktreeKeepWhen", gt`Keep worktrees with local changes`, "")
          : null}
      </View>
      <Text className="border-t border-border pt-3 text-base font-t3-medium text-foreground">{gt`Artifacts and logs`}</Text>
      {row(
        "browserArtifactsAfterDays",
        gt`Delete old browser artifacts`,
        gt`Delete saved browser captures after this many days. Older capture links will no longer open.`,
      )}
      {row(
        "logsAfterDays",
        gt`Delete old rotated logs`,
        gt`Delete inactive rotated log files after this many days. Current logs are kept.`,
      )}
    </View>
  );
}

function CleanupRow({
  target,
  connected,
  readOnly,
  field,
  value,
  title,
  help,
  managed,
}: StorageFieldProps & {
  readonly managed: string | undefined;
  readonly field: Field;
  readonly value: Value;
  readonly title: string;
  readonly help: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, label: environment } = target;
  const [edit, setEdit] = useState(IDLE_LOCATION_EDIT);
  const [details, setDetails] = useState<boolean | null>(null);
  const { draft, attempt } = edit;
  const saved = String(value);
  // A settings event can beat the reply. Require both, even after a reconnect.
  if (connected && attempt?.state === "sent" && attempt.value === saved) {
    setEdit(observeLocation(edit, saved));
  }
  const busy = attempt?.state === "saving";
  const disabled = !connected || readOnly || managed !== undefined || busy;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const save = async (next: Value) => {
    if (disabled || value === next) return;
    setEdit(startSave(edit, saved, String(next)));
    const result = await updateSettings({
      environmentId,
      input: { patch: { storageCleanup: { [field]: next } } },
    });
    setEdit((current) => endSave(current, result, m));
  };
  const age = typeof value === "number" || value === null;
  const on = age ? value !== null || draft !== null : value === true;
  const expanded = details ?? on;
  const text = draft ?? saved;
  const minimum = field === "worktreeSettledAfterDays" ? 0 : 1;
  const days = Number(text);
  const valid = /^\d+$/.test(text) && days >= minimum && days <= 3650;
  const toggle = (enabled: boolean) => {
    if (disabled) return;
    setDetails(null);
    if (!age) void save(enabled);
    else if (enabled) setEdit({ draft: "8", attempt: null });
    else if (value === null) setEdit(IDLE_LOCATION_EDIT);
    else void save(null);
  };
  const status =
    attempt?.state === "failed"
      ? attempt.reason
      : attempt?.state === "unknown"
        ? gt`No answer from ${{ environment }}. Check the current value before you save again.`
        : attempt?.state === "confirmed" && saved === attempt.value
          ? gt({ context: "status, the setting is saved" })`Saved`
          : attempt?.state === "sent" && saved === attempt.before
            ? gt`Waiting for ${{ environment }} to show the new value…`
            : busy
              ? gt`Saving…`
              : null;
  const label = gt`${{ title }} on ${{ environment }}`;
  return (
    <View className="gap-1">
      {typeof value === "string" ? (
        <KeepWhen value={value} title={title} disabled={disabled} onChange={save} />
      ) : (
        <View className="min-h-11 flex-row items-center gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onPress={() => setDetails(!expanded)}
            className="min-h-11 flex-1 justify-center"
          >
            <Text className="text-foreground">
              {title} <Text className="text-foreground-muted">ⓘ</Text>
            </Text>
          </Pressable>
          <ThemedSwitch
            accessibilityLabel={label}
            accessibilityHint={help}
            disabled={disabled}
            value={on}
            onValueChange={toggle}
          />
        </View>
      )}
      {expanded && help ? <Text className="text-sm text-foreground-muted">{help}</Text> : null}
      {age && on ? (
        <>
          <View className="flex-row flex-wrap items-center gap-2 py-1">
            <AppTextInput
              accessibilityLabel={gt`${{ label }} in days`}
              keyboardType="number-pad"
              editable={!disabled}
              value={text}
              onChangeText={(next) => setEdit({ draft: next, attempt: null })}
              className="min-h-11 min-w-16 rounded-xl bg-subtle px-3 text-base text-foreground"
            />
            <Text className="text-sm text-foreground-muted">{gt`days`}</Text>
            {readOnly || managed ? null : (
              <Button
                label={gt`Save`}
                accessibilityLabel={gt`Save ${{ label }}`}
                size="compact"
                tone="primary"
                disabled={disabled || !valid || days === value}
                onPress={() => valid && void save(days)}
              />
            )}
          </View>
          {!valid ? (
            <Text
              accessibilityRole="alert"
              className="text-sm text-danger-foreground"
            >{gt`Enter a whole number from ${{ minimum }} to 3650.`}</Text>
          ) : null}
          {draft !== null ? (
            <Text className="text-sm text-foreground-muted">
              {value === null ? gt`Off until you save.` : gt`Current value in days: ${{ saved }}`}
            </Text>
          ) : null}
        </>
      ) : null}
      {managed ? <Text className="text-sm text-foreground-muted">{managed}</Text> : null}
      {connected && status ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-foreground">
          {status}
        </Text>
      ) : null}
    </View>
  );
}

function KeepWhen({
  value,
  title,
  disabled,
  onChange,
}: {
  readonly value: WorktreeKeepWhen;
  readonly title: string;
  readonly disabled: boolean;
  readonly onChange: (value: WorktreeKeepWhen) => void;
}) {
  const gt = useGT();
  const choice = (key: WorktreeKeepWhen, name: string, help: string) => (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: key === value, disabled }}
      disabled={disabled}
      className="min-h-11 gap-1 py-2"
      onPress={() => onChange(key)}
    >
      <Text className={key === value ? "font-t3-medium text-primary-text" : "text-foreground"}>
        {key === value ? "● " : "○ "}
        {name}
      </Text>
      <Text className="text-sm text-foreground-muted">{help}</Text>
    </Pressable>
  );
  return (
    <View accessibilityRole="radiogroup" className="py-2">
      <Text className="font-t3-medium text-foreground">{title}</Text>
      {choice(
        "any-local-files",
        gt`Any local files`,
        gt`Includes ignored files, except node_modules.`,
      )}
      {choice(
        "uncommitted-changes",
        gt`Uncommitted changes`,
        gt`Keeps edits and untracked files. Deletes ignored files, including .env.`,
      )}
      {choice(
        "tracked-changes",
        gt`Edited tracked files`,
        gt`Deletes untracked and ignored files, including .env.`,
      )}
    </View>
  );
}
