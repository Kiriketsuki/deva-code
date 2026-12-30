import { type ModelSelection } from "@deva/contracts";
import { modelSelectionsEqual } from "@deva/shared/model";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { useServerConfigs } from "../../state/entities";
import { Button } from "../../components/ui/Button";
import { ListRow } from "../../components/ui/ListRow";
import { SettingsSection } from "./components/SettingsSection";
import { type ScopedMobileSettingsTarget } from "./settings-scoped-server";
import { SettingStatus } from "./ComputerSettings";
import { ModelChoices } from "./WritingSettings";

export function NewThreadModel({
  targets,
  disabled,
  managed,
  choose,
  inherit,
}: {
  targets: readonly ScopedMobileSettingsTarget[];
  disabled: boolean;
  managed: string | undefined;
  choose: (selection: ModelSelection | null) => void;
  inherit: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const configs = useServerConfigs();
  const first = targets[0];
  if (!first) return null;
  const config = configs.get(first.environment.environmentId);
  const sources = targets.flatMap(({ environment, projectId }) => {
    const entry = configs.get(environment.environmentId);
    return entry ? [{ config: entry, projectId }] : [];
  });
  const selected = first.settings.defaultModelSelection;
  const mixed = targets.some(({ settings }) => {
    const other = settings.defaultModelSelection;
    return other && selected ? !modelSelectionsEqual(other, selected) : other !== selected;
  });
  const hasOverride = targets.some((target) => target.sources.defaultModelSelection === "project");
  const inherited = first.projectId !== null && !hasOverride;
  const provider = config?.providers?.find((entry) => entry.instanceId === selected?.instanceId);
  const model = provider?.models.find((entry) => entry.slug === selected?.model);
  const value = mixed
    ? gt`Mixed`
    : selected
      ? gt`${{ provider: provider?.displayName ?? selected.instanceId }} · ${{ model: model?.name ?? selected.model }}`
      : gt`Automatic`;
  const save = (selection: ModelSelection | null) => {
    setOpen(false);
    if (!disabled) choose(selection);
  };
  return (
    <SettingsSection footer={managed}>
      <ListRow
        icon="cube"
        label={gt`Default model`}
        description={inherited ? gt`${{ value }} from computer` : value}
        disabled={disabled}
        onPress={() => setOpen(!open)}
      />
      {open && !disabled ? (
        <>
          {config && sources.length === targets.length ? (
            <ModelChoices
              config={config}
              selection={mixed ? null : selected}
              review={false}
              threadTargets={sources}
              choose={save}
            />
          ) : (
            <SettingStatus text={gt`Loading…`} />
          )}
          <View className="flex-row flex-wrap justify-end gap-2 px-4 py-3">
            <Button label={gt`Cancel`} onPress={() => setOpen(false)} />
            {mixed || selected ? (
              <Button
                label={first.projectId === null ? gt`Reset to default` : gt`Automatic`}
                onPress={() => save(null)}
              />
            ) : null}
            {hasOverride ? (
              <Button
                label={gt`Use computer default`}
                onPress={() => {
                  setOpen(false);
                  inherit();
                }}
              />
            ) : null}
          </View>
        </>
      ) : null}
    </SettingsSection>
  );
}
