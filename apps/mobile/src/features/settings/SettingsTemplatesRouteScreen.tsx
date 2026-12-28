import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import type { StaticScreenProps } from "@react-navigation/native";
import { constitutionRole } from "@deva/client-runtime/state/constitution-role";
import { ROLE_LABELS } from "@deva/client-runtime/state/constitution-role";
import * as Schema from "effect/Schema";
import {
  AuthSettingsWriteScope,
  GOVERNANCE_ROLE_IDS,
  RoleDefinition,
  type EnvironmentId,
  type GovernanceRoleId,
  isLegacyOverridableBuiltInEnvironmentTemplateId,
  DEVA_TOOLKIT_IDS,
  THREAD_HIERARCHY_ROLES,
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
  PROVIDER_TEMPLATE_SUPPRESSION_MATRIX,
  type DevaToolkitId,
  type DevaToolkitVisibility,
  type EnvironmentTemplate,
  type EnvironmentTemplateId,
  type EnvironmentTemplateMode,
  type ProviderSuppressionSupport,
  type ServerSettingsPatch,
} from "@deva/contracts";
import {
  resolveTemplateTitlePreview,
  CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS,
  estimateTemplateStartupBudget,
  listEnvironmentTemplates,
  resolveTemplateToolkitVisibility,
  suggestCustomTemplateId,
} from "@deva/shared/environmentTemplates";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput as RNTextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { TemplatePicker, TemplatePickerRow } from "./TemplatePicker";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsProjectOverridesSection } from "./components/SettingsProjectOverridesSection";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  createCloneTemplateDraft,
  createEditTemplateDraft,
  createEmptyCustomTemplateDraft,
  DEVA_TOOLKIT_LABELS,
  draftToPreviewTemplate,
  formatTemplateCompactBudget,
  formatTemplateStartupBudget,
  planCustomTemplateDeletePatch,
  planCustomTemplateSavePatch,
  PROVIDER_SUPPRESSION_ORDER,
  resolveTemplatesScreenPermissions,
  SUPPRESSION_SUPPORT_LABELS,
  TEMPLATE_MODE_LABELS,
  templateUsesNativeSuppression,
  TOOLKIT_VISIBILITY_LABELS,
  HIERARCHY_ROLE_LABELS,
  validateCustomTemplateDraft,
  type ChildTemplatePolicyMode,
  type CustomTemplateDraft,
} from "./environment-template-helpers";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  managedSettingReason,
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  uniformMobileSetting,
} from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

type TemplatesView =
  | { readonly kind: "picker" }
  | { readonly kind: "list" }
  | { readonly kind: "inspect"; readonly templateId: EnvironmentTemplateId }
  | {
      readonly kind: "edit";
      readonly mode: "create" | "clone" | "edit";
      readonly draft: CustomTemplateDraft;
      readonly error: string | null;
    };

function BadgePill(props: {
  readonly label: string;
  readonly tone?: "neutral" | "primary" | "success" | "warning";
}) {
  const containerClass =
    props.tone === "primary"
      ? "bg-primary/15"
      : props.tone === "success"
        ? "bg-success/15"
        : props.tone === "warning"
          ? "bg-warning/15"
          : "bg-subtle";
  const textClass =
    props.tone === "primary"
      ? "text-primary-text"
      : props.tone === "success"
        ? "text-success-foreground"
        : props.tone === "warning"
          ? "text-warning-foreground"
          : "text-foreground-muted";
  return (
    <View className={cn("rounded-full px-2 py-0.5", containerClass)}>
      <Text className={cn("text-2xs font-t3-medium", textClass)} numberOfLines={1}>
        {props.label}
      </Text>
    </View>
  );
}

function suppressionTone(support: ProviderSuppressionSupport): "success" | "warning" | "neutral" {
  if (support === "enforced") return "success";
  if (support === "partial") return "warning";
  return "neutral";
}

function ProviderSuppressionMatrixSection() {
  const gt = useGT();
  const m = useMessages();
  return (
    <SettingsSection
      title={gt`Provider native suppression`}
      footer={gt`Deva toolkits and Deva-managed MCP servers are strictly enforced server-side on every provider.`}
    >
      {PROVIDER_SUPPRESSION_ORDER.map((driver, index) => {
        const entry = PROVIDER_TEMPLATE_SUPPRESSION_MATRIX[driver];
        return (
          <View
            key={driver}
            className={cn("gap-1.5 px-4 py-3", index > 0 && "border-t border-border-subtle")}
          >
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Text textRole="body" className="font-t3-medium text-foreground">
                {entry.label}
              </Text>
              <View className="flex-row items-center gap-1.5">
                <BadgePill
                  label={gt`MCPs: ${{ status: m(SUPPRESSION_SUPPORT_LABELS[entry.nativeMcps]) }}`}
                  tone={suppressionTone(entry.nativeMcps)}
                />
                <BadgePill
                  label={gt`Skills: ${{ status: m(SUPPRESSION_SUPPORT_LABELS[entry.nativeSkills]) }}`}
                  tone={suppressionTone(entry.nativeSkills)}
                />
              </View>
            </View>
            <Text textRole="footnote" className="text-foreground-muted">
              {entry.summary}
            </Text>
          </View>
        );
      })}
    </SettingsSection>
  );
}

