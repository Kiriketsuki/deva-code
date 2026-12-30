import { Atom } from "effect/reactivity";
import { useAtom } from "@effect/atom-react";
import { scopedThreadKey } from "@deva/client-runtime/environment";
import {
  constitutionPermissions,
  constitutionRole,
  countRoleTools,
  createRoleWriter,
  draftConstitution,
  draftTemplateId,
  hasEditedPrompt,
  type ConstitutionRole,
} from "@deva/client-runtime/state/constitution-role";
import {
  rebaseConstitutionDraft,
  addDroppedPromptEdit,
  droppedPromptEditKey,
  type DroppedPromptEdit,
  droppedPromptEdit,
} from "@deva/client-runtime/state/rebase-constitution-draft";
import { threadRuntimeIsActive } from "@deva/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_SERVER_SETTINGS,
  normalizeGovernanceRoleId,
  IsoDateTime,
  NonNegativeInt,
  type ThreadConstitutionInput,
} from "@deva/contracts";
import {
  listEnvironmentTemplates,
  resolveEffectiveEnvironmentTemplate,
  resolveTemplateToolkitVisibility,
} from "@deva/shared/environmentTemplates";
import { isSkillDisabled } from "@deva/shared/agentTools";
import {
  useComposerDraftSettings,
  updateComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import {
  useEnvironmentScopeDenied,
  useEnvironmentScope,
  readEnvironmentScope,
} from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import * as Dialog from "../../components/ui/Dialog";
import { SymbolView } from "../../components/ui/AppSymbol";
import { TemplatePicker, TemplatePickerRow } from "../settings/TemplatePicker";
import {
  ConstitutionChoices,
  decisionChoices,
  inheritedPolicyLabel,
  SettlePolicyChoices,
} from "./ConstitutionChoices";
import { policyTitle, selectedThreadSettlePolicy } from "./threadSettlePolicyMenu";
import { ConstitutionText } from "./ConstitutionText";
import { TuneWithAgent } from "./TuneWithAgent";
import { RoleIdentity } from "./ThreadPersistentPromptCard";
import {
  DEVA_TOOLKIT_LABELS,
  TOOLKIT_VISIBILITY_LABELS,
} from "../settings/environment-template-helpers";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  describeAutonomousRequirements,
  describeMainMergePreset,
  formatOwnerMergeRuleAccessibilityLabel,
  mainMergePresetLabel,
  MERGE_RULES_COPY,
  MERGE_RULES_PRESETS,
  resolveOwnerCustomRoleMergeStatus,
  resolveOwnerMergeRule,
  resolveServerPresetSupport,
  selectFreshCachedConstitution,
} from "@deva/client-runtime/state/merge-rules";
import { runAtomCommand, squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import {
  buildConstitutionPatch,
  constitutionDraftFrom,
  isConstitutionDraftDirty,
  isThreadConstitutionRevisionConflictError,
  shouldFetchThreadConstitution,
  type ConstitutionDraft,
} from "@deva/client-runtime/state/thread-constitution";
import {
  findCustomRoleDefinition,
  resolveCurrentDefaultPrompt,
} from "@deva/client-runtime/state/thread-governance";
import {
  renderThreadConstitutionPrompt,
  renderEffectiveAuthorityHeader,
  resolveMainMergeGrant,
  type MainMergeGrantInput,
  type ThreadConstitution,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { use, useEffect, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, ScrollView, View, Switch } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useHardwareBack } from "../../lib/backHandler";
import { useQuietThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectSettingsEnvironment } from "../settings/settings-environment-filter";

import type { ThreadConstitutionRouteParams } from "./thread-settings-routes";

const MAIN_MERGES_SCROLL_TOP_PADDING = 16;

/** Places the Main merges header under the sheet bar with the scroll view's top padding. */
export function computeMainMergesScrollY(layoutY: number, barOverlap: number): number {
  const minY = barOverlap > 0 ? -barOverlap : 0;
  return Math.max(minY, layoutY - barOverlap - MAIN_MERGES_SCROLL_TOP_PADDING);
}

export function ThreadConstitutionSheet({
  route,
}: StaticScreenProps<ThreadConstitutionRouteParams>) {
  const { environmentId, threadId, focusSection } = route.params;
  return (
    <ConstitutionEditor
      key={JSON.stringify([environmentId, threadId, focusSection ?? null])}
      {...route.params}
    />
  );
}

interface Edits {
  base: ThreadConstitution;
  draft: ConstitutionDraft;
  grant?: MainMergeGrantInput;
}
interface WorkingCopy {
  previous?: ReadonlyArray<DroppedPromptEdit>;
  edits?: Edits | undefined;
  choice?: ConstitutionRole | undefined;
  seenPrompt?: string;
  saving?: boolean;
  failure?: "constitution" | "tools" | "save" | "conflict" | undefined;
}
const workingCopy = Atom.family((key: string) =>
  Atom.make<WorkingCopy>({}).pipe(Atom.keepAlive, Atom.withLabel(`constitution:mobile:${key}`)),
);
const roleWriter = Atom.family((key: string) =>
  Atom.make({ write: createRoleWriter() }).pipe(Atom.withLabel(`constitution:writer:${key}`)),
);

function ConstitutionEditor({
  environmentId,
  threadId,
  focusSection,
  draftKey,
  queued,
  projectId,
}: ThreadConstitutionRouteParams) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const selectSettingsEnvironment = useSelectSettingsEnvironment();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const registry = use(RegistryContext);
  const scrollViewRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolledToFocusRef = useRef(false);
  const ref = scopeThreadRef(environmentId, threadId);
  const previewOnly = !!draftKey || !!queued;
  const key = queued ? "queued:" + scopedThreadKey(ref) : scopedThreadKey(ref);
  const cached = useAtomValue(threadConstitutionEnvironment.cachedAtom(ref));
  const shell = useQuietThreadShell(previewOnly ? null : ref);
  const structure = useQuietThreadStructure(previewOnly ? null : ref);
  const summary = shell?.constitutionSummary;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useAtomValue(threadConstitutionEnvironment.update.permissionAtom(environmentId));
  const operates = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  // The server refuses each change on a helper thread, so it cannot get other rights.
  const isHelper = summary?.tunesThreadId !== undefined;
  const canEdit = !queued && !isHelper && (draftKey ? !denied : allowed);
  const canSetTools = draftKey ? !denied : operates;
  const update = useAtomCommand(threadConstitutionEnvironment.update, { reportFailure: false });
  const setTools = useAtomCommand(threadEnvironment.setToolOverrides, { reportFailure: false });
  const local = useComposerDraftSettings(draftKey ?? null);
  const localTemplateId = draftTemplateId(local.templateId, settings);
  const overrides = queued
    ? queued.toolOverrides
    : draftKey
      ? {
          ...(localTemplateId ? { templateId: localTemplateId } : {}),
          ...(local.skillOverrides ? { skills: local.skillOverrides } : {}),
        }
      : (structure?.projection.thread.toolOverrides ?? shell?.toolOverrides);
  const selectedProject = shell?.projectId ?? projectId ?? null;
  const active = resolveEffectiveEnvironmentTemplate(
    settings ?? DEFAULT_SERVER_SETTINGS,
    selectedProject,
    overrides,
  );
  const templates = listEnvironmentTemplates(settings ?? DEFAULT_SERVER_SETTINGS);
  const [work, setWork] = useAtom(workingCopy(key));
  const { write } = useAtomValue(roleWriter(key));
  const { saving = false, edits, choice, failure } = work;
  const [page, setPage] = useState<
    "home" | "prompt" | "doc" | "tools" | "merge" | "roles" | "decision-authority" | "settle-policy"
  >(focusSection === "main-merges" ? "merge" : (focusSection ?? "home"));
  const [reloadIndex, setReloadIndex] = useState(0);
  const [loadedIndex, setLoadedIndex] = useState<number | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const loading = !previewOnly && loadedIndex !== reloadIndex;
  const mounted = useRef(false);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- a late command failure needs a native alert once the sheet leaves the navigation stack
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- refresh the remote revision when the editor opens or retries a conflict
  useEffect(() => {
    if (previewOnly) return;
    let open = true;
    void runAtomCommand(
      registry,
      threadConstitutionEnvironment.get,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    ).then((result) => {
      if (!open) return;
      setLoadFailed(result._tag !== "Success");
      setLoadedIndex(reloadIndex);
    });
    return () => {
      open = false;
    };
  }, [registry, environmentId, threadId, reloadIndex, previewOnly]);

  // The person applied a proposal, or another device saved. The load above shows its own errors.
  const newRevision =
    !previewOnly && !loading && shouldFetchThreadConstitution(cached, summary)
      ? (summary?.revision ?? null)
      : null;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- reads the new text from the server when the thread list has a higher revision
  useEffect(() => {
    if (newRevision === null) return;
    void runAtomCommand(
      registry,
      threadConstitutionEnvironment.get,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    );
  }, [registry, environmentId, threadId, newRevision]);

  const input = queued ? queued.constitution : local.constitution;
  const initial = draftConstitution(input, active, settings);
  const updatedAt = IsoDateTime.make("1970-01-01T00:00:00.000Z");
  const original: ThreadConstitution | null = previewOnly
    ? {
        threadId,
        revision: NonNegativeInt.make(0),
        promptRevision: NonNegativeInt.make(0),
        promptSourceHash: "",
        updatedAt,
        threadRole: initial.threadRole ?? "none",
        customRoleId: initial.customRoleId ?? undefined,
        promptSnapshot: initial.promptSnapshot ?? "",
        threadDoc: input?.threadDoc ?? "",
        stakeholders: input?.stakeholders ?? [],
        mainMergeGrant: input?.mainMergeGrant
          ? resolveMainMergeGrant(input.mainMergeGrant, { updatedAt, updatedBy: "preview" })
          : null,
      }
    : cached;
  const base = constitutionDraftFrom(original);
  const old = constitutionDraftFrom(edits?.base ?? null);
  const dropped = edits ? droppedPromptEdit(old, base, edits.draft) : null;
  const previous = addDroppedPromptEdit(work.previous ?? [], dropped);
  // A role choice or Revert can replace the editor before the server acknowledges the text.
  // Keep one copy until that exact text comes back from a write or the person dismisses it.
  const retainPrompt = (other: DroppedPromptEdit | null = null) => {
    const prompt = edits?.draft;
    const kept =
      prompt && prompt.promptSnapshot !== old.promptSnapshot
        ? addDroppedPromptEdit(previous, {
            threadRole: prompt.threadRole,
            customRoleId: prompt.customRoleId,
            text: prompt.promptSnapshot,
          })
        : previous;
    return other && !kept.some((entry) => entry.text === other.text)
      ? addDroppedPromptEdit(kept, other)
      : kept;
  };
  const confirmPrompt = (saved: ThreadConstitution) => {
    registry.update(workingCopy(key), (current) => ({
      ...current,
      previous: (current.previous ?? []).filter((entry) => entry.text !== saved.promptSnapshot),
    }));
  };
  const rebased = edits ? rebaseConstitutionDraft(old, base, edits.draft) : base;
  const draft = choice ? { ...rebased, ...choice } : rebased;
  const template = templates.find((item) => item.id === choice?.templateId) ?? active;
  const dirty = isConstitutionDraftDirty(base, draft) || !!edits?.grant || !!choice;
  const editable = canEdit && !!original && !loading && !saving && !loadFailed;
  const busy = threadRuntimeIsActive(shell?.runtime);
  const saveDraft = (patch: ThreadConstitutionInput, templateId?: string) => {
    if (!draftKey || !editable) return;
    updateComposerDraftSettings(draftKey, {
      ...(templateId ? { templateId } : {}),
      constitution: { ...input, ...patch },
    });
  };
  const change = (
    patch: Pick<ThreadConstitutionInput, "threadDoc" | "promptSnapshot" | "standingAuthority">,
  ) => {
    if (draftKey) return saveDraft(patch);
    if (editable && original)
      setWork({
        ...work,
        previous,
        edits: { ...edits, base: original, draft: { ...rebased, ...patch } },
      });
  };
  const changeGrant = (next: MainMergeGrantInput) => {
    if (draftKey) return saveDraft({ mainMergeGrant: next });
    if (editable && original)
      setWork({ ...work, previous, edits: { base: original, draft: rebased, grant: next } });
  };
  const grant = edits?.grant
    ? resolveMainMergeGrant(edits.grant, { updatedAt: edits.base.updatedAt, updatedBy: "preview" })
    : (original?.mainMergeGrant ?? null);
  const preset = grant?.preset ?? "human_only";
  const freshSaved = selectFreshCachedConstitution(original, summary);
  const effectiveRule =
    freshSaved !== null
      ? resolveOwnerMergeRule(
          {
            savedGrant: freshSaved.mainMergeGrant,
            loading: settings === null,
            machinePaused: settings?.governanceMainAutoMergePaused ?? false,
            ...resolveOwnerCustomRoleMergeStatus(
              freshSaved.customRoleId,
              settings?.threadCustomRoles,
            ),
          },
          m,
        )
      : summary !== undefined
        ? resolveOwnerMergeRule(
            {
              preset: summary.mainMergePreset,
              serverPresetSupport: resolveServerPresetSupport(serverConfig?.environment),
              loading: settings === null,
              machinePaused: settings?.governanceMainAutoMergePaused ?? false,
              ...resolveOwnerCustomRoleMergeStatus(
                summary.customRoleId,
                settings?.threadCustomRoles,
              ),
            },
            m,
          )
        : null;
  const customRole = findCustomRoleDefinition(settings, draft.customRoleId);
  const known = normalizeGovernanceRoleId(draft.threadRole);
  const { canWrite, canMerge, canSpawn } = constitutionPermissions(draft, customRole);
  const preview = { ...draft, ownerScope: draft.ownerScope ?? undefined, mainMergeGrant: grant };
  const editsConstitution = page !== "settle-policy";
  const rendered =
    editsConstitution && known
      ? renderThreadConstitutionPrompt(preview, { customRole: customRole ?? null })
      : null;
  const decisions = decisionChoices(gt);
  const authority = decisions.find(([value]) => value === draft.standingAuthority);
  const policy =
    shell && serverConfig?.environment.capabilities?.threadSettlePolicy
      ? selectedThreadSettlePolicy(shell)
      : null;
  const inherited = inheritedPolicyLabel(gt, m, shell?.hierarchyRole);
  const title =
    page === "settle-policy"
      ? gt`Settle policy`
      : page === "decision-authority"
        ? gt`Decision authority`
        : page === "roles"
          ? gt`Choose a role`
          : page === "merge"
            ? gt`Merge rules`
            : page === "tools"
              ? gt`Tools and skills`
              : page === "prompt"
                ? gt`Role prompt`
                : page === "doc"
                  ? gt`Instructions (THREAD.md)`
                  : gt`Constitution`;
  const close = () => (page === "home" || focusSection ? navigation.goBack() : setPage("home"));
  // Without this, Android Back leaves the whole sheet from an inner page.
  useHardwareBack(page !== "home" && !focusSection, () => {
    setPage("home");
    return true;
  });
  const fail = (reason: NonNullable<WorkingCopy["failure"]>) => {
    registry.update(workingCopy(key), (current) => ({
      ...current,
      saving: false,
      failure: reason,
    }));
    if (!mounted.current)
      Dialog.alert(
        gt`Could not save the Constitution.`,
        gt`Open the Constitution to try again. Your edits are still there.`,
      );
    else if (reason === "conflict") setReloadIndex((index) => index + 1);
  };
  const save = async (next?: ConstitutionRole, losing: DroppedPromptEdit | null = null) => {
    if (!editable || !original) return;
    if (
      next &&
      !draftKey &&
      (!canSetTools || busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
    )
      return;
    const patch: ThreadConstitutionInput = next
      ? {
          threadRole: next.threadRole,
          customRoleId: next.customRoleId ?? null,
          promptSnapshot: next.promptSnapshot,
        }
      : {
          ...buildConstitutionPatch(base, rebased),
          ...(edits?.grant ? { mainMergeGrant: edits.grant } : {}),
        };
    // A role choice saves immediately. Leave unrelated text and merge edits for Save.
    const remaining =
      next && edits
        ? { ...edits, base: original, draft: { ...rebased, promptSnapshot: base.promptSnapshot } }
        : undefined;
    if (draftKey) {
      saveDraft(patch, next?.templateId);
      return;
    }
    const pending = {
      previous: retainPrompt(losing),
      choice: next,
      seenPrompt: base.promptSnapshot,
      saving: true,
      edits: next ? remaining : edits,
    };
    setWork(pending);
    if (next) {
      const result = await write({
        choice: next,
        revision: original.revision,
        overrides,
        toolsOnly: failure === "tools" && next === choice,
        update: async (fields) => {
          const result = await update({ environmentId, input: { threadId, ...fields } });
          if (result._tag !== "Success") throw squashAtomCommandFailure(result);
          confirmPrompt(result.value.constitution);
          return result.value.constitution.revision;
        },
        tools: async (toolOverrides) => {
          const result = await setTools({ environmentId, input: { threadId, toolOverrides } });
          if (result._tag !== "Success") throw squashAtomCommandFailure(result);
        },
      });
      if (registry.get(workingCopy(key)).choice !== next) return;
      if (result.failed)
        return fail(
          isThreadConstitutionRevisionConflictError(result.error) ? "conflict" : result.failed,
        );
    } else {
      const result = await update({
        environmentId,
        input: { threadId, expectedRevision: original.revision, ...patch },
      });
      if (result._tag !== "Success")
        return fail(
          isThreadConstitutionRevisionConflictError(squashAtomCommandFailure(result))
            ? "conflict"
            : "save",
        );
      confirmPrompt(result.value.constitution);
    }
    registry.update(workingCopy(key), (current) => ({
      previous: current.previous ?? [],
      edits: remaining,
    }));
  };
  const retry = () => {
    const server = base.promptSnapshot;
    if (
      !choice ||
      failure === "tools" ||
      !hasEditedPrompt(server, work.seenPrompt ?? "") ||
      !hasEditedPrompt(server, choice.promptSnapshot) ||
      !hasEditedPrompt(server, resolveCurrentDefaultPrompt(base, settings))
    )
      return void save(choice);
    void Dialog.choose(gt`Another writer edited the role prompt. Which text do you want to use?`, [
      {
        text: gt`Keep my text`,
        onPress: () =>
          void save(choice, {
            threadRole: base.threadRole,
            customRoleId: base.customRoleId,
            text: server,
          }),
      },
      {
        text: gt`Use server prompt`,
        onPress: () =>
          void save(
            { ...choice, promptSnapshot: server },
            {
              threadRole: choice.threadRole,
              customRoleId: choice.customRoleId,
              text: choice.promptSnapshot,
            },
          ),
      },
    ]);
  };
  const choose = (id: string) => {
    const item = templates.find((entry) => entry.id === id);
    if (!item || !editable) return;
    const next = constitutionRole(item, settings);
    if (
      id === active.id &&
      rebased.threadRole === next.threadRole &&
      (rebased.customRoleId ?? undefined) === next.customRoleId &&
      !failure
    )
      return;
    const replace = () => void save(next);
    const kept = choice && previous.some((entry) => entry.text === choice.promptSnapshot);
    const source = kept ? draft : rebased;
    if (
      source.promptSnapshot !== next.promptSnapshot &&
      (kept ||
        hasEditedPrompt(source.promptSnapshot, resolveCurrentDefaultPrompt(source, settings)))
    ) {
      void Dialog.choose(gt`Replace your edited role prompt?`, [
        {
          text: gt`Keep my text`,
          onPress: () => void save({ ...next, promptSnapshot: source.promptSnapshot }),
        },
        { text: gt`Use new prompt`, onPress: replace },
      ]);
    } else replace();
  };
  const showSave =
    canEdit && !draftKey && page !== "roles" && page !== "tools" && editsConstitution;
  const confirm = {
    label: gt`Save`,
    disabled: !editable || !dirty || !!choice,
    loading: saving,
    onPress: () => void save(),
  };
  const header =
    Platform.OS === "ios" ? (
      <SheetHeader
        presentation="native"
        title={title}
        onClose={close}
        {...(showSave ? { confirm } : {})}
      />
    ) : (
      <AppBar title={title} hideBottomBorder onBack={close} {...(showSave ? { confirm } : {})} />
    );
  const visibility = resolveTemplateToolkitVisibility(template);
  const toolCount = countRoleTools(template);
  const toolsLabel =
    toolCount === null
      ? gt`All tools`
      : toolCount === 1
        ? gt`1 tool`
        : gt`${{ count: toolCount }} tools`;
  let toolsAndSkills = toolsLabel;
  // Tags and native skills depend on a provider catalogue that the sheet does not have.
  if (
    settings &&
    template.mode === "allowlist" &&
    !template.skills.includeNativeSkills &&
    !template.skills.tags.length
  ) {
    const skills = new Set(
      template.skills.allowlist
        .filter((name) => !isSkillDisabled(settings.disabledSkills, name))
        .map((name) => name.toLowerCase()),
    );
    const projectSkills = selectedProject
      ? settings.projectSettingsOverrides[selectedProject]?.disabledSkills
      : undefined;
    for (const [name, off] of Object.entries(projectSkills ?? {})) {
      if (off) skills.delete(name.toLowerCase());
      else skills.add(name.toLowerCase());
    }
    for (const [name, on] of Object.entries(overrides?.skills ?? {})) {
      if (on) skills.add(name.toLowerCase());
      else skills.delete(name.toLowerCase());
    }
    const skillsLabel = skills.size === 1 ? gt`1 skill` : gt`${{ count: skills.size }} skills`;
    toolsAndSkills = gt`${{ tools: toolsLabel }}, ${{ skills: skillsLabel }}`;
  }
  const content =
    page === "roles" ? (
      <TemplatePicker
        templates={templates}
        selectedId={template.id}
        onSelect={choose}
        onBack={close}
      />
    ) : (
      <ScrollView
        key={page}
        ref={scrollViewRef}
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-2.5 px-3.5 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
      >
        {queued ? (
          <Text className="text-sm text-foreground-muted">{gt`This Constitution is read-only while the first message is queued.`}</Text>
        ) : !canEdit ? (
          <Text className="text-sm text-foreground-muted">{gt`This Constitution is read-only.`}</Text>
        ) : null}
        {loading ? <Text className="text-sm text-foreground-muted">{gt`Loading…`}</Text> : null}
        {loadFailed ? (
          <Text
            accessibilityRole="alert"
            className="text-sm text-danger-foreground"
          >{gt`Could not load the Constitution.`}</Text>
        ) : null}
        {failure && editsConstitution ? (
          <View className="gap-1">
            <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
              {failure === "tools"
                ? gt`The role changed. Could not save tools and skills.`
                : failure === "conflict"
                  ? gt`The server has a newer revision. Review your edits and save again.`
                  : failure === "constitution"
                    ? gt`Could not save the role and prompt.`
                    : gt`Could not save the Constitution.`}
            </Text>
            {canEdit ? (
              <Button
                label={gt`Try again`}
                disabled={!editable || !!(choice && busy)}
                onPress={retry}
              />
            ) : null}
          </View>
        ) : null}
        {editsConstitution &&
          previous
            .filter((entry) => entry.text !== draft.promptSnapshot)
            .map((entry) => (
              <View key={droppedPromptEditKey(entry)}>
                <Text accessibilityRole="alert">{gt`Previous role prompt`}</Text>
                <Text selectable>{entry.text}</Text>
                <Button
                  label={gt`Dismiss`}
                  disabled={saving}
                  onPress={() =>
                    setWork({
                      ...work,
                      previous: previous.filter((item) => item !== entry),
                      edits:
                        edits && original ? { ...edits, base: original, draft: rebased } : edits,
                    })
                  }
                />
              </View>
            ))}
        {original ? (
          <>
            {rendered?.truncated ? (
              <Text
                accessibilityRole="alert"
                className="text-sm text-danger-foreground"
              >{gt`The Constitution exceeds the byte limit and will be truncated.`}</Text>
            ) : null}
            {page === "home" ? (
              <>
                <View className="gap-3 rounded-2xl bg-grouped-card px-4 py-3.5">
                  <View className="flex-row items-center gap-3">
                    <RoleIdentity
                      template={template}
                      threadRole={draft.threadRole}
                      customRoleId={draft.customRoleId}
                      customRoleName={
                        draft.customRoleId === summary?.customRoleId
                          ? summary?.customRoleName
                          : undefined
                      }
                      settings={settings}
                    />
                    {canEdit && canSetTools ? (
                      <Button
                        size="compact"
                        tone="text"
                        label={gt`Change`}
                        disabled={!editable || busy}
                        onPress={() => setPage("roles")}
                      />
                    ) : null}
                  </View>
                  {busy && canEdit ? (
                    <Text textRole="label">{gt`Stop the active turn before you change roles.`}</Text>
                  ) : null}
                  <View className="flex-row flex-wrap gap-2 border-t border-border-subtle pt-3">
                    {(
                      [
                        [gt`Write`, canWrite],
                        [gt`Merge`, canMerge],
                        [gt`Start threads`, canSpawn],
                      ] as const
                    ).map(([label, allowed]) => (
                      <View
                        key={label}
                        accessible
                        accessibilityLabel={
                          allowed ? gt`${{ label }}, allowed` : gt`${{ label }}, not allowed`
                        }
                        className="flex-row items-center gap-1.5 rounded-xl bg-subtle px-2 py-1.5"
                      >
                        <SymbolView
                          name={allowed ? "checkmark" : "xmark"}
                          size={14}
                          tintColorClassName={
                            allowed ? "accent-adaptive-emerald-600-400" : "accent-icon-muted"
                          }
                        />
                        <Text
                          className={
                            allowed ? "text-sm text-foreground" : "text-sm text-foreground-muted"
                          }
                        >
                          {label}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
                <TextCard
                  title={gt`Instructions (THREAD.md)`}
                  value={draft.threadDoc}
                  editable={canEdit}
                  disabled={!editable || !!choice}
                  open={() => setPage("doc")}
                />
                {!previewOnly ? (
                  <View className="rounded-2xl bg-grouped-card">
                    <TemplatePickerRow
                      label={gt`Settle policy`}
                      value={
                        policy === null
                          ? gt`Unavailable`
                          : policy === "inherit"
                            ? inherited
                            : policyTitle(gt, policy)
                      }
                      onPress={() => setPage("settle-policy")}
                    />
                    <View className="mx-4 border-t border-border-subtle" />
                    <TemplatePickerRow
                      label={gt`Decision authority`}
                      value={authority?.[1] ?? gt`Unavailable`}
                      onPress={() => setPage("decision-authority")}
                    />
                  </View>
                ) : null}
                <TextCard
                  title={gt`Role prompt`}
                  value={draft.promptSnapshot}
                  editable={canEdit}
                  disabled={!editable || !!choice}
                  open={() => setPage("prompt")}
                />
                {original.previousDefaultPrompt !== undefined &&
                !choice &&
                draft.threadRole === original.threadRole &&
                draft.customRoleId === original.customRoleId ? (
                  <View className="gap-2">
                    <Text className="text-sm text-foreground-muted">
                      {gt`The app updated this role prompt automatically.`}
                    </Text>
                    {canEdit ? (
                      <Button
                        size="compact"
                        tone="text"
                        label={gt`Restore previous prompt`}
                        disabled={!editable || draft.promptSnapshot !== original.promptSnapshot}
                        onPress={() => change({ promptSnapshot: original.previousDefaultPrompt })}
                      />
                    ) : null}
                  </View>
                ) : null}
                <View className="rounded-2xl bg-grouped-card">
                  <TemplatePickerRow
                    label={gt`Merge rules`}
                    value={
                      !known
                        ? gt`View`
                        : !canMerge
                          ? gt`No merges`
                          : draft.threadRole === "owner"
                            ? (effectiveRule?.effectiveLabel ?? mainMergePresetLabel(preset, m))
                            : gt`Integration branch only`
                    }
                    onPress={() => setPage("merge")}
                  />
                  <View className="mx-4 border-t border-border-subtle" />
                  <TemplatePickerRow
                    label={gt`Tools and skills`}
                    value={toolsAndSkills}
                    onPress={() => setPage("tools")}
                  />
                </View>
                {canEdit && !previewOnly ? (
                  <TuneWithAgent environmentId={environmentId} threadId={threadId} />
                ) : null}
                {canEdit ? (
                  <View className="items-start">
                    <Button
                      size="compact"
                      tone="text"
                      label={gt`Save as my own role`}
                      disabled={!editable}
                      onPress={() => {
                        navigation.navigate("SettingsRole", {
                          environmentId,
                          role: {
                            kind: "copy",
                            source: template,
                            permissions: {
                              baseRole: draft.threadRole,
                              prompt: draft.promptSnapshot,
                              deny: customRole?.deny ?? [],
                            },
                          },
                        });
                      }}
                    />
                  </View>
                ) : null}
              </>
            ) : page === "decision-authority" ? (
              <ConstitutionChoices
                label={gt`Decision authority`}
                options={decisions}
                selected={draft.standingAuthority}
                disabled={!editable || !!choice || previewOnly}
                onSelect={(standingAuthority) => change({ standingAuthority })}
              />
            ) : page === "settle-policy" ? (
              policy !== null ? (
                <SettlePolicyChoices
                  environmentId={environmentId}
                  threadId={threadId}
                  selected={policy}
                  inherited={inherited}
                  disabled={!editable || !operates}
                />
              ) : (
                <Text>
                  {serverConfig && !serverConfig.environment.capabilities?.threadSettlePolicy
                    ? gt`This environment's server does not support per-thread settle policies yet. Update the server to use them.`
                    : gt`Unavailable`}
                </Text>
              )
            ) : page === "tools" ? (
              <>
                <Text className="font-t3-semibold">{gt`Deva toolkits`}</Text>
                {Object.entries(visibility).map(([id, mode]) => (
                  <Text key={id}>
                    {m(DEVA_TOOLKIT_LABELS[id as keyof typeof visibility])} ·{" "}
                    {m(TOOLKIT_VISIBILITY_LABELS[mode])}
                  </Text>
                ))}
                <Text className="font-t3-semibold">{gt`Allowed MCP servers`}</Text>
                <Text selectable>
                  {template.mode === "inherit"
                    ? gt`Inherits all configured MCP servers`
                    : template.mcpServers.join(", ") || gt`None`}
                </Text>
                <Text className="font-t3-semibold">{gt`Skills`}</Text>
                <Text selectable>
                  {[...template.skills.allowlist, ...template.skills.tags].join(", ") || gt`None`}
                </Text>
                <Text>
                  {template.skills.includeNativeSkills
                    ? gt`Native provider skills: Included`
                    : gt`Native provider skills: Suppressed where supported`}
                </Text>
                {Object.entries({ ...overrides?.skills, ...overrides?.mcpServers }).map(
                  ([name, on]) => (
                    <Text key={name}>
                      {name} · {on ? gt`On` : gt`Off`}
                    </Text>
                  ),
                )}
              </>
            ) : page === "merge" ? (
              draft.threadRole === "owner" ? (
                <View
                  className="gap-3"
                  onLayout={(event) => {
                    // Wait until the initial fetch clears the Loading line above this section.
                    if (focusSection === "main-merges" && !loading && !scrolledToFocusRef.current) {
                      scrolledToFocusRef.current = true;
                      scrollViewRef.current?.scrollTo({
                        y: computeMainMergesScrollY(event.nativeEvent.layout.y, barOverlap),
                        animated: true,
                      });
                    }
                  }}
                >
                  <View className="flex-row flex-wrap items-center justify-between gap-2">
                    <Text className="font-t3-semibold text-foreground">{gt`Main merges`}</Text>
                    <Button
                      size="compact"
                      tone="text"
                      label={m(MERGE_RULES_COPY.mergeRulesTitle)}
                      accessibilityLabel={gt`Open Merge rules`}
                      onPress={() => {
                        selectSettingsEnvironment?.(environmentId);
                        navigation.navigate("SettingsGovernance", { environmentId });
                      }}
                    />
                  </View>
                  {effectiveRule ? (
                    <View
                      accessible
                      accessibilityLabel={formatOwnerMergeRuleAccessibilityLabel(
                        { threadTitle: gt`Applies now`, rule: effectiveRule },
                        m,
                      )}
                      className="gap-1 rounded-2xl bg-grouped-card px-4 py-3"
                    >
                      <View className="flex-row flex-wrap items-center justify-between gap-2">
                        <Text className="text-xs text-foreground-muted">{gt`Applies now`}</Text>
                        {effectiveRule.effectiveLabel.length > 0 ? (
                          <Text className="font-t3-medium text-sm text-foreground">
                            {effectiveRule.effectiveLabel}
                          </Text>
                        ) : null}
                      </View>
                      <Text className="text-sm text-foreground-muted">{effectiveRule.summary}</Text>
                      {effectiveRule.source.length > 0 ? (
                        <Text className="text-xs text-foreground-muted">
                          {effectiveRule.source}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                  <Text className="font-t3-medium text-foreground">{gt`Main merges preset`}</Text>
                  <View
                    accessibilityRole="radiogroup"
                    accessibilityLabel={gt`Main merges preset`}
                    className={Platform.OS === "android" ? "gap-0.5" : undefined}
                  >
                    {MERGE_RULES_PRESETS.map((option, index) => (
                      <SelectionRow
                        key={option}
                        title={mainMergePresetLabel(option, m)}
                        subtitle={
                          option === "autonomous" && grant?.preset === "autonomous"
                            ? describeAutonomousRequirements(grant, m)
                            : describeMainMergePreset(option, m)
                        }
                        multilineSubtitle
                        keepCheckmarkClearWhenDisabled
                        selected={preset === option}
                        disabled={!editable}
                        isFirst={index === 0}
                        isLast={index === MERGE_RULES_PRESETS.length - 1}
                        onPress={() => {
                          if (option !== preset) changeGrant({ preset: option });
                        }}
                      />
                    ))}
                  </View>
                  {grant?.preset === "autonomous" ? (
                    <>
                      <Text className="text-sm text-warning-foreground">
                        {gt`Each merge targets the exact commit and appears in the audit log.`}
                      </Text>
                      {(
                        [
                          ["requireChecksPassing", gt`CI checks passing`],
                          ["requireCleanMergeable", gt`Clean & mergeable`],
                          ["requireReviewApproval", gt`Require review approval`],
                          ["requireCoverageArtifact", gt`Require coverage report`],
                        ] as const
                      ).map(([key, label]) => (
                        <View className="flex-row items-center justify-between" key={key}>
                          <Text>{label}</Text>
                          <Switch
                            accessibilityLabel={label}
                            disabled={!editable}
                            value={grant[key]}
                            onValueChange={(value) => changeGrant({ ...grant, [key]: value })}
                          />
                        </View>
                      ))}
                      {(
                        [
                          ["maxChangedLines", gt`Line limit`],
                          ["maxAutoMergesPerDay", gt`Daily merge limit`],
                        ] as const
                      ).map(([key, label]) => (
                        <View key={key}>
                          <Text>{label}</Text>
                          <TextInput
                            editable={editable}
                            accessibilityLabel={label}
                            keyboardType="number-pad"
                            placeholder={gt`Unlimited`}
                            value={String(grant[key] ?? "")}
                            onChangeText={(value) => {
                              if (/^[0-9]*$/.test(value) && Number.isSafeInteger(Number(value)))
                                changeGrant({
                                  ...grant,
                                  [key]: value === "" ? null : Number(value),
                                });
                            }}
                          />
                        </View>
                      ))}
                    </>
                  ) : null}
                  <Text className="font-t3-semibold text-foreground">
                    {dirty ? gt`Effective permissions after you save` : gt`Effective permissions`}
                  </Text>
                  <Text selectable className="text-xs text-foreground-secondary">
                    {renderEffectiveAuthorityHeader(preview, customRole)}
                  </Text>
                </View>
              ) : (
                <Text>{gt`Only an Owner can set main merge rules.`}</Text>
              )
            ) : (
              <TextInput
                accessibilityLabel={page === "doc" ? gt`Instructions (THREAD.md)` : gt`Role prompt`}
                editable={editable}
                multiline
                textAlignVertical="top"
                autoCorrect={false}
                autoCapitalize="none"
                className="min-h-64 rounded-2xl bg-grouped-card p-4"
                value={page === "doc" ? draft.threadDoc : draft.promptSnapshot}
                onChangeText={(value) =>
                  change(page === "doc" ? { threadDoc: value } : { promptSnapshot: value })
                }
              />
            )}
          </>
        ) : null}
        <View className="flex-row flex-wrap gap-2">
          {!previewOnly && (loadFailed || (editsConstitution && (dirty || failure))) ? (
            <Button
              size="compact"
              label={gt`Reload`}
              disabled={loading || saving}
              onPress={() => setReloadIndex((index) => index + 1)}
            />
          ) : null}
          {canEdit && editsConstitution && (dirty || failure) ? (
            <Button
              size="compact"
              label={gt`Revert`}
              disabled={!editable}
              onPress={() => setWork({ previous: retainPrompt() })}
            />
          ) : null}
        </View>
      </ScrollView>
    );
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      {header}
      {Platform.OS === "ios" ? content : <ScreenContent>{content}</ScreenContent>}
    </View>
  );
}
function TextCard({
  title,
  value,
  editable,
  disabled,
  open,
}: {
  title: string;
  value: string;
  editable: boolean;
  disabled: boolean;
  open: () => void;
}) {
  const gt = useGT();
  return (
    <View className="gap-1 rounded-2xl bg-grouped-card px-4 py-3">
      <View className="-my-3 flex-row items-center justify-between gap-2 py-3">
        <Text className="shrink font-t3-semibold text-foreground">{title}</Text>
        {editable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Edit ${{ title }}`}
            hitSlop={12}
            className="min-h-[22px] justify-center active:opacity-70 disabled:opacity-50"
            disabled={disabled}
            onPress={open}
          >
            <Text className="font-t3-medium text-primary-text">{gt`Edit`}</Text>
          </Pressable>
        ) : null}
      </View>
      {value.trim() ? (
        <ConstitutionText key={value} title={title} value={value} />
      ) : (
        <Text className="text-sm text-foreground-secondary">{gt`None`}</Text>
      )}
    </View>
  );
}
