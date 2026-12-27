import { scopeThreadRef } from "@deva/client-runtime/environment";
import { draftConstitution } from "../../lib/draftConstitution";
import { resolveThreadConstitutionSummary } from "@deva/client-runtime/state/thread-constitution";
import {
  findCustomRoleDefinition,
  type ThreadRoleSettings,
} from "@deva/client-runtime/state/thread-governance";
import {
  isBuiltInEnvironmentTemplateId,
  ThreadId,
  type EnvironmentId,
  type EnvironmentTemplate,
  type GovernanceRoleId,
  type ProjectId,
  type ThreadConstitutionSummary,
} from "@deva/contracts";
import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type {
  ThreadConstitutionRouteParams,
  ThreadSettingsPickerRoutes,
} from "./thread-settings-routes";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { constitutionRoleLabel } from "../../lib/threadRoleLabels";
import { serverEnvironment } from "../../state/server";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";
import { useComposerDraftSettings } from "../../state/use-composer-drafts";
import { roleIcons } from "../settings/TemplatePicker";

export function RoleIdentity({
  template,
  threadRole,
  customRoleId,
  customRoleName,
  settings,
  card = false,
}: {
  template: EnvironmentTemplate;
  threadRole: GovernanceRoleId;
  customRoleId?: string | null | undefined;
  customRoleName?: string | undefined;
  settings: ThreadRoleSettings | null;
  card?: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const { matches, name } = constitutionRoleLabel(
    template,
    { threadRole, customRoleId, customRoleName },
    settings,
    m,
  );
  const definition = findCustomRoleDefinition(settings, customRoleId);
  const description =
    customRoleId && settings && !definition
      ? gt`Role unavailable`
      : !matches
        ? gt`Tools and skills from ${{ name: template.name }}`
        : !card
          ? gt`Sets the role, its prompt, its tools and its skills`
          : templatePickerDescription(template, m);
  const icon =
    matches && template.builtIn && isBuiltInEnvironmentTemplateId(template.id)
      ? roleIcons[template.id]
      : "square.grid.2x2";
  return (
    <>
      <View className="size-11 items-center justify-center rounded-xl bg-primary/15">
        <SymbolView name={icon} size={23} tintColorClassName="accent-primary-text" />
      </View>
      <View className="flex-1">
        {card ? (
          <Text textRole="label" className="text-foreground-muted">{gt`Constitution`}</Text>
        ) : null}
        <Text textRole="body" className="font-t3-semibold text-foreground">
          {name}
        </Text>
        {description ? (
          <Text textRole="label" className="text-foreground-muted">
            {description}
          </Text>
        ) : null}
      </View>
    </>
  );
}

export function ThreadPersistentPromptCard({
  environmentId,
  threadId,
  summary,
  template,
  draftKey,
  queued,
  projectId,
}: {
  environmentId: EnvironmentId;
  threadId?: ThreadId | undefined;
  queued?: ThreadConstitutionRouteParams["queued"];
  draftKey?: string | null | undefined;
  projectId?: ProjectId | null | undefined;
  summary: ThreadConstitutionSummary | undefined;
  template: EnvironmentTemplate;
}) {
  const gt = useGT();
  const navigation = useNavigation<NativeStackNavigationProp<ThreadSettingsPickerRoutes>>();
  const ref = scopeThreadRef(environmentId, threadId ?? ThreadId.make(draftKey!));
  const cached = useAtomValue(threadConstitutionEnvironment.cachedAtom(ref));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const local = useComposerDraftSettings(draftKey ?? null);
  const current = queued
    ? draftConstitution(queued.constitution ?? { threadRole: "none" }, template, settings)
    : draftKey
      ? draftConstitution(local.constitution, template, settings)
      : resolveThreadConstitutionSummary(cached, summary);
  const customRoleName =
    !draftKey && !queued && summary?.customRoleId === current?.customRoleId
      ? summary?.customRoleName
      : undefined;
  const { name } = constitutionRoleLabel(
    template,
    { ...current, customRoleName },
    settings,
    useMessages(),
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`View Constitution, ${{ name }}`}
      onPress={() =>
        navigation.navigate("ThreadSettingsConstitution", {
          ...ref,
          ...(queued ? { queued, projectId: projectId ?? null } : {}),
          ...(draftKey ? { draftKey, projectId: projectId ?? null } : {}),
        })
      }
      className="mb-3 flex-row items-center gap-3 rounded-2xl bg-grouped-card px-4 py-3.5 active:opacity-70"
    >
      <RoleIdentity
        card
        template={template}
        threadRole={current?.threadRole ?? "none"}
        customRoleId={current?.customRoleId}
        customRoleName={customRoleName}
        settings={settings}
      />
      <SymbolView name="chevron.right" size={15} tintColorClassName="accent-chevron" />
    </Pressable>
  );
}
