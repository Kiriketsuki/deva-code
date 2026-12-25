import type {
  CentralSkillRoot,
  CentralSkillRootStatus,
  CentralSkillSummary,
  EnvironmentId,
  SkillSourceKind,
  SkillsReadResult,
  SkillsRegistryListResult,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { useRef, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

type SourceFilter = "all" | SkillSourceKind;

const IDLE_SKILLS_ATOM: Atom.Atom<AsyncResult.AsyncResult<SkillsRegistryListResult, never>> =
  Atom.make(AsyncResult.initial<SkillsRegistryListResult, never>());

const SOURCE_LABELS: Readonly<Record<SkillSourceKind, string | Msg>> = {
  project: msg({ context: "skill source badge" })`Project`,
  central: msg({ context: "skill source badge" })`Central`,
  native: msg({ context: "skill source badge" })`Native`,
};

const SOURCE_FILTER_ORDER: ReadonlyArray<SourceFilter> = ["all", "project", "central", "native"];

const SOURCE_FILTER_LABELS: Readonly<Record<SourceFilter, string | Msg>> = {
  all: msg({ context: "skill source filter" })`All`,
  project: msg({ context: "skill source badge" })`Project`,
  central: msg({ context: "skill source badge" })`Central`,
  native: msg({ context: "skill source badge" })`Native`,
};

function customRootsFromSettings(roots: ReadonlyArray<CentralSkillRoot>): CentralSkillRoot[] {
  return roots.map((root) => ({
    path: root.path,
    enabled: root.enabled,
    ...(root.label ? { label: root.label } : {}),
  }));
}

function toggleDisabledSkill(
  current: ReadonlyArray<string>,
  skillName: string,
  enabled: boolean,
): string[] {
  const target = skillName.trim().toLowerCase();
  const next = current.filter((entry) => entry.trim().toLowerCase() !== target);
  if (!enabled) {
    next.push(skillName);
  }
  return next;
}

function skillMatchesFilter(
  skill: CentralSkillSummary,
  query: string,
  sourceFilter: SourceFilter,
): boolean {
  if (sourceFilter !== "all" && skill.source !== sourceFilter) {
    return false;
  }
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return (
    skill.name.toLowerCase().includes(needle) ||
    (skill.description?.toLowerCase().includes(needle) ?? false) ||
    skill.tags.some((tag) => tag.toLowerCase().includes(needle)) ||
    skill.triggers.some((trigger) => trigger.toLowerCase().includes(needle)) ||
    skill.source.toLowerCase().includes(needle)
  );
}

export function SettingsSkillsRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const insets = useSafeAreaInsets();
  const activeTarget = selectedTargets[0] ?? null;

  return (
    <SettingsScreen title={gt`Skills`} menus={[environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {activeTarget === null ? (
          <Text className="text-foreground-muted">
            <T>Select a connected environment.</T>
          </Text>
        ) : (
          <EnvironmentSkillsSections
            key={activeTarget.environmentId}
            environmentId={activeTarget.environmentId}
            environmentLabel={activeTarget.label}
          />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function EnvironmentSkillsSections({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canListSkills = useAtomValue(
    serverEnvironment.skillsRegistryList.permissionAtom(environmentId),
  );
  const canUpdateRoots = useAtomValue(
    serverEnvironment.skillsRootsUpdate.permissionAtom(environmentId),
  );
  const canReadSkill = useAtomValue(serverEnvironment.skillsRead.permissionAtom(environmentId));
  const canWriteSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );

  const catalogResult = useAtomValue(
    canListSkills
      ? serverEnvironment.skillsRegistryCatalog({ environmentId, input: {} })
      : IDLE_SKILLS_ATOM,
  );
  const reloadSkills = useAtomCommand(serverEnvironment.skillsRegistryList);
  const updateRoots = useAtomCommand(serverEnvironment.skillsRootsUpdate);
  const readSkill = useAtomCommand(serverEnvironment.skillsRead);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);

  const [newRootPath, setNewRootPath] = useState("");
  const [newRootLabel, setNewRootLabel] = useState("");
  const [isReloading, setIsReloading] = useState(false);
  const [isSavingRoots, setIsSavingRoots] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<TextInputInstance | null>(null);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [inspectedSkill, setInspectedSkill] = useState<CentralSkillSummary | null>(null);
  const [inspectedResult, setInspectedResult] = useState<SkillsReadResult | null>(null);
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const inspectRequestRef = useRef(0);

  const catalog = catalogResult._tag === "Success" ? catalogResult.value : null;
  const catalogLoading = canListSkills && catalogResult._tag === "Initial";
  const catalogFailed = canListSkills && catalogResult._tag === "Failure";
  const roots = catalog?.roots ?? [];
  const skills = catalog?.skills ?? [];
  const configuredRoots = settings?.centralSkillRoots ?? [];
  const disabledSkills = settings?.disabledSkills ?? [];
  const filteredSkills = skills.filter((skill) =>
    skillMatchesFilter(skill, searchQuery, sourceFilter),
  );

  const handleReload = async () => {
    if (!canListSkills || isReloading) return;
    setIsReloading(true);
    const result = await reloadSkills({ environmentId, input: { reload: true } });
    setIsReloading(false);
    if (result._tag === "Failure") {
      Dialog.alert(gt`Could not reload skills`);
    }
  };

  const commitRoots = async (nextRoots: ReadonlyArray<CentralSkillRoot>) => {
    if (!canUpdateRoots || isSavingRoots) return false;
    setIsSavingRoots(true);
    const result = await updateRoots({ environmentId, input: { roots: [...nextRoots] } });
    setIsSavingRoots(false);
    if (result._tag === "Failure") {
      Dialog.alert(gt`Could not update skill roots`);
      return false;
    }
    return true;
  };

  const handleAddRoot = async () => {
    const trimmedPath = newRootPath.trim();
    if (!trimmedPath) return;
    const trimmedLabel = newRootLabel.trim();
    const existing = customRootsFromSettings(configuredRoots);
    if (existing.some((root) => root.path === trimmedPath)) {
      Dialog.alert(gt`That skill root is already configured`);
      return;
    }
    const nextRoot: CentralSkillRoot = {
      path: trimmedPath,
      enabled: true,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
    };
    const ok = await commitRoots([...existing, nextRoot]);
    if (ok) {
      setNewRootPath("");
      setNewRootLabel("");
    }
  };

  const handleToggleRoot = async (targetPath: string, enabled: boolean) => {
    const next = customRootsFromSettings(configuredRoots).map((root) =>
      root.path === targetPath ? { ...root, enabled } : root,
    );
    await commitRoots(next);
  };

  const handleRemoveRoot = async (targetPath: string) => {
    const next = customRootsFromSettings(configuredRoots).filter(
      (root) => root.path !== targetPath,
    );
    await commitRoots(next);
  };

  const handleToggleSkill = async (skill: CentralSkillSummary, enabled: boolean) => {
    if (!canWriteSettings || settings === null) return;
    const nextDisabled = toggleDisabledSkill(disabledSkills, skill.name, enabled);
    const result = await updateSettings({
      environmentId,
      input: { patch: { disabledSkills: nextDisabled } },
    });
    if (result._tag === "Failure") {
      Dialog.alert(gt`Could not update skill status`);
    }
  };

  const loadSkillFile = async (skill: CentralSkillSummary, relativePath?: string) => {
    if (!canReadSkill) return;
    const requestId = inspectRequestRef.current + 1;
    inspectRequestRef.current = requestId;
    setInspectedSkill(skill);
    setInspectedPath(relativePath ?? null);
    setInspectLoading(true);
    setInspectError(null);
    const result = await readSkill({
      environmentId,
      input: {
        id: skill.id,
        ...(relativePath ? { relativePath } : {}),
      },
    });
    if (inspectRequestRef.current !== requestId) return;
    setInspectLoading(false);
    if (result._tag === "Success") {
      setInspectedResult(result.value);
    } else {
      setInspectedResult(null);
      setInspectError(gt`Could not read skill file.`);
    }
  };

  const closeInspector = () => {
    inspectRequestRef.current += 1;
    setInspectedSkill(null);
    setInspectedResult(null);
    setInspectedPath(null);
    setInspectError(null);
    setInspectLoading(false);
  };

  return (
    <>
      <SettingsSection
        title={gt`Central skill roots`}
        footer={gt`Project skills override central skills, which override native provider skills on ${{ environment: environmentLabel }}.`}
      >
        {!canListSkills ? (
          <View className="gap-1 p-4">
            <Text className="text-base text-foreground">
              <T>Permission required</T>
            </Text>
            <Text className="text-sm text-foreground-muted">
              <T>This session lacks permission to read the skills registry.</T>
            </Text>
          </View>
        ) : (
          <>
            {roots.map((root) => (
              <SkillRootCardRow
                key={`${root.builtIn ? "builtin" : "custom"}:${root.path}`}
                root={root}
                canUpdateRoots={canUpdateRoots}
                isSavingRoots={isSavingRoots}
                onToggle={handleToggleRoot}
                onRemove={handleRemoveRoot}
              />
            ))}
            {roots.length === 0 && !catalogLoading && !catalogFailed ? (
              <View className="p-4">
                <Text className="text-sm text-foreground-muted">
                  <T>No skill roots reported yet.</T>
                </Text>
              </View>
            ) : null}
            <View className="gap-2.5 p-4">
              <TextInput
                accessibilityLabel={gt`Skill root path`}
                placeholder={gt`/path/to/skills`}
                autoCapitalize="none"
                autoCorrect={false}
                editable={canUpdateRoots && !isSavingRoots}
                value={newRootPath}
                onChangeText={setNewRootPath}
                className="rounded-xl border border-border bg-input px-3 py-2.5 text-base text-foreground"
              />
              <TextInput
                accessibilityLabel={gt`Skill root label`}
                placeholder={gt`Optional label`}
                editable={canUpdateRoots && !isSavingRoots}
                value={newRootLabel}
                onChangeText={setNewRootLabel}
                className="rounded-xl border border-border bg-input px-3 py-2.5 text-base text-foreground"
              />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label={gt`Add root`}
                  icon="folder.badge.plus"
                  size="compact"
                  tone="primary"
                  disabled={!canUpdateRoots || isSavingRoots || newRootPath.trim().length === 0}
                  loading={isSavingRoots}
                  onPress={() => void handleAddRoot()}
                />
                <Button
                  label={gt`Reload`}
                  icon="arrow.clockwise"
                  size="compact"
                  tone="secondary"
                  disabled={!canListSkills || isReloading}
                  loading={isReloading}
                  onPress={() => void handleReload()}
                />
              </View>
            </View>
          </>
        )}
      </SettingsSection>

      <SettingsSection title={gt`Loaded skills`}>
        <View className="gap-3 p-4">
          <SearchField
            inputRef={searchInputRef}
            autoFocus={false}
            accessibilityLabel={gt`Search skills`}
            clearAccessibilityLabel={gt`Clear skill search`}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={gt`Search skills`}
          />
          <SegmentedControl
            options={SOURCE_FILTER_ORDER.map((value) => ({
              value,
              label: m(SOURCE_FILTER_LABELS[value]),
            }))}
            selected={sourceFilter}
            onSelect={setSourceFilter}
          />
        </View>

        {catalogLoading ? (
          <View className="flex-row items-center gap-2 p-4">
            <AppActivityIndicator />
            <Text className="text-sm text-foreground-muted">
              <T>Loading skills…</T>
            </Text>
          </View>
        ) : null}

        {catalogFailed ? (
          <View className="p-4">
            <Text className="text-sm text-danger">
              <T>Could not load skills from this environment.</T>
            </Text>
          </View>
        ) : null}

        {canListSkills && !catalogLoading && !catalogFailed && filteredSkills.length === 0 ? (
          <View className="p-4">
            <Text className="text-sm text-foreground-muted">
              <T>No matching skills.</T>
            </Text>
          </View>
        ) : null}

        {filteredSkills.map((skill, index) => {
          const shadowedText =
            skill.shadowedSources.length > 0
              ? skill.shadowedSources.map((source) => m(SOURCE_LABELS[source])).join(", ")
              : null;
          return (
            <View
              key={skill.id}
              className="gap-2 bg-grouped-card px-4 py-3"
              style={{
                borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                borderTopColor: "rgba(128,128,128,0.2)",
              }}
            >
              <SettingsSwitchRow
                label={skill.name}
                accessibilityLabel={gt`Enable ${{ name: skill.name }}`}
                subtitle={skill.description ?? skill.skillPath}
                value={skill.settingsEnabled}
                disabled={!canWriteSettings || settings === null}
                onValueChange={(checked) => void handleToggleSkill(skill, checked)}
              />
              <View className="flex-row flex-wrap items-center gap-1.5">
                <View className="rounded-sm bg-secondary px-1.5 py-0.5">
                  <Text className="text-3xs font-t3-medium text-secondary-foreground">
                    {m(SOURCE_LABELS[skill.source])}
                  </Text>
                </View>
                {shadowedText ? (
                  <View className="rounded-sm bg-subtle-strong px-1.5 py-0.5">
                    <Text className="text-3xs font-t3-medium text-foreground-muted">
                      <T>
                        Overrides <Var>{shadowedText}</Var>
                      </T>
                    </Text>
                  </View>
                ) : null}
                {skill.version ? (
                  <Text className="text-3xs text-foreground-muted">{`v${skill.version}`}</Text>
                ) : null}
                {skill.companionFiles.length > 0 ? (
                  <Text className="text-3xs text-foreground-muted">
                    <T>
                      <Var>{skill.companionFiles.length}</Var> companion files
                    </T>
                  </Text>
                ) : null}
              </View>
              <Button
                label={gt`Inspect`}
                icon="doc.text"
                size="compact"
                tone="secondary"
                disabled={!canReadSkill}
                onPress={() => void loadSkillFile(skill)}
              />
            </View>
          );
        })}
      </SettingsSection>

      <Modal
        visible={inspectedSkill !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={closeInspector}
      >
        <View
          className="flex-1 bg-sheet"
          style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
        >
          <View className="flex-row items-center justify-between gap-3 border-b border-border px-5 py-3">
            <View className="min-w-0 flex-1">
              <Text className="text-lg font-t3-bold text-foreground" numberOfLines={1}>
                {inspectedSkill?.name ?? ""}
              </Text>
              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                {inspectedPath ?? inspectedSkill?.skillPath ?? ""}
              </Text>
            </View>
            <Button label={gt`Close`} size="compact" tone="secondary" onPress={closeInspector} />
          </View>
          {inspectedSkill && inspectedSkill.companionFiles.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-2 px-5 py-3"
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => void loadSkillFile(inspectedSkill)}
                className="rounded-full bg-secondary px-3 py-1.5"
              >
                <Text className="text-xs font-t3-medium text-secondary-foreground">
                  {/* oxlint-disable-next-line deva/no-untranslated-copy -- filename */}
                  {"SKILL.md"}
                </Text>
              </Pressable>
              {inspectedSkill.companionFiles.map((file) => (
                <Pressable
                  key={file}
                  accessibilityRole="button"
                  onPress={() => void loadSkillFile(inspectedSkill, file)}
                  className="rounded-full bg-secondary px-3 py-1.5"
                >
                  <Text className="text-xs font-t3-medium text-secondary-foreground">{file}</Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
          <ScrollView contentContainerClassName="p-5">
            {inspectLoading ? (
              <View className="flex-row items-center gap-2 py-4">
                <AppActivityIndicator />
                <Text className="text-sm text-foreground-muted">
                  <T>Reading skill file…</T>
                </Text>
              </View>
            ) : inspectError ? (
              <Text className="text-sm text-danger">{inspectError}</Text>
            ) : inspectedResult ? (
              <Text className="font-mono text-xs text-foreground">{inspectedResult.content}</Text>
            ) : null}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

function SkillRootCardRow({
  root,
  canUpdateRoots,
  isSavingRoots,
  onToggle,
  onRemove,
}: {
  readonly root: CentralSkillRootStatus;
  readonly canUpdateRoots: boolean;
  readonly isSavingRoots: boolean;
  readonly onToggle: (path: string, enabled: boolean) => Promise<void>;
  readonly onRemove: (path: string) => Promise<void>;
}) {
  const gt = useGT();
  const statusText = root.exists
    ? gt`${{ count: root.skillCount }} skills`
    : gt`Directory not found`;
  const subtitle = root.error ? `${root.path} · ${root.error}` : `${root.path} · ${statusText}`;

  if (root.builtIn) {
    return (
      <View className="gap-1 p-4">
        <Text className="text-base font-t3-medium text-foreground">{root.label ?? root.path}</Text>
        <Text className="text-xs text-foreground-muted">{subtitle}</Text>
      </View>
    );
  }

  const switchAccessibilityLabel = root.label
    ? gt`${{ label: root.label }}: enable skill root ${{ path: root.path }}`
    : gt`Enable skill root ${{ path: root.path }}`;

  return (
    <View className="gap-2 p-4">
      <SettingsSwitchRow
        label={root.label ?? root.path}
        accessibilityLabel={switchAccessibilityLabel}
        subtitle={subtitle}
        value={root.enabled}
        disabled={!canUpdateRoots || isSavingRoots}
        onValueChange={(checked) => void onToggle(root.path, checked)}
      />
      <Button
        label={gt`Remove`}
        accessibilityLabel={gt`Remove skill root ${{ path: root.path }}`}
        icon="trash"
        size="compact"
        tone="danger"
        disabled={!canUpdateRoots || isSavingRoots}
        onPress={() => void onRemove(root.path)}
      />
    </View>
  );
}
