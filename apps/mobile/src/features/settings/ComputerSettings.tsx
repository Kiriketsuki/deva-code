import {
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  type ServerSettingsPatch,
} from "@deva/contracts";
import { satisfiesSemverRange } from "@deva/shared/semver";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { useComputerSetting, type Computer } from "./useComputerSetting";

export type SettingsComputer = Computer & {
  readonly label: string;
  readonly denial: string | undefined;
};
interface Props {
  readonly title: string;
  readonly scope?: AuthEnvironmentScope;
  readonly children: (computer: SettingsComputer) => ReactNode;
}

export function ComputerSettings(props: Props) {
  const { environments } = useEnvironments();
  const { selectedIds, selectedProjectKey } = useSettingsEnvironmentFilter();
  const shown = environments.filter((e) => !selectedIds || selectedIds.has(e.environmentId));
  const permitted = useEnvironmentsWithScope(shown, props.scope ?? AuthSettingsWriteScope);
  if (selectedProjectKey || !shown.length) return null;
  return (
    <SettingsSection title={props.title}>
      {shown.map((environment, index) => (
        <ComputerRow
          key={environment.environmentId}
          {...props}
          environment={environment}
          permitted={permitted.has(environment.environmentId)}
          divider={index > 0}
        />
      ))}
    </SettingsSection>
  );
}

function ComputerRow({
  environment,
  permitted,
  divider,
  title,
  children,
}: Props & {
  readonly environment: EnvironmentPresentation;
  readonly permitted: boolean;
  readonly divider: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState<boolean | null>(null);
  const { environmentId, label, connection } = environment;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denial = !permitted
    ? gt`This connection cannot change settings.`
    : config && !satisfiesSemverRange(config.environment.serverVersion, ">=0.1.17")
      ? gt`Update this computer to change these settings.`
      : undefined;
  const computer = {
    environmentId,
    label,
    config,
    connected: connection.phase === "connected",
    denial,
  };
  return (
    <View className={divider ? "border-t border-border-subtle" : undefined}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ title }} on ${{ computer: label }}`}
        accessibilityState={{ expanded: Boolean(open) }}
        onPress={() => setOpen(!open)}
        className="min-h-14 flex-row items-center gap-3 px-4 py-3"
      >
        <SymbolView name="server.rack" size={19} tintColorClassName="accent-icon" />
        <Text className="flex-1 text-base text-foreground">{label}</Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={15}
          tintColorClassName="accent-icon"
        />
      </Pressable>
      {open !== null ? (
        <View className={open ? "border-t border-border-subtle" : "hidden"}>
          {children(computer)}
        </View>
      ) : null}
    </View>
  );
}

export function SettingStatus({ text }: { readonly text: string | null }) {
  return text ? (
    <Text accessibilityLiveRegion="polite" className="px-4 pb-3 text-sm text-foreground-muted">
      {text}
    </Text>
  ) : null;
}

export function ComputerText({
  computer,
  title,
  help,
  path,
  value,
  patch,
  placeholder,
  maximum,
  unavailable,
}: {
  readonly computer: SettingsComputer;
  readonly title: string;
  readonly help: string;
  readonly path: string;
  readonly value: string;
  readonly patch: (text: string) => ServerSettingsPatch;
  readonly placeholder?: string;
  readonly maximum?: number;
  readonly unavailable?: string;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<{ before: string; text: string; sent?: boolean } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const { status, disabled, submit } = useComputerSetting(
    computer,
    [path],
    value,
    unavailable ?? computer.denial,
  );
  const text = draft?.text ?? value;
  const next = maximum === undefined ? text.trim() : String(Number(text.trim()));
  const invalid = maximum !== undefined && (!/^\d+$/.test(text.trim()) || Number(next) > maximum);
  const stale = draft !== null && draft.before !== value && next !== value;
  if (draft?.sent && next === value && !disabled) setDraft(null);
  const canSave = draft !== null && !disabled && !stale && !invalid && next !== value;
  const reduces = maximum !== undefined && Number(next) < Number(value);
  if (confirm && (!canSave || !reduces)) setConfirm(false);
  function save() {
    if (!canSave) return;
    if (reduces && !confirm) {
      setConfirm(true);
      return;
    }
    setConfirm(false);
    setDraft({ before: value, text, sent: true });
    void submit(next, patch(next));
  }
  return (
    <View className="gap-2 border-t border-border-subtle py-3">
      <View className="gap-2 px-4">
        <Text className="text-base text-foreground">{title}</Text>
        <Text className="text-sm text-foreground-muted">{help}</Text>
        <AppTextInput
          placeholder={placeholder}
          value={text}
          accessibilityLabel={title}
          editable={!disabled}
          multiline={maximum === undefined}
          keyboardType={maximum === undefined ? "default" : "number-pad"}
          autoCorrect={false}
          className="min-h-12 rounded-xl bg-subtle px-3 py-2 text-base text-foreground"
          onChangeText={(input) => {
            setConfirm(false);
            setDraft({ before: draft?.before ?? value, text: input });
          }}
        />
        {confirm ? (
          <Text className="text-sm text-foreground">{gt`Keep only ${{ count: next }} skipped runs per workflow on ${{ computer: computer.label }}? This deletes older skipped runs.`}</Text>
        ) : null}
        {draft ? (
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button
              label={gt`Cancel`}
              disabled={disabled && draft.sent}
              onPress={() => {
                setConfirm(false);
                setDraft(null);
              }}
            />
            <Button
              label={confirm ? gt`Reduce history` : gt`Save`}
              disabled={!canSave}
              tone={confirm ? "danger" : "primary"}
              onPress={save}
            />
          </View>
        ) : null}
      </View>
      <SettingStatus
        text={
          disabled
            ? status
            : stale
              ? gt`Settings changed. Cancel this edit to see the new values.`
              : invalid
                ? gt`Enter a whole number from 0 to ${{ limit: String(maximum) }}.`
                : draft && !draft.sent
                  ? null
                  : status
        }
      />
    </View>
  );
}
