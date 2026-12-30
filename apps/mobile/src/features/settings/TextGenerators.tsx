import {
  AuthProvidersManageScope,
  ProviderInstanceId,
  TextGeneratorConfig,
  isSecretReference,
  type ServerSettings,
  type SecretProviderId,
} from "@deva/contracts";
import { providerClients } from "@deva/client-runtime/provider-clients";
import { useAtomValue } from "@effect/atom-react";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComputerSettings, SettingStatus, type SettingsComputer } from "./ComputerSettings";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useComputerSetting } from "./useComputerSetting";

const presets = [
  { id: "openai", label: "OpenAI", kind: "openaiCompatible", baseUrl: "https://api.openai.com/v1" },
  {
    id: "openrouter",
    label: "OpenRouter",
    kind: "openaiCompatible",
    baseUrl: "https://openrouter.ai/api/v1",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
  },
  { id: "custom", label: "", kind: "openaiCompatible", baseUrl: "" },
] as const;
const decode = Schema.decodeUnknownOption(TextGeneratorConfig);

type Editing =
  | {
      readonly id: ProviderInstanceId;
      readonly before: TextGeneratorConfig;
      readonly remove: boolean;
    }
  | "new";
type Generators = ServerSettings["textGenerators"];

export function TextGenerators() {
  const gt = useGT();
  return (
    <ComputerSettings title={gt`Text generators`} scope={AuthProvidersManageScope}>
      {(computer) => {
        const policy = computer.config?.managedPolicy;
        return policy?.limits?.providers?.allowedDrivers !== undefined ? (
          <SettingStatus text={gt`Managed by ${{ organization: policy.organization }}.`} />
        ) : (
          <GeneratorsForComputer computer={computer} />
        );
      }}
    </ComputerSettings>
  );
}

function GeneratorsForComputer({ computer }: { readonly computer: SettingsComputer }) {
  const gt = useGT();
  const config = computer.config;
  const generators: Generators = config?.settings.textGenerators ?? {};
  const [editing, setEditing] = useState<Editing | null>(null);
  const [changedId, setChangedId] = useState<ProviderInstanceId | null>(null);
  const supportsUpdates = config?.environment.capabilities.textGeneratorUpdates === true;
  const { disabled, status, submit } = useComputerSetting<{
    id: ProviderInstanceId | null;
    config: TextGeneratorConfig | null;
  }>(
    computer,
    ["textGenerators"],
    { id: changedId, config: changedId ? (generators[changedId] ?? null) : null },
    computer.denial ??
      (!supportsUpdates ? gt`Update this computer to change these settings.` : undefined),
  );
  const stale =
    editing && editing !== "new" && !Equal.equals(generators[editing.id], editing.before);
  function save(id: ProviderInstanceId, next: TextGeneratorConfig | null, replaceKey = false) {
    if (disabled || stale) return;
    setChangedId(id);
    const expected = next && replaceKey ? { ...next, apiKey: "••••••" } : next;
    void submit(
      { id, config: expected },
      { textGenerators: { [id]: next && Object.hasOwn(generators, id) ? { update: next } : next } },
      replaceKey,
    );
    setEditing(null);
  }
  return (
    <>
      {Object.keys(generators).length === 0 ? (
        <Text className="px-4 pt-3 text-sm text-foreground-muted">{gt`Add a model API to write thread titles, commit messages, and other short text without starting a coding agent.`}</Text>
      ) : null}
      {Object.entries(generators).map(([key, before]) => {
        const id = ProviderInstanceId.make(key);
        const name =
          before.label ??
          presets.find((p) => p.baseUrl === before.baseUrl)?.label ??
          new URL(before.baseUrl).host;
        return (
          <View key={id}>
            <SettingsSwitchRow
              label={name}
              subtitle={before.baseUrl}
              value={before.enabled}
              disabled={disabled || editing !== null}
              onValueChange={(enabled) => save(id, { ...before, enabled })}
            />
            {editing === null && !disabled ? (
              <View className="flex-row flex-wrap justify-end gap-2 px-4 pb-3">
                <Button
                  label={gt`Edit`}
                  onPress={() => setEditing({ id, before, remove: false })}
                />
                <Button
                  label={gt`Remove`}
                  tone="danger"
                  onPress={() => setEditing({ id, before, remove: true })}
                />
              </View>
            ) : null}
          </View>
        );
      })}
      {editing === null ? (
        <ListActionRow
          label={gt`Add generator`}
          disabled={disabled}
          onPress={() => setEditing("new")}
        />
      ) : stale || (editing !== "new" && editing.remove) ? (
        <View className="gap-3 px-4 pb-3">
          <Text className="text-sm text-foreground">
            {stale
              ? gt`Settings changed. Cancel this edit to see the new values.`
              : gt`Remove ${{ name: editing.before.label ?? editing.before.baseUrl }}? This deletes the API key stored on ${{ computer: computer.label }}. Anything set to use this generator falls back to the text generation model.`}
          </Text>
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button label={gt`Cancel`} onPress={() => setEditing(null)} />
            {!stale ? (
              <Button
                label={gt`Remove`}
                tone="danger"
                disabled={disabled}
                onPress={() => save(editing.id, null)}
              />
            ) : null}
          </View>
        </View>
      ) : (
        <GeneratorForm
          computer={computer}
          disabled={disabled}
          editing={editing}
          generators={generators}
          onCancel={() => setEditing(null)}
          onSave={save}
        />
      )}
      <SettingStatus text={editing && !disabled ? null : status} />
    </>
  );
}

