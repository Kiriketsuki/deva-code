import {
  AuthSettingsWriteScope,
  buildKiokuProviderMemoryPolicies,
  type EnvironmentId,
  type KiokuProviderDriverKind,
  type KiokuProviderEnforcementMode,
  type ServerSettingsPatch,
} from "@deva/contracts";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import { T, Var, msg, part, plural, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { memoryEnvironment } from "../../state/memory";
import { useEnvironmentQuery } from "../../state/query";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  managedSettingReason,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  uniformMobileSetting,
} from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("mobile-memory-settings:false"));

const PROVIDER_LABELS: Readonly<Record<KiokuProviderDriverKind, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  deepseekHarness: "DeepSeek Harness",
  acpRegistry: "ACP Registry",
  antigravity: "Antigravity",
};

const ENFORCEMENT_MODE_LABELS: Readonly<Record<KiokuProviderEnforcementMode, string | Msg>> = {
  "hard-enforced": msg({ context: "Kioku provider memory enforcement mode" })`Hard-enforced`,
  "mcp-controlled": msg({ context: "Kioku provider memory enforcement mode" })`MCP-controlled`,
  advisory: msg({ context: "Kioku provider memory enforcement mode" })`Advisory`,
};

export function SettingsMemoryScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const targets = resolveMobileSettingsTargets(selectedTargets, null);
  const writeSettings = useSettingsWriter();
  const [saving, setSaving] = useState(false);

  const primaryTarget = targets[0] ?? null;
  const canWriteSettings =
    targets.length > 0 &&
    targets.every((target) => writableEnvironments.has(target.environment.environmentId));

  const kiokuMemoryEnabled = uniformMobileSetting(targets, "kiokuMemoryEnabled") === true;
  const disableNativeProviderMemory =
    uniformMobileSetting(targets, "disableNativeProviderMemory") === true;
  const savedRepoDir = primaryTarget?.settings.kiokuRepoDir ?? "";
  const [prevSavedRepoDir, setPrevSavedRepoDir] = useState(savedRepoDir);
  const [repoDirDraft, setRepoDirDraft] = useState(savedRepoDir);

  if (prevSavedRepoDir !== savedRepoDir) {
    setPrevSavedRepoDir(savedRepoDir);
    setRepoDirDraft(savedRepoDir);
  }

  const write = async (patch: ServerSettingsPatch) => {
    if (saving || targets.length === 0) return;
    if (
      !targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    ) {
      return;
    }
    const writes = planMobileScopedSettingsPatch(targets, false, patch);
    if (writes.length === 0) return;
    setSaving(true);
    await writeSettings(targets, writes);
    setSaving(false);
  };

  if (primaryTarget === null) {
    return (
      <SettingsScreen title={gt`Memory`} menus={[environmentMenu]}>
        <View className="flex-1 justify-center px-6">
          <EmptyState
            variant="plain"
            title={gt`No connected environment`}
            detail={gt`Connect to an environment to configure Kioku Memory settings.`}
          />
        </View>
      </SettingsScreen>
    );
  }

  const disabledFor = (...keys: string[]) =>
    !canWriteSettings || saving || managedSettingReason(targets, keys, m) !== undefined;
  const trimmedDraft = repoDirDraft.trim();
  const canSaveRepoDir =
    !disabledFor("kiokuRepoDir") && trimmedDraft.length > 0 && trimmedDraft !== savedRepoDir;
  const canClearRepoDir =
    !disabledFor("kiokuRepoDir") && (savedRepoDir.length > 0 || repoDirDraft.length > 0);
  const policies = buildKiokuProviderMemoryPolicies({
    kiokuMemoryEnabled,
    disableNativeProviderMemory,
  });

  return (
    <SettingsScreen title={gt`Memory`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title={gt`Kioku Memory`}>
          <SettingsSwitchRow
            icon="brain"
            label={gt`Enable Kioku Memory`}
            subtitle={gt`Enable Deva Code's native Kioku memory store and Sirke loop tracking across agents.`}
            value={kiokuMemoryEnabled}
            disabled={disabledFor("kiokuMemoryEnabled")}
            onValueChange={(value) => {
              void write({ kiokuMemoryEnabled: value });
            }}
          />
          <View className="gap-2.5 border-t border-border/50 px-4 py-3">
            <View className="gap-0.5">
              <Text className="text-base font-t3-medium text-foreground">
                <T>Kioku repository directory</T>
              </Text>
              <Text className="text-sm text-foreground-muted">
                <T>Local path to your private Kioku git repository on this environment.</T>
              </Text>
            </View>
            <AppTextInput
              accessibilityLabel={gt`Kioku repository directory`}
              value={repoDirDraft}
              onChangeText={setRepoDirDraft}
              placeholder={gt`/path/to/kioku-memory`}
              editable={!disabledFor("kiokuRepoDir")}
              autoCapitalize="none"
              autoCorrect={false}
              className="min-h-10 rounded-xl px-3 py-2 text-base text-foreground"
            />
            <View className="flex-row items-center gap-2">
              <Button
                size="compact"
                tone="primary"
                label={gt`Save`}
                disabled={!canSaveRepoDir}
                onPress={() => {
                  void write({ kiokuRepoDir: trimmedDraft });
                }}
              />
              <Button
                size="compact"
                tone="secondary"
                label={gt`Clear`}
                disabled={!canClearRepoDir}
                onPress={() => {
                  setRepoDirDraft("");
                  if (savedRepoDir.length > 0) {
                    void write({ kiokuRepoDir: null });
                  }
                }}
              />
            </View>
          </View>
          <SettingsSwitchRow
            icon="slash.circle"
            label={gt`Use Kioku exclusively`}
            subtitle={gt`Suppress native provider auto-memory when Kioku Memory is enabled.`}
            value={disableNativeProviderMemory}
            disabled={!kiokuMemoryEnabled || disabledFor("disableNativeProviderMemory")}
            onValueChange={(value) => {
              void write({ disableNativeProviderMemory: value });
            }}
          />
        </SettingsSection>

        <SettingsSection title={gt`Provider memory enforcement`}>
          {policies.map((policy, index) => (
            <View
              key={policy.driverKind}
              className={
                index > 0 ? "gap-1.5 border-t border-border/50 px-4 py-3" : "gap-1.5 px-4 py-3"
              }
            >
              <View className="flex-row flex-wrap items-center gap-2">
                <Text className="text-base font-t3-medium text-foreground">
                  {PROVIDER_LABELS[policy.driverKind]}
                </Text>
                <Chip size="small" label={m(ENFORCEMENT_MODE_LABELS[policy.mode])} />
                <Chip
                  size="small"
                  selected={policy.active}
                  label={
                    policy.active
                      ? gt({ context: "provider memory enforcement status" })`Active`
                      : gt({ context: "provider memory enforcement status" })`Inactive`
                  }
                />
              </View>
              <Text className="text-xs text-foreground-muted" selectable>
                {policy.mechanism}
              </Text>
            </View>
          ))}
        </SettingsSection>

        <MobileKiokuGitSyncSection
          environmentId={primaryTarget.environment.environmentId}
          environmentLabel={primaryTarget.environment.label}
        />
      </ScrollView>
    </SettingsScreen>
  );
}