function TemplateListRow(props: {
  readonly template: EnvironmentTemplate;
  readonly isDefault: boolean;
  readonly budgetLabel: string;
  readonly separated: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const modeLabel = m(TEMPLATE_MODE_LABELS[props.template.mode]);
  const titlePreview = resolveTemplateTitlePreview({ template: props.template }).preview;
  const starterPrompt = props.template.starterPrompt?.trim() ?? "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`${{ name: props.template.name }}, ${{ mode: modeLabel }}, ${{ budget: props.budgetLabel }}`}
      onPress={props.onPress}
      className={cn(
        "min-h-16 flex-row items-center gap-3 px-4 py-3 active:opacity-70",
        props.separated && "border-t border-border-subtle",
      )}
    >
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Text textRole="body" className="font-t3-medium text-foreground" numberOfLines={1}>
            {props.template.name}
          </Text>
          <BadgePill
            label={modeLabel}
            tone={props.template.mode === "allowlist" ? "primary" : "neutral"}
          />
          {props.isDefault ? <BadgePill label={gt`Default`} tone="success" /> : null}
        </View>
        <Text textRole="footnote" className="text-foreground-muted">
          {props.budgetLabel}
        </Text>
        {props.template.description.length > 0 ? (
          <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
            {templatePickerDescription(props.template, m)}
          </Text>
        ) : null}
        {titlePreview ? (
          <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
            {titlePreview}
          </Text>
        ) : null}
        {starterPrompt.length > 0 ? (
          <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
            {gt`Starter prompt: ${{ preview: starterPrompt }}`}
          </Text>
        ) : null}
      </View>
      <SymbolView
        name="chevron.right"
        size={14}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );
}

function FormInputRow(props: {
  readonly label: string;
  readonly value: string;
  readonly counter?: string;
  readonly placeholder?: string;
  readonly onChangeText: (value: string) => void;
  readonly disabled?: boolean;
  readonly multiline?: boolean;
  readonly autoCapitalize?: "none" | "sentences";
  readonly separated?: boolean;
}) {
  return (
    <View className={cn("gap-1.5 px-4 py-3", props.separated && "border-t border-border-subtle")}>
      <View className="flex-row items-center justify-between gap-2">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {props.label}
        </Text>
        {props.counter !== undefined ? (
          <Text textRole="footnote" className="text-foreground-muted">
            {props.counter}
          </Text>
        ) : null}
      </View>
      <RNTextInput
        accessibilityLabel={props.label}
        value={props.value}
        editable={!props.disabled}
        multiline={props.multiline}
        autoCapitalize={props.autoCapitalize ?? "sentences"}
        autoCorrect={props.autoCapitalize === "none" ? false : undefined}
        placeholder={props.placeholder}
        placeholderTextColorClassName="accent-foreground-muted"
        onChangeText={props.onChangeText}
        className={cn(
          "font-sans text-base text-foreground",
          props.multiline ? "min-h-16" : "min-h-8",
          props.disabled && "opacity-55",
        )}
      />
    </View>
  );
}

const validDefinition = Schema.is(RoleDefinition);

type Seed = {
  environmentId: EnvironmentId;
  template: EnvironmentTemplate;
  threadRole: GovernanceRoleId;
  prompt: string;
  deny: RoleDefinition["deny"];
};
export function SettingsConstitutionsScreen({
  route,
}: StaticScreenProps<{ seed: Seed } | undefined>) {
  return <SettingsTemplatesRouteScreen seed={route.params?.seed} />;
}