function GeneratorForm({
  computer,
  disabled,
  editing,
  generators,
  onCancel,
  onSave,
}: {
  readonly computer: SettingsComputer;
  readonly disabled: boolean;
  readonly editing: Editing;
  readonly generators: Generators;
  readonly onCancel: () => void;
  readonly onSave: (id: ProviderInstanceId, next: TextGeneratorConfig, replaceKey: boolean) => void;
}) {
  const gt = useGT();
  const existing = editing === "new" ? null : editing.before;
  const [preset, setPreset] = useState<(typeof presets)[number]>(presets[0]);
  const [url, setUrl] = useState(existing?.baseUrl ?? "");
  const [name, setName] = useState(existing?.label ?? "");
  const [key, setKey] = useState("");
  const ref = isSecretReference(existing?.apiKey) ? existing.apiKey : null;
  const [source, setSource] = useState<SecretProviderId | null>(ref?.provider ?? null);
  const [reference, setReference] = useState(ref?.reference ?? "");
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<ProviderInstanceId | null>(null);
  const [failed, setFailed] = useState(false);
  const check = useAtomCommand(serverEnvironment.listTextGeneratorModels, {
    reportFailure: false,
    reportDefect: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.listTextGeneratorModels.permissionAtom(computer.environmentId),
  );
  const settings = computer.config?.settings;
  const sources =
    computer.config?.featureFlags?.secretProviders && computer.config.secretReferences
      ? Object.entries(settings?.secretProviders ?? {})
      : [];
  const custom = existing
    ? !presets.some((p) => p.baseUrl === existing.baseUrl)
    : preset.id === "custom";
  const baseUrl = custom ? url.trim() : (existing?.baseUrl ?? preset.baseUrl);
  const stored = existing && existing.baseUrl === baseUrl && !ref ? existing.apiKey : "";
  const apiKey = source ? { provider: source, reference: reference.trim() } : key.trim() || stored;
  const candidate = decode({
    kind: existing?.kind ?? preset.kind,
    baseUrl,
    apiKey,
    enabled: existing?.enabled ?? true,
    ...(name.trim() ? { label: name.trim() } : {}),
  });
  const taken = new Set<string>([
    ...Object.keys(generators),
    ...Object.keys(settings?.providerInstances ?? {}),
    ...(computer.config?.providers ?? []).map((p) => p.instanceId),
    ...providerClients.definitions.map((p) => p.driverKind),
  ]);
  let nextId: string = preset.id;
  for (let n = 2; taken.has(nextId); n++) nextId = `${preset.id}-${n}`;
  const id = editing === "new" ? ProviderInstanceId.make(nextId) : editing.id;
  const ready = checked === id;
  const locked = disabled || checking || !allowed;
  const valid =
    Option.isSome(candidate) &&
    (custom || apiKey !== "") &&
    (!source || sources.some(([id]) => id === source)) &&
    key.trim() !== "••••••" &&
    (!existing?.apiKey || baseUrl === existing.baseUrl || apiKey !== "") &&
    (Boolean(key.trim()) || !Equal.equals(candidate.value, existing));
  function reset() {
    setChecked(null);
    setFailed(false);
  }
  async function connect() {
    if (locked || !valid || Option.isNone(candidate)) return;
    if (ready) {
      onSave(id, candidate.value, !source && key.trim() !== "");
      return;
    }
    setChecking(true);
    const result = await check({
      environmentId: computer.environmentId,
      input: { id, config: candidate.value },
    });
    setChecking(false);
    setFailed(result._tag !== "Success");
    if (result._tag === "Success") setChecked(id);
  }
  return (
    <View className="gap-2 px-4 py-3">
      {!existing ? (
        <>
          <Text className="text-base font-t3-medium text-foreground">{gt`Service`}</Text>
          {presets.map((p) => (
            <ListChoiceRow
              key={p.id}
              label={p.label || gt`Custom (OpenAI-compatible)`}
              selected={p.id === preset.id}
              disabled={locked}
              onPress={() => {
                if (p !== preset) {
                  reset();
                  setPreset(p);
                  setKey("");
                  setReference("");
                }
              }}
            />
          ))}
        </>
      ) : null}
      {custom ? (
        <AppTextInput
          accessibilityLabel={gt`Base URL`}
          placeholder={gt`Base URL`}
          editable={!locked}
          autoCorrect={false}
          autoCapitalize="none"
          value={url}
          onChangeText={(v) => {
            reset();
            setUrl(v);
          }}
          className="min-h-12 rounded-xl bg-subtle px-3 text-base text-foreground"
        />
      ) : null}
      {sources.length || ref ? (
        <>
          <ListChoiceRow
            label={gt`API key`}
            disabled={locked}
            selected={!source}
            onPress={() => {
              reset();
              setSource(null);
            }}
          />
          {sources.map(([s, provider]) => (
            <ListChoiceRow
              key={s}
              label={provider.label}
              disabled={locked}
              selected={source === s}
              onPress={() => {
                reset();
                setSource(s as SecretProviderId);
              }}
            />
          ))}
        </>
      ) : null}
      {source ? (
        <AppTextInput
          accessibilityLabel={gt`Secret reference`}
          placeholder={gt`Secret reference`}
          value={reference}
          editable={!locked}
          autoCorrect={false}
          autoCapitalize="none"
          onChangeText={(v) => {
            reset();
            setReference(v);
          }}
        />
      ) : (
        <SecretTextInput
          accessibilityLabel={gt`API key`}
          editable={!locked}
          placeholder={stored ? gt`Keep saved key` : custom ? gt`API key (optional)` : gt`API key`}
          value={key}
          onChangeText={(v) => {
            reset();
            setKey(v);
          }}
          onSubmitEditing={() => {}}
        />
      )}
      <Text className="text-sm text-foreground-muted">{gt`Your API key is stored on this environment.`}</Text>
      <AppTextInput
        accessibilityLabel={gt`Name (optional)`}
        placeholder={gt`Name (optional)`}
        editable={!locked}
        value={name}
        onChangeText={(v) => {
          reset();
          setName(v);
        }}
        className="min-h-12 rounded-xl bg-subtle px-3 text-base text-foreground"
      />
      {!allowed ? (
        <SettingStatus text={gt`This connection cannot change settings.`} />
      ) : failed ? (
        <SettingStatus text={gt`Could not connect. Check the address and API key.`} />
      ) : null}
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button label={gt`Cancel`} onPress={onCancel} />
        <Button
          label={ready ? gt`Save` : checking ? gt`Checking…` : gt`Connect`}
          disabled={locked || !valid}
          tone="primary"
          onPress={() => void connect()}
        />
      </View>
    </View>
  );
}