function MobileKiokuGitSyncSection({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const [syncing, setSyncing] = useState(false);

  const gitStatusQuery = useEnvironmentQuery(
    memoryEnvironment.memoryGitStatus({ environmentId, input: {} }),
  );
  const canSync = useAtomValue(
    environmentId ? memoryEnvironment.memoryGitSync.permissionAtom(environmentId) : FALSE_ATOM,
  );
  const syncMemory = useAtomCommand(memoryEnvironment.memoryGitSync, { reportFailure: false });

  const gitStatus = gitStatusQuery.data;
  const syncAllowed = canSync && !syncing && gitStatus?.configured === true && gitStatus.isGitRepo;

  const handleSync = async () => {
    if (!syncAllowed) return;
    setSyncing(true);
    const result = await syncMemory({
      environmentId,
      input: { push: true },
    });
    setSyncing(false);

    if (result._tag === "Success") {
      const value = result.value;
      const summary = value.pushed
        ? gt`Committed and pushed Kioku memory changes.`
        : value.committed
          ? gt`Committed Kioku memory changes locally.`
          : value.pulled
            ? gt`Pulled latest Kioku memory changes.`
            : gt`Kioku memory repository is already up to date.`;
      Dialog.alert(gt`Kioku sync complete`, summary);
      return;
    }

    const squashed = Cause.squash(result.cause);
    const message =
      (squashed instanceof Error ? errorDisplayMessage(squashed, m) : null) ??
      gt`Could not sync the Kioku repository.`;
    Dialog.alert(gt`Kioku sync failed`, message);
  };

  return (
    <SettingsSection title={gt`Git sync`}>
      <View className="gap-3 px-4 py-3">
        <View className="gap-1">
          <Text className="text-base font-t3-medium text-foreground">
            <T>
              Repository status (<Var>{environmentLabel}</Var>)
            </T>
          </Text>
          <Text className="text-sm text-foreground-muted">
            {gitStatusQuery.isPending && gitStatus === null
              ? gt`Checking Kioku repository status…`
              : gitStatusQuery.error !== null && gitStatus === null
                ? gitStatusQuery.error
                : gitStatus === null || !gitStatus.configured
                  ? gt`Set a Kioku repository directory above to enable Git sync.`
                  : !gitStatus.isGitRepo
                    ? gt`The configured directory is not a Git repository.`
                    : gitStatus.hasRemote
                      ? gt`Git repository connected with remote sync available.`
                      : gt`Local Git repository without a configured remote.`}
          </Text>
        </View>

        {gitStatus?.configured && gitStatus.isGitRepo ? (
          <View className="flex-row flex-wrap items-center gap-1.5">
            {gitStatus.branch ? (
              <Chip size="small" icon="arrow.triangle.branch" label={gitStatus.branch} />
            ) : null}
            <Chip
              size="small"
              selected={gitStatus.dirtyCount === 0}
              label={
                gitStatus.dirtyCount > 0
                  ? gt`${plural(
                      { count: gitStatus.dirtyCount },
                      {
                        one: part`${{ count: gitStatus.dirtyCount }} uncommitted change`,
                        other: part`${{ count: gitStatus.dirtyCount }} uncommitted changes`,
                      },
                    )}`
                  : gt({ context: "git working tree status" })`Clean`
              }
            />
            {gitStatus.aheadCount > 0 ? (
              <Chip size="small" label={gt`${{ count: gitStatus.aheadCount }} ahead`} />
            ) : null}
            {gitStatus.behindCount > 0 ? (
              <Chip size="small" label={gt`${{ count: gitStatus.behindCount }} behind`} />
            ) : null}
          </View>
        ) : null}

        {gitStatus?.lastError ? (
          <Text className="text-xs text-danger-text">{gitStatus.lastError}</Text>
        ) : null}

        {!canSync ? (
          <Text className="text-xs text-foreground-muted">
            <T>This connection lacks source control write permission to sync.</T>
          </Text>
        ) : null}

        <Button
          size="compact"
          tone="secondary"
          icon="arrow.clockwise"
          label={gt`Sync now`}
          loading={syncing}
          disabled={!syncAllowed}
          onPress={() => {
            void handleSync();
          }}
        />
      </View>
    </SettingsSection>
  );
}