export function SettingsTemplatesRouteScreen({ seed }: { seed?: Seed | undefined }) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const filter = useSettingsEnvironmentFilter();
  const { projectGroups, selectedProjectKey } = filter;
  const selectedTargets = seed
    ? filter.availableTargets.filter((target) => target.environmentId === seed.environmentId)
    : filter.selectedTargets;
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const projectSelected = !seed && selectedProjectKey !== null;
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (selectedProject?.members.map((member) => member.project) ?? []) : null,
  );
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const writeSettings = useSettingsWriter();
  const [pendingWrites, setPendingWrites] = useState(0);

  const hasConnectedSelection = targets.length > 0;
  const reference = targets[0] ?? null;
  const managedDefault = managedSettingReason(targets, ["defaultEnvironmentTemplateId"], m);
  const managedTemplates = managedSettingReason(targets, ["environmentTemplates"], m);
  const { canWriteSettings, canWriteDefaultTemplate, canWriteCustomTemplates } =
    resolveTemplatesScreenPermissions({
      targetEnvironmentIds: targets.map((target) => target.environment.environmentId),
      writableEnvironments,
      projectSelected,
      pendingWrites,
      managedDefaultReason: managedDefault,
      managedTemplatesReason: managedTemplates,
    });

  const uniformDefaultTemplateId = uniformMobileSetting(targets, "defaultEnvironmentTemplateId");
  const allTemplates = reference ? listEnvironmentTemplates(reference.settings) : [];
  const builtInTemplates = allTemplates.filter((template) => template.builtIn === true);
  const customTemplates = allTemplates.filter((template) => template.builtIn !== true);
  const existingIds = new Set(allTemplates.map((template) => template.id));
  const existingCustomIds = new Set(customTemplates.map((template) => template.id));
  const configuredMcpServerNames = reference
    ? Object.keys(reference.settings.mcpServers).sort((left, right) => left.localeCompare(right))
    : [];
  const enabledConfiguredMcpServerNames = reference
    ? Object.entries(reference.settings.mcpServers)
        .filter(([, config]) => config.enabled)
        .map(([name]) => name)
        .sort((left, right) => left.localeCompare(right))
    : [];

  const roles = reference?.settings.threadCustomRoles ?? [];
  const [view, setView] = useState<TemplatesView>(() =>
    seed
      ? {
          kind: "edit",
          mode: "clone",
          error: null,
          draft: {
            ...createCloneTemplateDraft(seed.template, existingIds, configuredMcpServerNames),
            description: templatePickerDescription(seed.template, m),
            role: { baseRole: seed.threadRole, prompt: seed.prompt, deny: seed.deny },
          },
        }
      : { kind: "list" },
  );

  const runScopedWrite = async (patch: ServerSettingsPatch): Promise<boolean> => {
    if (
      !hasConnectedSelection ||
      !targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    ) {
      return false;
    }
    const writes = planMobileScopedSettingsPatch(targets, projectSelected, patch);
    if (writes.length === 0) return false;
    setPendingWrites((count) => count + 1);
    await writeSettings(targets, writes).finally(() => {
      setPendingWrites((count) => count - 1);
    });
    return true;
  };

  const runEnvironmentWrite = async (patch: ServerSettingsPatch): Promise<boolean> => {
    if (
      !hasConnectedSelection ||
      projectSelected ||
      !targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    ) {
      return false;
    }
    const writes = planMobileScopedSettingsPatch(targets, false, patch);
    if (writes.length === 0) return false;
    setPendingWrites((count) => count + 1);
    await writeSettings(targets, writes).finally(() => {
      setPendingWrites((count) => count - 1);
    });
    return true;
  };

  const clearProjectDefaultOverride = async () => {
    if (
      !hasConnectedSelection ||
      !projectSelected ||
      !targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    ) {
      return;
    }
    const writes = planMobileScopedSettingsClear(targets, ["defaultEnvironmentTemplateId"]);
    if (writes.length === 0) return;
    setPendingWrites((count) => count + 1);
    await writeSettings(targets, writes).finally(() => {
      setPendingWrites((count) => count - 1);
    });
  };

  const budgetFor = (template: EnvironmentTemplate) =>
    estimateTemplateStartupBudget({
      template,
      configuredMcpServerNames: enabledConfiguredMcpServerNames,
    });

  const openCreateEditor = () => {
    if (!canWriteCustomTemplates) return;
    setView({
      kind: "edit",
      mode: "create",
      draft: createEmptyCustomTemplateDraft(existingIds),
      error: null,
    });
  };

  const openCloneEditor = (template: EnvironmentTemplate) => {
    if (!canWriteCustomTemplates) return;
    setView({
      kind: "edit",
      mode: "clone",
      draft: {
        ...createCloneTemplateDraft(template, existingIds, configuredMcpServerNames),
        description: templatePickerDescription(template, m),
        role: roles.find((item) => item.id === template.id),
      },
      error: null,
    });
  };

  const openEditEditor = (template: EnvironmentTemplate) => {
    if (!canWriteCustomTemplates || template.builtIn === true) return;
    setView({
      kind: "edit",
      mode: "edit",
      draft: {
        ...createEditTemplateDraft(template, configuredMcpServerNames),
        role: roles.find((role) => role.id === template.id),
      },
      error: null,
    });
  };

  const confirmDeleteTemplate = (template: EnvironmentTemplate) => {
    if (!canWriteCustomTemplates || template.builtIn === true) return;
    void Dialog.confirm({
      title: gt`Delete role?`,
      message: isLegacyOverridableBuiltInEnvironmentTemplateId(template.id)
        ? gt`Threads pinned to ${{ id: template.id }} will use the built-in role with the same ID. This may change which tools they can use.`
        : gt`Remove “${{ name: template.name }}”? Threads referencing it will fall back to Default.`,
      confirmText: gt({ context: "verb, confirm delete" })`Delete`,
      destructive: true,
      onConfirm: () => {
        const patch = planCustomTemplateDeletePatch({
          templateId: template.id,
          allowLegacyBuiltInDelete: existingCustomIds.has(template.id),
          currentDefaultTemplateId: uniformDefaultTemplateId,
        });
        if (patch === null) return;
        void runEnvironmentWrite(patch).then((ok) => {
          if (ok) setView({ kind: "list" });
        });
      },
    });
  };

  const inspectedTemplate =
    view.kind === "inspect"
      ? (allTemplates.find((candidate) => candidate.id === view.templateId) ?? null)
      : null;

  const screenTitle =
    view.kind === "edit"
      ? view.mode === "edit"
        ? gt`Edit role`
        : view.mode === "clone"
          ? gt`Clone role`
          : gt`New role`
      : inspectedTemplate !== null
        ? inspectedTemplate.name
        : gt`Constitutions`;

  const updateDraft = (updater: (draft: CustomTemplateDraft) => CustomTemplateDraft) => {
    setView((current) =>
      current.kind === "edit"
        ? { ...current, draft: updater(current.draft), error: null }
        : current,
    );
  };

  const saveEditor = () => {
    if (view.kind !== "edit" || !canWriteCustomTemplates) return;
    const validation = validateCustomTemplateDraft(view.draft, existingCustomIds, m);
    if (!validation.ok) {
      setView({ ...view, error: validation.error });
      return;
    }
    const { template } = validation;
    const role = view.draft.role;
    const patch = planCustomTemplateSavePatch(template);
    const definition = role ? { ...role, id: template.id, name: template.name } : null;
    if (
      definition &&
      (targets.length !== 1 ||
        !validDefinition(definition) ||
        (view.mode !== "edit" && roles.some((item) => item.id === template.id)))
    ) {
      setView({
        ...view,
        error: gt`Select one machine. Use a unique role ID with letters, digits and hyphens, and a prompt of up to 8,000 characters.`,
      });
      return;
    }
    void runEnvironmentWrite(
      definition
        ? {
            ...patch,
            threadCustomRoles: [...roles.filter((item) => item.id !== template.id), definition],
          }
        : patch,
    ).then((ok) => {
      if (ok) {
        setView({ kind: "inspect", templateId: template.id });
      }
    });
  };

  const headerActions =
    view.kind === "list"
      ? [
          {
            accessibilityLabel: gt`New role`,
            icon: "plus" as const,
            disabled: !canWriteCustomTemplates,
            onPress: openCreateEditor,
          },
        ]
      : [
          {
            accessibilityLabel: gt`Back to Constitutions`,
            icon: "chevron.left" as const,
            onPress: () => setView({ kind: "list" }),
          },
        ];

  const defaultTemplate =
    uniformDefaultTemplateId === null
      ? null
      : (allTemplates.find((template) => template.id === uniformDefaultTemplateId) ?? null);

  if (view.kind === "picker") {
    const back = () => setView({ kind: "list" });
    return (
      <SettingsScreen title={gt`Choose a role`} onBack={back} guardBack>
        <TemplatePicker
          templates={allTemplates}
          selectedId={uniformDefaultTemplateId}
          disabledReason={
            canWriteDefaultTemplate
              ? undefined
              : (managedDefault ?? gt`You cannot change the default role now.`)
          }
          onSelect={(id) => {
            if (canWriteDefaultTemplate) void runScopedWrite({ defaultEnvironmentTemplateId: id });
          }}
          onBack={back}
        />
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen
      title={screenTitle}
      guardBack={false}
      actions={headerActions}
      menus={[environmentMenu]}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {!hasConnectedSelection || reference === null ? (
          <Text className="px-2 text-base text-foreground-muted">
            {projectSelected
              ? gt`Select a project with a checkout on a connected environment.`
              : gt`Use the filter above to select a connected environment.`}
          </Text>
        ) : view.kind === "edit" ? (
          <TemplateEditorBody
            mode={view.mode}
            draft={view.draft}
            error={view.error}
            allTemplates={allTemplates}
            existingIds={existingIds}
            configuredMcpServerNames={configuredMcpServerNames}
            enabledConfiguredMcpServerNames={enabledConfiguredMcpServerNames}
            disabled={!canWriteCustomTemplates}
            onChangeDraft={updateDraft}
            onSave={saveEditor}
            onCancel={() => setView({ kind: "list" })}
            onDelete={
              view.mode === "edit"
                ? () => {
                    const existing = customTemplates.find((item) => item.id === view.draft.id);
                    if (existing) confirmDeleteTemplate(existing);
                  }
                : undefined
            }
          />
        ) : inspectedTemplate !== null ? (
          <TemplateInspectorBody
            template={inspectedTemplate}
            isDefault={uniformDefaultTemplateId === inspectedTemplate.id}
            budget={budgetFor(inspectedTemplate)}
            canWriteCustomTemplates={canWriteCustomTemplates}
            canWriteDefaultTemplate={canWriteDefaultTemplate}
            onBack={() => setView({ kind: "list" })}
            onClone={() => openCloneEditor(inspectedTemplate)}
            onEdit={() => openEditEditor(inspectedTemplate)}
            onSetDefault={() =>
              void runScopedWrite({ defaultEnvironmentTemplateId: inspectedTemplate.id })
            }
            onDelete={() => confirmDeleteTemplate(inspectedTemplate)}
          />
        ) : (
          <>
            {projectSelected ? (
              <SettingsProjectOverridesSection
                projectLabel={selectedProject?.label ?? gt`Unavailable project`}
                hasOverrides={targets.some(
                  (target) => target.sources.defaultEnvironmentTemplateId === "project",
                )}
                pending={pendingWrites > 0}
                disabled={!canWriteSettings}
                onClear={() => void clearProjectDefaultOverride()}
              />
            ) : null}

            <SettingsSection
              title={gt`Default role`}
              footer={
                managedDefault ??
                gt`Applied to new threads unless overridden by a project or thread.`
              }
            >
              <TemplatePickerRow
                label={gt`Default role`}
                value={defaultTemplate?.name ?? gt`Mixed`}
                onPress={() => setView({ kind: "picker" })}
              />
            </SettingsSection>

            <SettingsSection
              title={gt`Built-in presets`}
              footer={gt`Built-in presets are immutable. Tap a preset to inspect its capabilities or clone it into a custom role.`}
            >
              {builtInTemplates.map((template, index) => (
                <TemplateListRow
                  key={template.id}
                  template={template}
                  isDefault={uniformDefaultTemplateId === template.id}
                  budgetLabel={formatTemplateStartupBudget(budgetFor(template), m)}
                  separated={index > 0}
                  onPress={() => setView({ kind: "inspect", templateId: template.id })}
                />
              ))}
            </SettingsSection>

            <SettingsSection
              title={gt`Custom roles`}
              footer={
                managedTemplates ??
                (projectSelected
                  ? gt`Custom roles are environment-wide. Select All projects to create, edit, or delete them.`
                  : undefined)
              }
            >
              {customTemplates.length > 0 ? (
                customTemplates.map((template, index) => (
                  <TemplateListRow
                    key={template.id}
                    template={template}
                    isDefault={uniformDefaultTemplateId === template.id}
                    budgetLabel={formatTemplateStartupBudget(budgetFor(template), m)}
                    separated={index > 0}
                    onPress={() => setView({ kind: "inspect", templateId: template.id })}
                  />
                ))
              ) : (
                <View className="px-4 py-4">
                  <Text textRole="footnote" className="text-foreground-muted">
                    <T>No custom roles yet. Create one or clone a built-in preset.</T>
                  </Text>
                </View>
              )}
              <View className="border-t border-border-subtle px-4 py-3">
                <Button
                  label={gt`New custom role`}
                  icon="plus"
                  tone="secondary"
                  size="compact"
                  fullWidth
                  disabled={!canWriteCustomTemplates}
                  onPress={openCreateEditor}
                />
              </View>
            </SettingsSection>
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function TemplateInspectorBody(props: {
  readonly template: EnvironmentTemplate;
  readonly isDefault: boolean;
  readonly budget: ReturnType<typeof estimateTemplateStartupBudget>;
  readonly canWriteCustomTemplates: boolean;
  readonly canWriteDefaultTemplate: boolean;
  readonly onBack: () => void;
  readonly onClone: () => void;
  readonly onEdit: () => void;
  readonly onSetDefault: () => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { template, budget } = props;
  const titlePreview = resolveTemplateTitlePreview({ template }).preview;
  const starterPrompt = template.starterPrompt?.trim() ?? "";
  const visibility = resolveTemplateToolkitVisibility(template);
  const childPolicyLabel =
    template.allowChildTemplates === "all"
      ? gt`All roles`
      : template.allowChildTemplates === "attenuated"
        ? gt`Attenuated only (same or narrower)`
        : template.allowChildTemplates.length === 0
          ? gt`None`
          : template.allowChildTemplates.join(", ");

  return (
    <>
      <SettingsSection title={gt`Overview`}>
        <View className="gap-2 px-4 py-3">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text textRole="body" className="font-t3-semibold text-foreground">
              {template.name}
            </Text>
            <BadgePill
              label={m(TEMPLATE_MODE_LABELS[template.mode])}
              tone={template.mode === "allowlist" ? "primary" : "neutral"}
            />
            <BadgePill
              label={template.builtIn === true ? gt`Built-in` : gt`Custom`}
              tone="neutral"
            />
            {props.isDefault ? <BadgePill label={gt`Default`} tone="success" /> : null}
          </View>
          <Text textRole="footnote" className="font-mono text-foreground-muted">
            {template.id}
          </Text>
          {template.description.length > 0 ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {templatePickerDescription(template, m)}
            </Text>
          ) : null}
          <View className="mt-1 rounded-xl bg-subtle px-3 py-2">
            <Text textRole="footnote" className="font-t3-medium text-foreground">
              {gt`Estimated startup budget: ${{ budget: formatTemplateStartupBudget(budget, m) }}`}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted">
              <T>
                <Var>{budget.eagerToolkitCount}</Var> eager ·{" "}
                <Var>{budget.deferredToolkitCount}</Var> deferred ·{" "}
                <Var>{budget.hiddenToolkitCount}</Var> hidden toolkits ·{" "}
                <Var>{budget.enabledMcpCount}</Var> MCP servers
              </T>
            </Text>
          </View>
        </View>
        <View className="flex-row flex-wrap gap-2 border-t border-border-subtle px-4 py-3">
          <Button
            label={gt`Clone`}
            icon="doc.on.doc"
            tone="primary"
            size="compact"
            disabled={!props.canWriteCustomTemplates}
            onPress={props.onClone}
          />
          {template.builtIn !== true ? (
            <Button
              label={gt`Edit`}
              icon="pencil"
              tone="secondary"
              size="compact"
              disabled={!props.canWriteCustomTemplates}
              onPress={props.onEdit}
            />
          ) : null}
          {!props.isDefault ? (
            <Button
              label={gt`Set as default`}
              icon="checkmark"
              tone="secondary"
              size="compact"
              disabled={!props.canWriteDefaultTemplate}
              onPress={props.onSetDefault}
            />
          ) : null}
          {template.builtIn !== true ? (
            <Button
              label={gt`Delete`}
              icon="trash"
              tone="danger"
              size="compact"
              disabled={!props.canWriteCustomTemplates}
              onPress={props.onDelete}
            />
          ) : null}
        </View>
      </SettingsSection>

      {titlePreview || template.hierarchyRole ? (
        <SettingsSection title={gt`Thread naming`}>
          <View className="gap-1 px-4 py-3">
            {template.hierarchyRole ? (
              <Text textRole="footnote">{m(HIERARCHY_ROLE_LABELS[template.hierarchyRole])}</Text>
            ) : null}
            {titlePreview ? (
              <Text textRole="footnote" selectable>
                {titlePreview}
              </Text>
            ) : null}
          </View>
        </SettingsSection>
      ) : null}
      {starterPrompt.length > 0 ? (
        <SettingsSection
          title={gt`Starter prompt`}
          footer={gt`Advisory only. Deva prepends this text on the first turn of a thread. It never grants tools, skills, or permissions.`}
        >
          <View className="px-4 py-3">
            <Text textRole="footnote" className="text-foreground" selectable>
              {starterPrompt}
            </Text>
          </View>
        </SettingsSection>
      ) : null}

      <SettingsSection title={gt`Deva toolkits`}>
        {DEVA_TOOLKIT_IDS.map((toolkitId, index) => {
          const mode = visibility[toolkitId];
          return (
            <View
              key={toolkitId}
              className={cn(
                "min-h-12 flex-row items-center justify-between gap-2 px-4 py-2.5",
                index > 0 && "border-t border-border-subtle",
              )}
            >
              <Text textRole="body" className="text-foreground">
                {m(DEVA_TOOLKIT_LABELS[toolkitId])}
              </Text>
              <BadgePill
                label={m(TOOLKIT_VISIBILITY_LABELS[mode])}
                tone={mode === "eager" ? "primary" : mode === "deferred" ? "success" : "neutral"}
              />
            </View>
          );
        })}
      </SettingsSection>

      <SettingsSection title={gt`MCP servers & skills`}>
        <View className="gap-2 px-4 py-3">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            <T>Allowed MCP servers</T>
          </Text>
          <Text textRole="body" className="text-foreground">
            {template.mode === "inherit"
              ? gt`Inherits all configured MCP servers`
              : template.mcpServers.length > 0
                ? template.mcpServers.join(", ")
                : gt`None`}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {template.suppressNativeMcps
              ? gt`Native provider MCP servers: Suppressed where supported`
              : gt`Native provider MCP servers: Allowed`}
          </Text>
        </View>
        <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            <T>Skills</T>
          </Text>
          <Text textRole="footnote" className="text-foreground">
            {template.skills.includeNativeSkills
              ? gt`Native provider skills: Included`
              : gt`Native provider skills: Suppressed where supported`}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt`Allowed skill names: ${{
              list:
                template.skills.allowlist.length > 0
                  ? template.skills.allowlist.join(", ")
                  : gt`None`,
            }}`}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt`Allowed skill tags: ${{
              list: template.skills.tags.length > 0 ? template.skills.tags.join(", ") : gt`None`,
            }}`}
          </Text>
        </View>
        <View className="gap-1 border-t border-border-subtle px-4 py-3">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            <T>Child roles</T>
          </Text>
          <Text textRole="body" className="text-foreground">
            {childPolicyLabel}
          </Text>
        </View>
      </SettingsSection>

      {templateUsesNativeSuppression(template) ? <ProviderSuppressionMatrixSection /> : null}

      <View className="px-1">
        <Button
          label={gt`Back to Constitutions`}
          tone="text"
          size="compact"
          onPress={props.onBack}
        />
      </View>
    </>
  );
}

function TemplateEditorBody(props: {
  readonly mode: "create" | "clone" | "edit";
  readonly draft: CustomTemplateDraft;
  readonly error: string | null;
  readonly allTemplates: ReadonlyArray<EnvironmentTemplate>;
  readonly existingIds: ReadonlySet<string>;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly enabledConfiguredMcpServerNames: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChangeDraft: (updater: (draft: CustomTemplateDraft) => CustomTemplateDraft) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  readonly onDelete?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { draft } = props;
  const previewTemplate = draftToPreviewTemplate(draft);
  const naming = resolveTemplateTitlePreview({ template: previewTemplate });
  const roleDefaults =
    draft.hierarchyRole && CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS[draft.hierarchyRole];
  const liveBudget = estimateTemplateStartupBudget({
    template: previewTemplate,
    configuredMcpServerNames: props.enabledConfiguredMcpServerNames,
  });

  const handleNameChange = (name: string) => {
    props.onChangeDraft((current) => ({
      ...current,
      name,
      id:
        current.idLocked || current.idTouched
          ? current.id
          : suggestCustomTemplateId(name, props.existingIds),
    }));
  };

  const handleModeChange = (mode: EnvironmentTemplateMode) => {
    props.onChangeDraft((current) => ({ ...current, mode }));
  };

  const handleToolkitVisibilityChange = (
    toolkitId: DevaToolkitId,
    visibility: DevaToolkitVisibility,
  ) => {
    props.onChangeDraft((current) => ({
      ...current,
      devaToolkits: { ...current.devaToolkits, [toolkitId]: visibility },
    }));
  };

  const toggleMcpServer = (serverName: string, enabled: boolean) => {
    props.onChangeDraft((current) => {
      const set = new Set(current.mcpServers);
      if (enabled) set.add(serverName);
      else set.delete(serverName);
      return {
        ...current,
        mcpServers: [...set].sort((left, right) => left.localeCompare(right)),
      };
    });
  };

  const toggleAllowedChildTemplate = (templateId: string) => {
    props.onChangeDraft((current) => {
      const set = new Set(current.allowedChildTemplateIds);
      if (set.has(templateId)) set.delete(templateId);
      else set.add(templateId);
      return {
        ...current,
        allowedChildTemplateIds: [...set].sort((left, right) => left.localeCompare(right)),
      };
    });
  };

  return (
    <>
      <View className="rounded-2xl bg-grouped-card px-4 py-3">
        <View className="flex-row items-center justify-between gap-2">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            <T>Estimated startup budget</T>
          </Text>
          <BadgePill label={formatTemplateCompactBudget(liveBudget, m)} tone="primary" />
        </View>
        <Text textRole="body" className="mt-1 font-t3-semibold text-foreground">
          {formatTemplateStartupBudget(liveBudget, m)}
        </Text>
        <Text textRole="footnote" className="mt-0.5 text-foreground-muted">
          <T>
            <Var>{liveBudget.eagerToolkitCount}</Var> eager ·{" "}
            <Var>{liveBudget.deferredToolkitCount}</Var> deferred ·{" "}
            <Var>{liveBudget.hiddenToolkitCount}</Var> hidden toolkits ·{" "}
            <Var>{liveBudget.enabledMcpCount}</Var> MCP servers
          </T>
        </Text>
      </View>

      {props.error ? (
        <View className="rounded-2xl bg-danger/15 px-4 py-3">
          <Text accessibilityRole="alert" textRole="footnote" className="text-danger-foreground">
            {props.error}
          </Text>
        </View>
      ) : null}

      <SettingsSection title={gt`Identity`}>
        <FormInputRow
          label={gt`Name`}
          value={draft.name}
          placeholder={gt`e.g. Frontend Reviewer`}
          disabled={props.disabled}
          onChangeText={handleNameChange}
        />
        <FormInputRow
          label={gt`Role ID`}
          value={draft.id}
          placeholder="frontend-reviewer"
          autoCapitalize="none"
          disabled={props.disabled || draft.idLocked}
          separated
          onChangeText={(id) =>
            props.onChangeDraft((current) => ({ ...current, id, idTouched: true }))
          }
        />
        <FormInputRow
          label={gt`Description`}
          value={draft.description}
          placeholder={gt`What this role is designed for`}
          multiline
          disabled={props.disabled}
          separated
          onChangeText={(description) =>
            props.onChangeDraft((current) => ({ ...current, description }))
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Role`}>
        <View className="flex-row flex-wrap gap-2 px-4 py-3">
          {GOVERNANCE_ROLE_IDS.map((baseRole) => (
            <Chip
              key={baseRole}
              label={m(ROLE_LABELS[baseRole])}
              selected={
                baseRole ===
                (draft.role?.baseRole ?? constitutionRole(previewTemplate, null).threadRole)
              }
              disabled={props.disabled}
              onPress={() =>
                props.onChangeDraft((current) => ({
                  ...current,
                  role: {
                    baseRole,
                    prompt: current.role?.prompt ?? "",
                    deny: current.role?.deny ?? [],
                  },
                }))
              }
            />
          ))}
        </View>
        <FormInputRow
          label={gt`Role prompt`}
          value={draft.role?.prompt ?? ""}
          placeholder={gt`Use the role default`}
          multiline
          disabled={props.disabled}
          onChangeText={(prompt) =>
            props.onChangeDraft((current) => ({
              ...current,
              role: {
                prompt,
                baseRole:
                  current.role?.baseRole ?? constitutionRole(previewTemplate, null).threadRole,
                deny: current.role?.deny ?? [],
              },
            }))
          }
        />
      </SettingsSection>
      <SettingsSection
        title={gt`Rules for this thread`}
        footer={gt`Each thread keeps its own instructions and merge rules.`}
      >
        <Text className="px-4 py-3">{gt`Merge rules`}</Text>
      </SettingsSection>
      <Text className="font-t3-semibold">{gt`Tools and skills`}</Text>
      <SettingsSection
        title={gt`Capability mode`}
        footer={
          draft.mode === "allowlist"
            ? gt`Default-deny: only explicitly enabled toolkits, MCP servers, and skills are exposed.`
            : gt`Inherits all configured MCP servers, toolkits, and native skills unless explicitly hidden.`
        }
      >
        <View className="px-4 py-3">
          <SegmentedControl<EnvironmentTemplateMode>
            selected={draft.mode}
            options={[
              { value: "allowlist", label: m(TEMPLATE_MODE_LABELS.allowlist) },
              { value: "inherit", label: m(TEMPLATE_MODE_LABELS.inherit) },
            ]}
            onSelect={handleModeChange}
          />
        </View>
      </SettingsSection>

      <SettingsSection title={gt`Deva toolkits`}>
        {DEVA_TOOLKIT_IDS.map((toolkitId, index) => (
          <View
            key={toolkitId}
            className={cn("gap-2 px-4 py-3", index > 0 && "border-t border-border-subtle")}
          >
            <Text textRole="body" className="text-foreground">
              {m(DEVA_TOOLKIT_LABELS[toolkitId])}
            </Text>
            {toolkitId === "routing" && (
              <Text className="text-sm text-foreground-muted">
                <T>Suggest a thread or role for a prompt.</T>
              </Text>
            )}
            <SegmentedControl<DevaToolkitVisibility>
              size="compact"
              selected={draft.devaToolkits[toolkitId]}
              options={[
                { value: "eager", label: m(TOOLKIT_VISIBILITY_LABELS.eager) },
                { value: "deferred", label: m(TOOLKIT_VISIBILITY_LABELS.deferred) },
                { value: "hidden", label: m(TOOLKIT_VISIBILITY_LABELS.hidden) },
              ]}
              onSelect={(visibility) => handleToolkitVisibilityChange(toolkitId, visibility)}
            />
          </View>
        ))}
      </SettingsSection>

      <SettingsSection title={gt`Allowed MCP servers`}>
        <SettingsSwitchRow
          icon="cable.connector"
          label={gt`Suppress native provider MCP servers`}
          subtitle={gt`Disable provider-native MCP servers where supported.`}
          value={draft.suppressNativeMcps}
          disabled={props.disabled}
          onValueChange={(suppressNativeMcps) =>
            props.onChangeDraft((current) => ({ ...current, suppressNativeMcps }))
          }
        />
        <View className="border-t border-border-subtle">
          <SettingsSwitchRow
            icon="wrench.and.screwdriver"
            label={gt`Extended workspace tools`}
            subtitle={gt`Show project, theme, preference, MCP server, and attachment upload tools in enabled toolkits.`}
            value={draft.extendedTools}
            disabled={props.disabled}
            onValueChange={(extendedTools) =>
              props.onChangeDraft((current) => ({ ...current, extendedTools }))
            }
          />
        </View>
        {draft.mode === "allowlist" ? (
          <>
            {props.configuredMcpServerNames.map((serverName) => (
              <View key={serverName} className="border-t border-border-subtle">
                <SettingsSwitchRow
                  icon="server.rack"
                  label={serverName}
                  value={draft.mcpServers.includes(serverName)}
                  disabled={props.disabled}
                  onValueChange={(enabled) => toggleMcpServer(serverName, enabled)}
                />
              </View>
            ))}
            <FormInputRow
              label={gt`Additional allowed MCP servers`}
              value={draft.extraMcpServersText}
              // oxlint-disable-next-line deva/no-untranslated-copy -- MCP server identifier examples
              placeholder="github, postgres"
              autoCapitalize="none"
              disabled={props.disabled}
              separated
              onChangeText={(extraMcpServersText) =>
                props.onChangeDraft((current) => ({ ...current, extraMcpServersText }))
              }
            />
          </>
        ) : null}
      </SettingsSection>

      <SettingsSection title={gt`Skills`}>
        <SettingsSwitchRow
          icon="wrench.and.screwdriver"
          label={gt`Include native provider skills`}
          subtitle={gt`Allow provider-discovered user and workspace skills.`}
          value={draft.includeNativeSkills}
          disabled={props.disabled}
          onValueChange={(includeNativeSkills) =>
            props.onChangeDraft((current) => ({ ...current, includeNativeSkills }))
          }
        />
        <FormInputRow
          label={gt`Allowed skill names (comma-separated)`}
          value={draft.skillsAllowlistText}
          placeholder="test-t3-app, agent-browser"
          autoCapitalize="none"
          disabled={props.disabled}
          separated
          onChangeText={(skillsAllowlistText) =>
            props.onChangeDraft((current) => ({ ...current, skillsAllowlistText }))
          }
        />
        <FormInputRow
          label={gt`Allowed skill tags (comma-separated)`}
          value={draft.skillsTagsText}
          // oxlint-disable-next-line deva/no-untranslated-copy -- skill tag examples
          placeholder="coding, testing"
          autoCapitalize="none"
          disabled={props.disabled}
          separated
          onChangeText={(skillsTagsText) =>
            props.onChangeDraft((current) => ({ ...current, skillsTagsText }))
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Child roles`}>
        <View className="gap-3 px-4 py-3">
          <SegmentedControl<ChildTemplatePolicyMode>
            selected={draft.childPolicyMode}
            options={[
              { value: "attenuated", label: gt`Attenuated only` },
              { value: "all", label: gt`All roles` },
              { value: "specific", label: gt`Specific roles` },
            ]}
            onSelect={(childPolicyMode) =>
              props.onChangeDraft((current) => ({ ...current, childPolicyMode }))
            }
          />
          {draft.childPolicyMode === "specific" ? (
            <View className="flex-row flex-wrap gap-2">
              {props.allTemplates.map((candidate) => (
                <Chip
                  key={candidate.id}
                  label={candidate.name}
                  selected={draft.allowedChildTemplateIds.includes(candidate.id)}
                  disabled={props.disabled}
                  onPress={() => toggleAllowedChildTemplate(candidate.id)}
                />
              ))}
            </View>
          ) : null}
        </View>
      </SettingsSection>
      <SettingsSection
        title={gt`Thread naming`}
        footer={naming.preview ? gt`Title preview: ${{ title: naming.preview }}` : undefined}
      >
        <View className="gap-2 px-4 py-3">
          <Text textRole="footnote">
            <T>Default hierarchy role</T>
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {[undefined, ...THREAD_HIERARCHY_ROLES].map((hierarchyRole) => (
              <Chip
                key={hierarchyRole ?? "none"}
                label={hierarchyRole ? m(HIERARCHY_ROLE_LABELS[hierarchyRole]) : gt`None`}
                selected={draft.hierarchyRole === hierarchyRole}
                disabled={props.disabled}
                onPress={() => props.onChangeDraft((current) => ({ ...current, hierarchyRole }))}
              />
            ))}
          </View>
        </View>
        <FormInputRow
          label={gt`Title prefix`}
          value={draft.titlePrefix}
          placeholder={roleDefaults?.titlePrefix ?? ""}
          disabled={props.disabled}
          separated
          onChangeText={(titlePrefix) =>
            props.onChangeDraft((current) => ({ ...current, titlePrefix }))
          }
        />
        <FormInputRow
          label={gt`Title pattern`}
          value={draft.titlePattern}
          placeholder={
            roleDefaults?.titlePattern ??
            CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.build?.titlePattern ??
            ""
          }
          disabled={props.disabled}
          separated
          onChangeText={(titlePattern) =>
            props.onChangeDraft((current) => ({ ...current, titlePattern }))
          }
        />
      </SettingsSection>
      <SettingsSection
        title={gt`Starter prompt`}
        footer={gt`Advisory only. Deva prepends this text on the first turn of a thread. It never grants tools, skills, or permissions.`}
      >
        <FormInputRow
          label={gt`Starter prompt (optional)`}
          value={draft.starterPrompt}
          counter={gt`${{ count: draft.starterPrompt.trim().length.toLocaleString("en-US") }} / ${{ max: ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS.toLocaleString("en-US") }}`}
          placeholder={gt`Guidance for the agent at the start of each thread`}
          multiline
          disabled={props.disabled}
          onChangeText={(starterPrompt) =>
            props.onChangeDraft((current) => ({ ...current, starterPrompt }))
          }
        />
      </SettingsSection>

      {draft.suppressNativeMcps || !draft.includeNativeSkills ? (
        <ProviderSuppressionMatrixSection />
      ) : null}

      <View className="gap-2.5">
        <Button
          label={props.mode === "edit" ? gt`Save changes` : gt`Create role`}
          tone="primary"
          fullWidth
          disabled={props.disabled}
          onPress={props.onSave}
        />
        <Button label={gt`Cancel`} tone="secondary" fullWidth onPress={props.onCancel} />
        {props.onDelete ? (
          <Button
            label={gt`Delete role`}
            icon="trash"
            tone="danger"
            fullWidth
            disabled={props.disabled}
            onPress={props.onDelete}
          />
        ) : null}
      </View>
    </>
  );
}
