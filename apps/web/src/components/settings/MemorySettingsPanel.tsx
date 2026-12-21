import {
  buildKiokuProviderMemoryPolicies,
  type EnvironmentId,
  type KiokuProviderDriverKind,
  type KiokuProviderEnforcementMode,
} from "@deva/contracts";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import { T, Var, msg, part, plural, useGT, useMessages, type Msg } from "gt-react";
import { GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { memoryEnvironment } from "../../state/memory";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("web-memory-settings:false"));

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

function enforcementModeBadgeVariant(mode: KiokuProviderEnforcementMode) {
  switch (mode) {
    case "hard-enforced":
      return "info" as const;
    case "mcp-controlled":
      return "outline" as const;
    case "advisory":
      return "warning" as const;
  }
}

export function MemorySettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();

  return (
    <SettingsPageContainer>
      <SettingsSection id="kioku-memory" title={gt`Kioku Memory`}>
        <KiokuMemoryEnabledRow />
        <KiokuRepoDirRow />
        <DisableNativeProviderMemoryRow />
      </SettingsSection>

      <ProviderEnforcementSection />

      {environment !== null ? (
        <KiokuGitSyncSection
          environmentId={environment.environmentId}
          connected={environment.connection.phase === "connected"}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

function KiokuMemoryEnabledRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("kioku-memory-enabled")}
      settingKeys={["kiokuMemoryEnabled"]}
      description={gt`Enable Deva Code's native Kioku memory store and Sirke loop tracking across agents on this environment.`}
      control={
        <ScopedSwitch
          settingKeys={["kiokuMemoryEnabled"]}
          checked={settings.kiokuMemoryEnabled}
          onCheckedChange={(checked) => updateSettings({ kiokuMemoryEnabled: Boolean(checked) })}
          aria-label={gt`Enable Kioku Memory`}
        />
      }
    />
  );
}

function KiokuRepoDirRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const savedRepoDir = settings.kiokuRepoDir ?? "";
  const [prevSaved, setPrevSaved] = useState(savedRepoDir);
  const [draft, setDraft] = useState(savedRepoDir);

  if (prevSaved !== savedRepoDir) {
    setPrevSaved(savedRepoDir);
    setDraft(savedRepoDir);
  }

  const trimmedDraft = draft.trim();
  const canSave = trimmedDraft.length > 0 && trimmedDraft !== savedRepoDir;
  const canClear = savedRepoDir.length > 0 || draft.length > 0;

  const handleSave = () => {
    if (!canSave) return;
    updateSettings({ kiokuRepoDir: trimmedDraft });
  };

  const handleClear = () => {
    if (!canClear) return;
    setDraft("");
    if (savedRepoDir.length > 0) {
      updateSettings({ kiokuRepoDir: null });
    }
  };

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("kioku-repo-dir")}
      settingKeys={["kiokuRepoDir"]}
      description={gt`Local path to your private Kioku git repository on this environment.`}
    >
      <div className="flex flex-col gap-2 pb-2 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && canSave) {
                event.preventDefault();
                handleSave();
              }
            }}
            placeholder={gt`/path/to/kioku-memory`}
            aria-label={gt`Kioku repository directory`}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" disabled={!canSave} onClick={handleSave}>
            <T>Save</T>
          </Button>
          <Button size="sm" variant="outline" disabled={!canClear} onClick={handleClear}>
            <T>Clear</T>
          </Button>
        </div>
      </div>
    </SettingsRow>
  );
}

function DisableNativeProviderMemoryRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("disable-native-provider-memory")}
      settingKeys={["disableNativeProviderMemory"]}
      description={gt`Suppress native provider auto-memory when Kioku Memory is enabled so agents read and write through Kioku instead.`}
      control={
        <ScopedSwitch
          settingKeys={["disableNativeProviderMemory"]}
          checked={settings.disableNativeProviderMemory}
          disabled={!settings.kiokuMemoryEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ disableNativeProviderMemory: Boolean(checked) })
          }
          aria-label={gt`Use Kioku exclusively`}
        />
      }
    />
  );
}

function ProviderEnforcementSection() {
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const policies = buildKiokuProviderMemoryPolicies({
    kiokuMemoryEnabled: settings.kiokuMemoryEnabled,
    disableNativeProviderMemory: settings.disableNativeProviderMemory,
  });

  return (
    <SettingsSection
      id="kioku-provider-policies"
      title={gt`Provider memory enforcement`}
      description={gt`How each provider handles Kioku memory and native auto-memory suppression under the current settings.`}
    >
      <div className="divide-y divide-border/60">
        {policies.map((policy) => (
          <div
            key={policy.driverKind}
            className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-4"
          >
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-medium text-foreground">
                  {PROVIDER_LABELS[policy.driverKind]}
                </span>
                <Badge size="sm" variant={enforcementModeBadgeVariant(policy.mode)}>
                  {m(ENFORCEMENT_MODE_LABELS[policy.mode])}
                </Badge>
                <Badge size="sm" variant={policy.active ? "success" : "secondary"}>
                  {policy.active
                    ? gt({ context: "provider memory enforcement status" })`Active`
                    : gt({ context: "provider memory enforcement status" })`Inactive`}
                </Badge>
              </div>
              <p className="break-all font-mono text-xs text-muted-foreground">
                {policy.mechanism}
              </p>
            </div>
          </div>
        ))}
      </div>
    </SettingsSection>
  );
}

