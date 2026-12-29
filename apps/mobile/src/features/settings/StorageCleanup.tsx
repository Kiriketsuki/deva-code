import type { StorageCleanupSettings, WorktreeKeepWhen } from "@deva/contracts";
import { resolveWorktreeCleanup } from "@deva/shared/projectSettings";
import { useGT, useMessages } from "gt-react-native";
import { useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { Button } from "../../components/ui/Button";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { useStableCallback } from "../../lib/useStableCallback";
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

const protectionLevels = ["any-local-files", "uncommitted-changes", "tracked-changes"] as const;
function protectionText(mode: WorktreeKeepWhen, gt: ReturnType<typeof useGT>) {
  switch (mode) {
    case "any-local-files":
      return gt`Cleanup keeps worktrees with local files, including ignored files except node_modules.`;
    case "uncommitted-changes":
      return gt`Cleanup keeps worktrees with edits or untracked files. It can delete ignored files, including .env.`;
    case "tracked-changes":
      return gt`Cleanup keeps worktrees with tracked edits. It can delete untracked and ignored files, including .env.`;
  }
}

export function StorageCleanup(props: StorageFieldProps) {
  const gt = useGT();
  const {
    settings,
    environment: { capabilities },
  } = props.target.serverConfig;
  const [open, setOpen] = useState<boolean | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const m = useMessages();
  const targets = resolveMobileSettingsTargets([props.target], null);
  const rules = { ...settings.storageCleanup, ...resolveWorktreeCleanup(settings, null) };
  const environment = props.target.label;
  const override =
    settings.worktreeCleanup != null && !managedSettingReason(targets, ["worktreeCleanup"], m);
  const worktrees = [
    rules.worktreeOnDelete,
    rules.worktreeOnMerge,
    rules.worktreeUnchanged,
    rules.worktreeAfterDays !== null,
    capabilities.settledWorktreeCleanup && rules.worktreeSettledAfterDays !== null,
  ].filter(Boolean).length;
  const count =
    worktrees +
    Number(rules.browserArtifactsAfterDays !== null) +
    Number(rules.logsAfterDays !== null);
  const summary = count ? gt`${{ count }} on` : gt`Off`;
  const row = (field: Field, title: string, help: string) => (
    <CleanupRow
      key={field}
      {...props}
      readOnly={props.readOnly || (override && field.startsWith("worktree"))}
      field={field}
      keep={rules.worktreeKeepWhen}
      active={worktrees > 0}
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
  return (
    <View className="border-t border-border">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Cleanup on ${{ environment }}`}
        accessibilityValue={{ text: summary }}
        accessibilityState={{ expanded: !!open }}
        onPress={() => setOpen(!open)}
        className="min-h-11 flex-row items-center gap-2 pt-2"
      >
        <Text className="flex-1 text-base font-t3-medium text-foreground">{gt`Cleanup`}</Text>
        <Text className="text-sm text-foreground-muted">{summary}</Text>
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName="accent-chevron"
        />
      </Pressable>
      {!props.connected ? (
        <Text className="text-sm text-foreground-muted">{gt`Last known cleanup settings may be out of date.`}</Text>
      ) : null}
      {open !== null ? (
        <View className={open ? "gap-1" : "hidden"}>
          {capabilities.storageCleanupRun ? (
            <>
              {override ? (
                <Text className="text-sm text-foreground-muted">{gt`Another setting on this computer controls these rules. Change them on the web.`}</Text>
              ) : null}
              <Text className="text-sm text-foreground-muted">
                {gt`Saving a rule can start cleanup immediately. The server keeps branches and thread history.`}{" "}
                {protectionText(rules.worktreeKeepWhen, gt)}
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
                accessibilityLabel={gt`Advanced on ${{ environment }}`}
                accessibilityState={{ expanded: advanced }}
                onPress={() => setAdvanced(!advanced)}
                className="min-h-11 flex-row items-center justify-between"
              >
                <Text className="font-t3-medium text-primary-text">{gt`Advanced`}</Text>
                <SymbolView
                  name={advanced ? "chevron.down" : "chevron.right"}
                  size={14}
                  tintColorClassName="accent-chevron"
                />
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
                  gt`Remove worktrees with no commits beyond the default branch after their threads settle or enter the archive.`,
                )}
                {row("worktreeKeepWhen", gt`Keep worktrees with local changes`, "")}
              </View>
            </>
          ) : (
            <Text className="text-sm text-foreground-muted">{gt`Update Deva Code on ${{ environment }} to change worktree cleanup rules.`}</Text>
          )}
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
      ) : null}
    </View>
  );
}

function CleanupRow({
  target,
  connected,
  readOnly,
  field,
  keep,
  active,
  value,
  title,
  help,
  managed,
}: StorageFieldProps & {
  readonly managed: string | undefined;
  readonly field: Field;
  readonly keep: WorktreeKeepWhen;
  readonly active: boolean;
  readonly value: Value;
  readonly title: string;
  readonly help: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, label: environment } = target;
  const [edit, setEdit] = useState(IDLE_LOCATION_EDIT);
  const [details, setDetails] = useState<boolean | null>(null);
  const [suggested, setSuggested] = useState(false);
  const [protectionChanged, setProtectionChanged] = useState(false);
  if (suggested && value !== null) setSuggested(false);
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
  const editing = !managed && !readOnly && (draft !== null || suggested);
  const on = age ? value !== null || editing : value === true;
  const expanded = details ?? on;
  const text = draft ?? (suggested ? "8" : saved);
  const minimum = field === "worktreeSettledAfterDays" ? 0 : 1;
  const days = Number(text);
  const validAge = (input: string) =>
    /^\d+$/.test(input) && Number(input) >= minimum && Number(input) <= 3650;
  const valid = validAge(text);
  const error = gt`Enter a whole number from ${{ minimum }} to 3650.`;
  const label = gt`${{ title }} on ${{ environment }}`;
  const question = useRef<symbol | null>(null);
  const confirm = useStableCallback((next: Value, before: Value, protection: WorktreeKeepWhen) => {
    if (protection !== keep) setProtectionChanged(true);
    else if (value === before) void save(next);
  });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- invalidate the native dialog callback when its computer leaves the page
  useLayoutEffect(
    () => () => {
      question.current = null;
    },
    [],
  );
  const choose = (next: Value, name = title) => {
    if (disabled || next === value || question.current !== null) return;
    setProtectionChanged(false);
    const activating =
      next === true || (typeof next === "number" && value === null && field.startsWith("worktree"));
    const weakening =
      typeof next === "string" &&
      active &&
      protectionLevels.indexOf(next) > protectionLevels.indexOf(keep);
    if (!activating && !weakening) {
      void save(next);
      return;
    }
    const id = Symbol();
    question.current = id;
    const warning = protectionText(typeof next === "string" ? next : keep, gt);
    Dialog.confirm({
      title:
        typeof next !== "number"
          ? gt`${{ name }} on ${{ environment }}`
          : next === 1
            ? gt`${{ label }} (1 day)`
            : gt`${{ label }} (${{ days: next }} days)`,
      message: gt`Cleanup can start immediately. ${{ warning }}`,
      confirmText: gt`Turn on`,
      destructive: true,
      onCancel: () => {
        if (question.current === id) question.current = null;
      },
      onConfirm: () => {
        if (question.current !== id) return;
        question.current = null;
        confirm(next, value, keep);
      },
    });
  };
  const toggle = (enabled: boolean) => {
    if (disabled) return;
    setDetails(null);
    if (!age) choose(enabled);
    else if (value !== null) choose(null);
    else {
      setSuggested(enabled);
      setProtectionChanged(false);
      setEdit(IDLE_LOCATION_EDIT);
    }
  };
  const status = protectionChanged
    ? gt`File protection changed. Check it and try again.`
    : attempt?.state === "failed"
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
  const choice = (key: WorktreeKeepWhen, name: string) => (
    <ListChoiceRow
      label={name}
      accessibilityLabel={gt`${{ name }} on ${{ environment }}`}
      description={protectionText(key, gt)}
      selected={key === value}
      disabled={disabled}
      onPress={() => choose(key, name)}
    />
  );
  return (
    <View className="gap-1">
      {typeof value === "string" ? (
        <View accessibilityRole="radiogroup" className="gap-1 py-2">
          <Text className="font-t3-medium text-foreground">{title}</Text>
          {choice("any-local-files", gt`Any local files`)}
          {choice("uncommitted-changes", gt`Uncommitted changes`)}
          {choice("tracked-changes", gt`Edited tracked files`)}
        </View>
      ) : (
        <View className="min-h-11 flex-row items-center gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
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
      {age && on && !managed && !readOnly ? (
        <>
          <View className="flex-row flex-wrap items-center gap-2 py-1">
            <AppTextInput
              accessibilityLabel={gt`${{ label }} in days`}
              keyboardType="number-pad"
              editable={!disabled}
              value={text}
              onChangeText={(next) => {
                if (valid && !validAge(next)) AccessibilityInfo.announceForAccessibility(error);
                setSuggested(false);
                setProtectionChanged(false);
                setEdit({ draft: next, attempt: null });
              }}
              className="min-h-11 min-w-16 rounded-xl bg-subtle px-3 text-base text-foreground"
            />
            <Text className="text-sm text-foreground-muted">{gt`days`}</Text>
            <Button
              label={gt`Save`}
              accessibilityLabel={gt`Save ${{ label }}`}
              size="compact"
              tone="primary"
              disabled={disabled || !valid || days === value}
              onPress={() => valid && choose(days)}
            />
          </View>
          {!valid ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
          {editing ? (
            <Text className="text-sm text-foreground-muted">
              {value === null ? gt`Off until you save.` : gt`Current value in days: ${{ saved }}`}
            </Text>
          ) : null}
        </>
      ) : null}
      {readOnly && !managed && typeof value === "number" ? (
        <Text className="text-sm text-foreground-muted">
          {value === 1 ? gt`1 day` : gt`${{ days: value }} days`}
        </Text>
      ) : null}
      {managed ? (
        <Text className="text-sm text-foreground-muted">
          {typeof value === "number"
            ? value === 1
              ? gt`1 day. ${{ managed }}`
              : gt`${{ days: value }} days. ${{ managed }}`
            : managed}
        </Text>
      ) : null}
      {connected && status ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-foreground">
          {status}
        </Text>
      ) : null}
    </View>
  );
}
