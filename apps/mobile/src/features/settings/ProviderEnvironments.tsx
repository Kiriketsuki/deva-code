import {
  addProviderEnvironmentEntry,
  type EnvironmentDraftRow,
  type EnvironmentNameIssue,
  hasProviderEnvironmentChanges,
  loadLatestProviderEnvironment,
  planProviderEnvironmentSave,
  type ProviderEnvironmentEdit,
  providerEnvironmentEditIssues,
  type ProviderEnvironmentRules,
  providerEnvironmentRules,
  reconcileProviderEnvironmentEdit,
  removeProviderEnvironmentEntry,
  seedProviderEnvironmentEdit,
  toggleProviderEnvironmentEntrySensitive,
  updateProviderEnvironmentEntry,
} from "@deva/client-runtime/provider-environment";
import { projectLoginSwitch, withProjectLogin } from "@deva/client-runtime/project-login-switch";
import type { ProviderInstanceEnvironmentVariable, ServerProvider } from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useContext, useState } from "react";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { RowPressable } from "../../components/ui/RowPressable";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "./components/SettingsSection";
import {
  type ProviderEnvironmentInstance,
  providerEnvironmentInstances,
} from "./provider-environments";
import type { SettingsTarget } from "./settings-environment-filter";
import { useProviderInstanceMutation } from "./use-provider-instance-mutation";

const NO_VARIABLES: ReadonlyArray<ProviderInstanceEnvironmentVariable> = [];
const NAME_PLACEHOLDER = "VARIABLE_NAME";

/** The variables of every provider instance on one machine, behind one row per instance. */
export function ProviderEnvironments({
  environment,
  providers,
  canEdit,
}: {
  readonly environment: SettingsTarget;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly canEdit: boolean;
}) {
  const gt = useGT();
  const { settings, managedPolicy } = environment.serverConfig;
  const instances = providerEnvironmentInstances(settings, providers, managedPolicy);
  if (instances.length === 0) return null;
  return (
    <SettingsSection
      title={gt`Environment variables · ${{ environment: environment.label }}`}
      footer={gt`API keys, base URLs, and other per-instance CLI settings. Sensitive values are stored separately and never returned to the app.`}
    >
      {instances.map((entry, index) => (
        <InstanceEnvironment
          // Another driver under the same id is another provider, so it must not get this draft.
          key={`${entry.instanceId}:${entry.driver}`}
          environment={environment}
          entry={entry}
          canEdit={canEdit}
          divider={index > 0}
        />
      ))}
    </SettingsSection>
  );
}

