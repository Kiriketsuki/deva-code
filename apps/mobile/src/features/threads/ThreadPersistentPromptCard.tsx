import { scopeThreadRef } from "@deva/client-runtime/environment";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import {
  THREAD_DOC_FILENAME,
  derivePersistentPromptPreview,
} from "@deva/client-runtime/state/thread-constitution";
import { findCustomRoleDefinition } from "@deva/client-runtime/state/thread-governance";
import {
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  type EnvironmentId,
  type EnvironmentTemplate,
  type ThreadConstitutionSummary,
  type ThreadId,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { use, useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ROLE_LABELS } from "../../lib/threadRoleLabels";
import { serverEnvironment } from "../../state/server";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";

export function ThreadPersistentPromptCard({
  environmentId,
  threadId,
  summary,
  template,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  summary: ThreadConstitutionSummary | undefined;
  template: EnvironmentTemplate;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const registry = use(RegistryContext);
  const ref = scopeThreadRef(environmentId, threadId);
  const cached = useAtomValue(threadConstitutionEnvironment.cachedAtom(ref));
  const canEdit = useAtomValue(threadConstitutionEnvironment.update.permissionAtom(environmentId));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const preview = derivePersistentPromptPreview({ cached, summary });
  const [expanded, setExpanded] = useState(false);
  const [failedRevision, setFailedRevision] = useState<number | null>(null);
  const open = () => navigation.navigate("ThreadConstitution", { environmentId, threadId });

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- hydrate only revisions advertised by the server shell
  useEffect(() => {
    if (!preview.needsHydration) return;
    let active = true;
    void runAtomCommand(
      registry,
      threadConstitutionEnvironment.get,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    ).then((result) => {
      if (
        active &&
        (result._tag !== "Success" || result.value.constitution.revision < preview.revision)
      )
        setFailedRevision(preview.revision);
    });
    return () => {
      active = false;
    };
  }, [registry, environmentId, threadId, preview.revision, preview.needsHydration]);

  const templateName = template.id !== DEFAULT_ENVIRONMENT_TEMPLATE_ID ? template.name : undefined;
  if (!preview.isConfigured && !preview.needsHydration && !templateName) {
    return (
      <Pressable
        accessibilityRole="button"
        disabled={!canEdit}
        accessibilityState={{ disabled: !canEdit }}
        onPress={open}
        className="mb-2 min-h-11 flex-row items-center gap-2 px-2 active:opacity-70"
      >
        <SymbolView name="doc.text" size={16} tintColorClassName="text-foreground-muted" />
        <Text className="text-sm text-foreground-muted">
          {canEdit ? gt`Add persistent prompt` : gt`No persistent prompt`}
        </Text>
      </Pressable>
    );
  }

  const roleLabel =
    preview.customRoleName ??
    findCustomRoleDefinition(settings, preview.customRoleId)?.name ??
    m(ROLE_LABELS[preview.role]);
  return (
    <View className="mb-3 rounded-2xl bg-grouped-card px-4 pb-3 pt-1">
      <View className="flex-row items-center justify-between">
        <Text className="shrink font-t3-semibold text-foreground">{gt`Persistent prompt`}</Text>
        <Button label={canEdit ? gt`Edit` : gt`View`} size="compact" tone="text" onPress={open} />
      </View>
      <View className="flex-row flex-wrap gap-1">
        {preview.hasRole ? (
          <Text className="rounded-lg bg-subtle px-2 py-1 text-xs text-foreground">
            {roleLabel}
          </Text>
        ) : null}
        {templateName ? (
          <Text className="rounded-lg bg-subtle px-2 py-1 text-xs text-foreground">
            {templateName}
          </Text>
        ) : null}
        {preview.hasDoc ? (
          <Text className="rounded-lg bg-subtle px-2 py-1 text-xs text-foreground">
            {THREAD_DOC_FILENAME}
          </Text>
        ) : null}
      </View>
      {preview.needsHydration ? (
        <Text className="pt-2 text-sm text-foreground-muted">
          {failedRevision === preview.revision
            ? gt`Could not load persistent prompt.`
            : gt`Loading…`}
        </Text>
      ) : preview.fullText ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((value) => !value)}
          className="gap-1 pt-2 active:opacity-70"
        >
          <Text numberOfLines={expanded ? 0 : 3} className="text-sm text-foreground-secondary">
            {expanded ? preview.fullText : preview.previewText}
          </Text>
          <Text className="text-xs text-primary-text">
            {expanded ? gt`Show less` : gt`Show more`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
