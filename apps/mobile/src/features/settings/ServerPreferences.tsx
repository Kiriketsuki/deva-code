import { AuthSettingsWriteScope } from "@deva/contracts";
import { resolvePastedPath } from "@deva/shared/path";
import { satisfiesSemverRange } from "@deva/shared/semver";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { useComputerSetting, type Computer } from "./useComputerSetting";

type Field = "addProjectBaseDirectory" | "mcpGatewayEnabled";
export function ServerPreferences({ field }: { readonly field: Field }) {
  const gt = useGT();
  const { selectedIds, selectedProjectKey } = useSettingsEnvironmentFilter();
  const { environments } = useEnvironments();
  const targets = environments.filter((e) => !selectedIds || selectedIds.has(e.environmentId));
  const permitted = useEnvironmentsWithScope(targets, AuthSettingsWriteScope);
  const gateway = field === "mcpGatewayEnabled";
  if (!targets.length || selectedProjectKey) return null;
  return (
    <SettingsSection
      title={gateway ? gt`MCP gateway` : gt`Add project starts in`}
      footer={
        gateway
          ? gt`Agents reach HTTP MCP servers through Deva Code, which signs them in and keeps the sign-in out of the agent's config. Servers signed in elsewhere sign in again here. Open threads switch over when their agent restarts.`
          : gt`Leave empty to use "~/" when the Add Project browser opens.`
      }
    >
      {targets.map((environment, index) => (
        <View
          key={environment.environmentId}
          className={index ? "border-t border-border-subtle" : undefined}
        >
          <Preference
            environment={environment}
            field={field}
            permitted={permitted.has(environment.environmentId)}
          />
        </View>
      ))}
    </SettingsSection>
  );
}
type Row = Computer & { readonly label: string; readonly denial: string | undefined };
function Preference({
  permitted,
  environment,
  field,
}: {
  readonly permitted: boolean;
  readonly environment: EnvironmentPresentation;
  readonly field: Field;
}) {
  const gt = useGT();
  const { environmentId, label, connection } = environment;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denial = !permitted
    ? gt`This connection cannot change settings.`
    : config && !satisfiesSemverRange(config.environment.serverVersion, ">=0.1.17")
      ? gt`Update this computer to change these settings.`
      : undefined;
  const props = {
    config,
    environmentId,
    label,
    connected: connection.phase === "connected",
    denial,
  };
  return field === "mcpGatewayEnabled" ? <Gateway {...props} /> : <Directory {...props} />;
}
function Gateway(props: Row) {
  const gt = useGT();
  const value = props.config?.settings.mcpGatewayEnabled ?? false;
  const [asking, setAsking] = useState<string | null>(null);
  const { disabled, status, submit } = useComputerSetting(
    props,
    ["mcpGatewayEnabled"],
    value,
    props.denial,
  );
  if (asking !== null && (disabled || value || asking !== props.label)) setAsking(null);
  return (
    <>
      <SettingsSwitchRow
        label={props.label}
        accessibilityLabel={gt`MCP gateway on ${{ computer: props.label }}`}
        value={value}
        disabled={disabled || asking !== null}
        onValueChange={(next) => {
          if (disabled || asking !== null || next === value) return;
          if (next) setAsking(props.label);
          else void submit(false, { mcpGatewayEnabled: false });
        }}
      />
      {asking !== null ? (
        <View className="gap-3 px-4 pb-3">
          <Text className="text-sm text-foreground">{gt`Let agents use Deva Code to reach HTTP MCP servers on ${{ computer: props.label }}?`}</Text>
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button label={gt`Cancel`} onPress={() => setAsking(null)} />
            <Button
              label={gt`Turn on`}
              tone="primary"
              onPress={() => {
                setAsking(null);
                void submit(true, { mcpGatewayEnabled: true });
              }}
            />
          </View>
        </View>
      ) : status ? (
        <Text accessibilityLiveRegion="polite" className="px-4 pb-3 text-sm text-foreground-muted">
          {status}
        </Text>
      ) : null}
    </>
  );
}

function Directory(props: Row) {
  const gt = useGT();
  const value = props.config?.settings.addProjectBaseDirectory ?? "";
  const [draft, setDraft] = useState<{ before: string; text: string; sent?: boolean } | null>(null);
  const { disabled, status, submit } = useComputerSetting(
    props,
    ["addProjectBaseDirectory"],
    value,
    props.denial,
  );
  const next = draft?.text.trim();
  const stale = draft && draft.before !== value && next !== value;
  if (draft?.sent && value === next && !disabled) setDraft(null);
  const message = disabled
    ? status
    : stale
      ? gt`Settings changed. Cancel this edit to see the new values.`
      : draft && !draft.sent
        ? null
        : status;
  return (
    <View className="gap-2 px-4 py-3">
      <Text className="text-base text-foreground">{props.label}</Text>
      <AppTextInput
        accessibilityLabel={gt`Add project base directory on ${{ computer: props.label }}`}
        value={draft?.text ?? value}
        editable={!disabled}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="~/"
        className="min-h-12 rounded-xl bg-subtle px-3 py-2 text-base text-foreground"
        onChangeText={(text) =>
          setDraft({
            text: resolvePastedPath(draft?.text ?? value, text.replace(/[\r\n]+/g, "")),
            before: draft?.before ?? value,
          })
        }
      />
      {draft ? (
        <View className="flex-row flex-wrap justify-end gap-2">
          <Button
            label={gt`Cancel`}
            disabled={disabled && draft.sent}
            onPress={() => setDraft(null)}
          />
          <Button
            label={gt`Save`}
            tone="primary"
            disabled={!!(disabled || stale || next === value)}
            onPress={() => {
              if (next === undefined || stale || disabled || value === next) return;
              setDraft({ ...draft, sent: true });
              void submit(next, { addProjectBaseDirectory: next });
            }}
          />
        </View>
      ) : null}
      {message ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
          {message}
        </Text>
      ) : null}
    </View>
  );
}
