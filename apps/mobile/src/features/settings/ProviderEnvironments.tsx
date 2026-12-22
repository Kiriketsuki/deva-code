import {
  addProviderEnvironmentEntry,
  type EnvironmentDraftRow,
  type EnvironmentNameIssue,
  hasProviderEnvironmentChanges,
  maskEnvironmentDraftSecrets,
  planProviderEnvironmentSave,
  type ProviderEnvironmentEdit,
  providerEnvironmentEditIssues,
  providerEnvironmentLocks,
  reconcileProviderEnvironmentEdit,
  removeProviderEnvironmentEntry,
  seedProviderEnvironmentEdit,
  toggleProviderEnvironmentEntrySensitive,
  updateProviderEnvironmentEntry,
} from "@deva/client-runtime/provider-environment";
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
const NO_NAMES: ReadonlySet<string> = new Set();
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
          key={entry.instanceId}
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
  const locks = providerEnvironmentLocks(
    environment.serverConfig.managedPolicy,
    instanceId,
    driver,
    m,
  );
  const editable = canEdit && !locks?.wholeEnvironment;
  // The draft can hold a typed secret, so it exists only while the editor is open. A save in
  // flight keeps it as sent: its own echo would read as another client's change.
  const edit =
    !open || !editable
      ? null
      : storedEdit === null
        ? seedProviderEnvironmentEdit(variables)
        : pending
          ? storedEdit
          : reconcileProviderEnvironmentEdit(storedEdit, variables);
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
      driver,
      edit,
    });
    setSaveAttempted(true);
    setError(null);
    if (plan.kind === "missing") {
      setError(gt`This provider no longer exists on ${{ environment: environment.label }}.`);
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
      {!open ? null : edit === null ? (
        <View className="gap-3 px-4 pb-4">
          {locks?.wholeEnvironment ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {locks.reason}
            </Text>
          ) : null}
          {variables.map((variable, index) => (
            <ReadOnlyVariable
              // oxlint-disable-next-line react/no-array-index-key -- The server allows two variables of one name.
              key={`${variable.name}-${index}`}
              variable={variable}
              managedReason={locks?.environmentNames.has(variable.name) ? locks.reason : undefined}
            />
          ))}
        </View>
      ) : (
        <VariablesEditor
          edit={edit}
          pinnedNames={locks?.environmentNames ?? NO_NAMES}
          pinnedReason={locks?.reason ?? ""}
          error={error === null ? null : maskEnvironmentDraftSecrets(edit, error)}
          pending={pending}
          saveAttempted={saveAttempted}
          onChange={(update) => setEdit((current) => current && update(current))}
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
  pinnedNames,
  pinnedReason,
  error,
  pending,
  saveAttempted,
  onChange,
  onCancel,
  onSave,
}: {
  readonly edit: ProviderEnvironmentEdit;
  readonly pinnedNames: ReadonlySet<string>;
  readonly pinnedReason: string;
  readonly error: string | null;
  readonly pending: boolean;
  readonly saveAttempted: boolean;
  readonly onChange: (update: (edit: ProviderEnvironmentEdit) => ProviderEnvironmentEdit) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}) {
  const gt = useGT();
  const issues = providerEnvironmentEditIssues(edit, pinnedNames);
  const issueText: Record<EnvironmentNameIssue, string> = {
    missing: gt`Enter a name for this variable.`,
    invalid: gt`Use only letters, digits and underscores. The first character cannot be a digit.`,
    tooLong: gt`Use 128 characters or fewer.`,
    managed: pinnedReason,
    duplicate: gt`Another variable already has this name.`,
  };
  return (
    <View className="gap-4 pb-4">
      {edit.entries.map(({ row, saved, removed }, index) => {
        if (removed) return null;
        if (saved !== undefined && pinnedNames.has(saved.name)) {
          return (
            <View key={row.id} className="px-4">
              <ReadOnlyVariable variable={saved} managedReason={pinnedReason} />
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
      {edit.dropped.length > 0 ? (
        <Text accessibilityRole="alert" className="px-4 text-danger-foreground">
          {gt`Another client deleted ${{ names: edit.dropped.join(", ") }}, so your change to it was not kept.`}
        </Text>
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
          disabled={pending || !hasProviderEnvironmentChanges(edit)}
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
        // Hides the text again when the variable turns sensitive.
        key={row.sensitive ? "sensitive" : "plain"}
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
