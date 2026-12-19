import { T, useGT } from "gt-react";
import { PauseIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { useGovernanceKillSwitch } from "../../hooks/useGovernanceKillSwitch";
import { threadGovernanceEnvironment } from "../../state/threadGovernance";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export interface GovernanceSettingsProps {
  /** Optional runtime override for isolated tests; defaults to the app singleton. */
  readonly governanceEnvironment?: typeof threadGovernanceEnvironment | undefined;
}

export function GovernanceSettings({ governanceEnvironment }: GovernanceSettingsProps) {
  return (
    <>
      <KillSwitchRow governanceEnvironment={governanceEnvironment} />
      <LocalShellGuardRow />
    </>
  );
}

function KillSwitchRow({ governanceEnvironment }: GovernanceSettingsProps) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { target } = useSettingsScope();
  const savedPaused = useScopedSettings((settings) => settings.governanceMainAutoMergePaused);
  const killSwitch = useGovernanceKillSwitch(
    target?.environmentId ?? null,
    governanceEnvironment ?? threadGovernanceEnvironment,
  );

  return (
    <SettingsRow
      {...setting("governance-kill-switch")}
      description={gt`Stops every automatic merge into the default branch on this environment. Owner grants stay as they are, so Resume restores the same policy.`}
      control={
        <KillSwitchControl
          savedPaused={savedPaused}
          canSet={killSwitch.canSet}
          onSetPaused={killSwitch.setPaused}
        />
      }
    />
  );
}

/** The kill switch state badge and its Pause or Resume button. */
export function KillSwitchControl(props: {
  readonly savedPaused: boolean;
  readonly canSet: boolean;
  /** Resolves true when the server accepted the change. */
  readonly onSetPaused: (paused: boolean) => Promise<boolean>;
}) {
  // The settings stream confirms the switch a moment after the RPC returns.
  const [pendingPaused, setPendingPaused] = useState<boolean | null>(null);
  if (pendingPaused !== null && pendingPaused === props.savedPaused) setPendingPaused(null);
  const paused = pendingPaused ?? props.savedPaused;
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    setBusy(true);
    const changed = await props.onSetPaused(!paused);
    setBusy(false);
    if (changed) setPendingPaused(!paused);
  };

  return (
    <div className="flex items-center gap-2">
      <Badge size="sm" variant={paused ? "warning" : "outline"} data-kill-switch-state>
        {paused ? <T>Paused</T> : <T context="state, auto-merges are allowed">Active</T>}
      </Badge>
      <Button
        size="sm"
        variant={paused ? "outline" : "destructive-outline"}
        disabled={!props.canSet || busy}
        onClick={() => void toggle()}
      >
        {paused ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
        {paused ? (
          <T context="verb, resumes automatic merges">Resume</T>
        ) : (
          <T>Pause all main auto-merges</T>
        )}
      </Button>
    </div>
  );
}

function LocalShellGuardRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const enabled = useScopedSettings((settings) => settings.governanceLocalShellGuardEnabled);
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["governanceLocalShellGuardEnabled"]}
      {...setting("governance-shell-guard")}
      description={gt`Blocks raw ${{ command: "gh pr merge" }} commands in Claude shell tools, so merges go through the Deva Code merge gate. Other providers do not run this check.`}
      control={
        <Switch
          checked={enabled}
          aria-label={gt`Guard local merges`}
          onCheckedChange={(checked) =>
            updateSettings({ governanceLocalShellGuardEnabled: Boolean(checked) })
          }
        />
      }
    />
  );
}