function InstanceEnvironment({
  environment,
  entry,
  canEdit,
  divider,
}: {
  readonly environment: SettingsTarget;
  readonly entry: ProviderEnvironmentInstance;
  readonly canEdit: boolean;
  readonly divider: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const { instanceId, driver, name } = entry;
  const variables = entry.instance?.environment ?? NO_VARIABLES;
  const { run, pending, error, setError } = useProviderInstanceMutation(environment, name);
  const [open, setOpen] = useState(false);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const [storedEdit, setEdit] = useState<ProviderEnvironmentEdit | null>(null);
  const { os } = environment.serverConfig.environment.platform;
  const rules = providerEnvironmentRules(
    environment.serverConfig.managedPolicy,
    instanceId,
    driver,
    os,
    m,
  );
  const editable = canEdit && !rules.wholeEnvironment;
  const projectLogin = projectLoginSwitch(entry.instance, driver, m);
  // The draft can hold a typed secret, so it exists only while the editor is open. A save in
  // flight keeps it as sent: its own echo would read as another client's change.
  const edit =
    !open || !editable
      ? null
      : storedEdit === null
        ? seedProviderEnvironmentEdit(variables, driver)
        : pending
          ? storedEdit
          : reconcileProviderEnvironmentEdit(storedEdit, variables, rules.sameName);
  if (edit !== storedEdit) setEdit(edit);

  function close() {
    setOpen(false);
    setSaveAttempted(false);
    setError(null);
  }
  function requestClose() {
    if (pending) return;
    if (edit === null || !hasProviderEnvironmentChanges(edit)) {
      close();
      return;
    }
    Dialog.alert(
      gt`Discard changes?`,
      gt`The changes to the variables of ${{ provider: name }} are not saved.`,
      [
        { text: gt`Keep editing`, style: "cancel" },
        { text: gt`Discard`, style: "destructive", onPress: close },
      ],
    );
  }
  function save() {
    if (edit === null || pending) return;
    const { settings, managedPolicy } =
      registry.get(serverEnvironment.configValueAtom(environment.environmentId)) ??
      environment.serverConfig;
    const plan = planProviderEnvironmentSave({
      providerInstances: settings.providerInstances,
      policy: managedPolicy,
      instanceId,
      os,
      edit,
    });
    setSaveAttempted(true);
    setError(null);
    if (plan.kind === "missing") {
      setError(gt`This provider was removed or replaced on ${{ environment: environment.label }}.`);
    } else if (plan.kind === "managed") {
      setError(plan.reason);
    } else if (plan.kind === "save") {
      void run(plan.mutation).then((saved) => {
        if (saved) close();
      });
    } else {
      setEdit(plan.edit);
    }
  }

  function changeProjectLogin(given: boolean) {
    const { settings } =
      registry.get(serverEnvironment.configValueAtom(environment.environmentId)) ??
      environment.serverConfig;
    const latest = settings.providerInstances[instanceId];
    if (latest === undefined ? entry.instance !== undefined : latest.driver !== driver) {
      setError(gt`This provider was removed or replaced on ${{ environment: environment.label }}.`);
      return;
    }
    void run({
      operation: "upsert",
      instanceId,
      instance: withProjectLogin(latest, driver, given),
    });
  }

  return (
    <View className={divider ? "border-t border-border-subtle" : undefined}>
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={gt`Environment variables of ${{ provider: name }}`}
        accessibilityState={{ expanded: open }}
        onPress={() => (open ? requestClose() : setOpen(true))}
        className="bg-grouped-card"
      >
        <ListRowLayout
          leading={<ProviderIcon provider={driver} iconUrl={entry.iconUrl} size={22} />}
          label={name}
          description={
            variables.length === 0
              ? gt`No variables`
              : gt`${plural({ count: variables.length }, { one: part`${{ count: variables.length }} variable`, other: part`${{ count: variables.length }} variables` })}`
          }
          accessory={
            <SymbolView
              name={open ? "chevron.down" : "chevron.right"}
              size={14}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
          }
        />
      </RowPressable>
      {open ? (
        <View className="min-h-12 flex-row items-center gap-3 px-4 pb-4">
          <View className="min-w-0 flex-1">
            <Text textRole="body" className="text-foreground">
              {projectLogin.title}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted">
              {projectLogin.description}
            </Text>
            {error && edit === null ? (
              <Text accessibilityRole="alert" className="text-danger-foreground">
                {error}
              </Text>
            ) : null}
          </View>
          {canEdit ? (
            <ThemedSwitch
              accessibilityLabel={gt`GitHub login of the project for ${{ provider: name }}`}
              disabled={pending}
              style={{ alignSelf: "center" }}
              value={projectLogin.given}
              onValueChange={changeProjectLogin}
            />
          ) : (
            <Text textRole="body" className="text-foreground-muted">
              {projectLogin.given
                ? gt({ context: "state of a switch" })`On`
                : gt({ context: "state of a switch" })`Off`}
            </Text>
          )}
        </View>
      ) : null}
      {!open ? null : edit === null ? (
        <View className="gap-3 px-4 pb-4">
          {rules.wholeEnvironment ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {rules.reason}
            </Text>
          ) : null}
          {variables.map((variable, index) => (
            <ReadOnlyVariable
              // oxlint-disable-next-line react/no-array-index-key -- The server allows two variables of one name.
              key={`${variable.name}-${index}`}
              variable={variable}
              managedReason={rules.pins(variable.name) ? rules.reason : undefined}
            />
          ))}
        </View>
      ) : (
        <VariablesEditor
          edit={edit}
          rules={rules}
          error={error}
          pending={pending}
          saveAttempted={saveAttempted}
          onChange={(update) => setEdit((current) => current && update(current))}
          onLoadLatest={() =>
            setEdit(
              (current) =>
                current && loadLatestProviderEnvironment(current, variables, rules.sameName),
            )
          }
          onCancel={requestClose}
          onSave={save}
        />
      )}
    </View>
  );
}

function ReadOnlyVariable({
  variable,
  managedReason,
}: {
  readonly variable: ProviderInstanceEnvironmentVariable;
  readonly managedReason: string | undefined;
}) {
  const gt = useGT();
  const summary =
    managedReason ??
    (typeof variable.value !== "string"
      ? gt`Configured from a secret provider`
      : variable.valueRedacted
        ? gt`Sensitive value saved`
        : variable.value === "" || variable.sensitive
          ? gt`No value`
          : variable.value);
  return (
    <View className="gap-0.5">
      <Text className="font-mono text-sm text-foreground">{variable.name}</Text>
      <Text textRole="footnote" className="text-foreground-muted">
        {summary}
      </Text>
    </View>
  );
}

