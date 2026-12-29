import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT,
  MAX_WORKFLOW_SKIPPED_RUNS_KEPT,
  globalIdleCompaction,
  idleCompactionPatch,
  readsIdleCompactionModes,
} from "@deva/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  ComputerSettings,
  ComputerText,
  SettingStatus,
  type SettingsComputer,
} from "./ComputerSettings";
import { useComputerSetting } from "./useComputerSetting";

export function ThreadComputerSettings() {
  const gt = useGT();
  return (
    <ComputerSettings title={gt`Thread behavior`}>
      {(computer) => <ThreadOptions computer={computer} />}
    </ComputerSettings>
  );
}

function ThreadOptions({ computer }: { readonly computer: SettingsComputer }) {
  const gt = useGT();
  const settings = computer.config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const mode = globalIdleCompaction(settings);
  const idle = useComputerSetting(
    computer,
    ["idleCompaction", "compactIdleThreads"],
    mode,
    computer.denial,
  );
  const prompts = useComputerSetting(
    computer,
    ["promptSuggestionsEnabled"],
    settings.promptSuggestionsEnabled,
    computer.denial,
  );
  const keep = useComputerSetting(
    computer,
    ["sidebarAutoSettleKeepPullRequests"],
    settings.sidebarAutoSettleKeepPullRequests,
    computer.denial,
  );
  const modes = [
    ["onReturn", gt`When you return`],
    ["beforeCacheExpires", gt`Before the cache expires (beta)`],
    ["off", gt`Never`],
  ] as const;
  return (
    <>
      <SettingsSwitchRow
        label={gt`Suggest next prompt`}
        value={settings.promptSuggestionsEnabled}
        disabled={prompts.disabled}
        onValueChange={(next) => void prompts.submit(next, { promptSuggestionsEnabled: next })}
      />
      <SettingStatus text={prompts.status} />
      {computer.config?.environment.capabilities.threadAutoSettlementScope &&
      settings.sidebarAutoSettleAfterDays !== null ? (
        <View className="border-t border-border-subtle">
          <SettingsSwitchRow
            label={gt`Keep threads with a PR`}
            subtitle={gt`Inactivity does not settle threads with a pull request. Merge and close still do.`}
            value={settings.sidebarAutoSettleKeepPullRequests}
            disabled={keep.disabled}
            onValueChange={(next) =>
              void keep.submit(next, { sidebarAutoSettleKeepPullRequests: next })
            }
          />
          <SettingStatus text={keep.status} />
        </View>
      ) : null}
      <View className="gap-1 border-t border-border-subtle px-4 pt-3">
        <Text className="text-base text-foreground">{gt`Compact idle threads`}</Text>
        <Text className="text-sm text-foreground-muted">{gt`For idle Claude threads over 200,000 tokens. Each Claude provider can override this.`}</Text>
      </View>
      {modes.map(([next, label], i) =>
        next === "off" && !readsIdleCompactionModes(settings) ? null : (
          <ListChoiceRow
            key={next}
            label={label}
            disabled={idle.disabled}
            selected={mode === next}
            separated={i > 0}
            onPress={() => void idle.submit(next, idleCompactionPatch(settings, next))}
          />
        ),
      )}
      <SettingStatus text={idle.status} />
      <ComputerText
        computer={computer}
        title={gt`Thread title instructions`}
        help={gt`Add instructions for new and regenerated titles. Clear to reset.`}
        path="threadTitleInstructions"
        value={settings.threadTitleInstructions}
        patch={(text) => ({ threadTitleInstructions: text })}
      />
    </>
  );
}

export function WorkflowSettings() {
  const gt = useGT();
  return (
    <ComputerSettings title={gt`Workflows`}>
      {(computer) => <WorkflowOptions computer={computer} />}
    </ComputerSettings>
  );
}

function WorkflowOptions({ computer }: { readonly computer: SettingsComputer }) {
  const gt = useGT();
  const settings = computer.config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const enabled = settings.workflowsEnabled;
  const { disabled, status, submit } = useComputerSetting(
    computer,
    ["workflowsEnabled"],
    enabled,
    computer.denial,
  );
  const [asking, setAsking] = useState(false);
  if (asking && (disabled || enabled)) setAsking(false);

  return (
    <>
      <SettingsSwitchRow
        label={gt`Workflows`}
        subtitle={gt`Run workflows from files in this computer’s workflows folder. When off, runs wait.`}
        disabled={disabled || asking}
        value={enabled}
        onValueChange={(next) => {
          if (next) setAsking(true);
          else void submit(false, { workflowsEnabled: false });
        }}
      />
      {asking ? (
        <View className="gap-2 px-4 pb-3">
          <Text className="text-sm text-foreground">{gt`Resume waiting workflows on ${{ computer: computer.label }}?`}</Text>
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button label={gt`Cancel`} onPress={() => setAsking(false)} />
            <Button
              label={gt`Turn on`}
              tone="primary"
              onPress={() => {
                setAsking(false);
                void submit(true, { workflowsEnabled: true });
              }}
            />
          </View>
        </View>
      ) : (
        <SettingStatus text={status} />
      )}
      <View className={enabled ? "" : "hidden"}>
        <ComputerText
          computer={computer}
          title={gt`Skipped runs kept`}
          help={gt`Keep this many skipped runs per workflow. Runs that did work always stay. Default: ${{ count: String(DEFAULT_WORKFLOW_SKIPPED_RUNS_KEPT) }}.`}
          maximum={MAX_WORKFLOW_SKIPPED_RUNS_KEPT}
          value={String(settings.workflowSkippedRunsKept)}
          path="workflowSkippedRunsKept"
          unavailable={!enabled ? gt`Turn on workflows to edit this limit.` : undefined}
          patch={(text) => ({ workflowSkippedRunsKept: Number(text) })}
        />
      </View>
    </>
  );
}