function KiokuGitSyncSection({
  environmentId,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const [isSyncing, setIsSyncing] = useState(false);

  const gitStatusQuery = useEnvironmentQuery(
    connected ? memoryEnvironment.memoryGitStatus({ environmentId, input: {} }) : null,
    m,
  );
  const canSync = useAtomValue(
    connected ? memoryEnvironment.memoryGitSync.permissionAtom(environmentId) : FALSE_ATOM,
  );
  const syncMemory = useAtomCommand(memoryEnvironment.memoryGitSync, { reportFailure: false });

  const gitStatus = gitStatusQuery.data;
  const syncAllowed =
    connected && canSync && !isSyncing && gitStatus?.configured === true && gitStatus.isGitRepo;

  const handleSync = async () => {
    if (!syncAllowed) return;
    setIsSyncing(true);
    const result = await syncMemory({
      environmentId,
      input: { push: true },
    });
    setIsSyncing(false);

    if (result._tag === "Success") {
      const value = result.value;
      const summary = value.pushed
        ? gt`Committed and pushed Kioku memory changes.`
        : value.committed
          ? gt`Committed Kioku memory changes locally.`
          : value.pulled
            ? gt`Pulled latest Kioku memory changes.`
            : gt`Kioku memory repository is already up to date.`;
      toastManager.add({
        type: "success",
        title: gt`Kioku sync complete`,
        description: summary,
      });
      return;
    }

    const squashed = Cause.squash(result.cause);
    const message =
      (squashed instanceof Error ? errorDisplayMessage(squashed, m) : null) ??
      gt`Could not sync the Kioku repository.`;
    toastManager.add({
      type: "error",
      title: gt`Kioku sync failed`,
      description: message,
    });
  };

  return (
    <SettingsSection
      id="kioku-git-sync-section"
      title={gt`Git sync`}
      description={gt`Inspect repository sync state and push or pull your Kioku memory repo.`}
    >
      <SettingsRow
        {...searchableSetting("kioku-git-sync")}
        title={gt`Repository status`}
        description={
          !connected
            ? gt`Reconnect this environment to inspect Git sync status.`
            : gitStatusQuery.isPending && gitStatus === null
              ? gt`Checking Kioku repository status…`
              : gitStatusQuery.error !== null && gitStatus === null
                ? gitStatusQuery.error
                : gitStatus === null || !gitStatus.configured
                  ? gt`Set a Kioku repository directory above to enable Git sync.`
                  : !gitStatus.isGitRepo
                    ? gt`The configured directory is not a Git repository.`
                    : gitStatus.hasRemote
                      ? gt`Git repository connected with remote sync available.`
                      : gt`Local Git repository without a configured remote.`
        }
        status={
          gitStatus?.configured && gitStatus.isGitRepo ? (
            <div className="space-y-1.5 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {gitStatus.branch ? (
                  <Badge size="sm" variant="outline">
                    <GitBranchIcon />
                    <span>{gitStatus.branch}</span>
                  </Badge>
                ) : null}
                <Badge size="sm" variant={gitStatus.dirtyCount > 0 ? "warning" : "success"}>
                  {gitStatus.dirtyCount > 0
                    ? gt`${plural(
                        { count: gitStatus.dirtyCount },
                        {
                          one: part`${{ count: gitStatus.dirtyCount }} uncommitted change`,
                          other: part`${{ count: gitStatus.dirtyCount }} uncommitted changes`,
                        },
                      )}`
                    : gt({ context: "git working tree status" })`Clean`}
                </Badge>
                {gitStatus.aheadCount > 0 ? (
                  <Badge size="sm" variant="info">
                    <T>
                      <Var>{gitStatus.aheadCount}</Var> ahead
                    </T>
                  </Badge>
                ) : null}
                {gitStatus.behindCount > 0 ? (
                  <Badge size="sm" variant="warning">
                    <T>
                      <Var>{gitStatus.behindCount}</Var> behind
                    </T>
                  </Badge>
                ) : null}
              </div>
              {gitStatus.lastError ? (
                <p className="text-xs text-destructive-foreground">{gitStatus.lastError}</p>
              ) : null}
              {!canSync ? (
                <p className="text-xs text-muted-foreground">
                  <T>This connection lacks source control write permission to sync.</T>
                </p>
              ) : null}
            </div>
          ) : null
        }
        control={
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={!syncAllowed}
              onClick={() => void handleSync()}
            >
              {isSyncing ? <Spinner /> : <RefreshCwIcon />}
              <T>Sync now</T>
            </Button>
          </div>
        }
      />
    </SettingsSection>
  );
}