function VariablesEditor({
  edit,
  rules,
  error,
  pending,
  saveAttempted,
  onChange,
  onLoadLatest,
  onCancel,
  onSave,
}: {
  readonly edit: ProviderEnvironmentEdit;
  readonly rules: ProviderEnvironmentRules;
  readonly error: string | null;
  readonly pending: boolean;
  readonly saveAttempted: boolean;
  readonly onChange: (update: (edit: ProviderEnvironmentEdit) => ProviderEnvironmentEdit) => void;
  readonly onLoadLatest: () => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}) {
  const gt = useGT();
  const issues = providerEnvironmentEditIssues(edit, rules);
  const issueText: Record<EnvironmentNameIssue, string> = {
    missing: gt`Enter a name for this variable.`,
    invalid: gt`Use only letters, digits and underscores. The first character cannot be a digit.`,
    tooLong: gt`Use 128 characters or fewer.`,
    managed: rules.reason,
    duplicate: gt`Another variable already has this name.`,
  };
  return (
    <View className="gap-4 pb-4">
      {edit.entries.map(({ row, saved, removed }, index) => {
        if (removed) return null;
        if (saved !== undefined && rules.pins(saved.name)) {
          return (
            <View key={row.id} className="px-4">
              <ReadOnlyVariable variable={saved} managedReason={rules.reason} />
            </View>
          );
        }
        const issue = issues.get(row.id);
        return (
          <VariableFields
            key={row.id}
            row={row}
            number={index + 1}
            disabled={pending}
            issue={
              issue === undefined || (issue === "missing" && !saveAttempted)
                ? null
                : issueText[issue]
            }
            onName={(name) =>
              onChange((current) => updateProviderEnvironmentEntry(current, row.id, { name }))
            }
            onValue={(value) =>
              onChange((current) => updateProviderEnvironmentEntry(current, row.id, { value }))
            }
            onToggleSensitive={() =>
              onChange((current) => toggleProviderEnvironmentEntrySensitive(current, row.id))
            }
            onRemove={() => onChange((current) => removeProviderEnvironmentEntry(current, row.id))}
          />
        );
      })}
      <ListActionRow
        icon="plus"
        label={gt`Add variable`}
        disabled={pending}
        onPress={() => onChange(addProviderEnvironmentEntry)}
      />
      {edit.conflicts.length > 0 ? (
        <View className="items-start gap-2 px-4">
          <Text accessibilityRole="alert" className="text-danger-foreground">
            {gt`Another client also changed ${{ names: edit.conflicts.join(", ") }}. Load the latest variables to continue. This drops your changes to these variables and keeps the others.`}
          </Text>
          <ControlPill
            variant="pill"
            label={gt`Load the latest`}
            disabled={pending}
            onPress={onLoadLatest}
          />
        </View>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" className="px-4 text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <View className="flex-row justify-end gap-2 px-4">
        <ControlPill variant="pill" label={gt`Cancel`} disabled={pending} onPress={onCancel} />
        <ControlPill
          variant="primary"
          label={gt`Save`}
          disabled={pending || edit.conflicts.length > 0 || !hasProviderEnvironmentChanges(edit)}
          onPress={onSave}
        />
      </View>
    </View>
  );
}

function VariableFields({
  row,
  number,
  disabled,
  issue,
  onName,
  onValue,
  onToggleSensitive,
  onRemove,
}: {
  readonly row: EnvironmentDraftRow;
  readonly number: number;
  readonly disabled: boolean;
  readonly issue: string | null;
  readonly onName: (name: string) => void;
  readonly onValue: (value: string) => void;
  readonly onToggleSensitive: () => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const saved = row.valueRedacted === true;
  const reference = typeof row.value !== "string";
  const label = row.name.trim() || String(number);
  return (
    <View className="gap-2 px-4">
      <View className="flex-row items-center gap-2">
        <AppTextInput
          accessibilityLabel={gt`Environment variable name ${{ number }}`}
          accessibilityHint={
            saved ? gt`Enter a new value to rename this variable or make it plain text.` : undefined
          }
          className={saved ? "min-w-0 flex-1 font-mono opacity-55" : "min-w-0 flex-1 font-mono"}
          placeholder={NAME_PLACEHOLDER}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          spellCheck={false}
          editable={!disabled && !saved}
          value={row.name}
          onChangeText={onName}
        />
        <ControlPill
          icon="trash"
          accessibilityLabel={gt`Remove environment variable ${{ name: label }}`}
          disabled={disabled}
          onPress={onRemove}
        />
      </View>
      <SecretTextInput
        accessibilityLabel={gt`Value of environment variable ${{ name: label }}`}
        placeholder={
          reference
            ? gt`Configured from a secret provider. Enter a value to replace it`
            : saved
              ? gt`Saved. Enter a new value to replace it`
              : gt({ context: "placeholder for an environment variable value" })`value`
        }
        value={typeof row.value === "string" ? row.value : ""}
        secret={row.sensitive}
        revealable={false}
        editable={!disabled}
        onChangeText={onValue}
        onSubmitEditing={onValue}
      />
      {reference ? null : (
        <View className="min-h-12 flex-row items-center gap-3">
          <View className="min-w-0 flex-1">
            <Text textRole="body" className="text-foreground">
              {gt`Sensitive`}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted">
              {saved
                ? gt`Enter a new value to rename this variable or make it plain text.`
                : row.sensitive
                  ? gt`Stored separately and hidden after you save.`
                  : gt`Plain text`}
            </Text>
          </View>
          <ThemedSwitch
            accessibilityLabel={gt`Mark environment variable ${{ name: label }} as sensitive`}
            disabled={disabled || saved}
            style={{ alignSelf: "center" }}
            value={row.sensitive}
            onValueChange={onToggleSensitive}
          />
        </View>
      )}
      {issue ? (
        <Text accessibilityRole="alert" className="text-danger-foreground">
          {issue}
        </Text>
      ) : null}
    </View>
  );
}
