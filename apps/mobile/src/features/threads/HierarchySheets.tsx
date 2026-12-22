import {
  broadcastPreviewMessage,
  broadcastPreviewState,
  broadcastTotals,
  broadcastReasons,
} from "@deva/client-runtime/state/hierarchy";
import type {
  EnvironmentId,
  ThreadId,
  HierarchyBroadcastPreviewInput,
  HierarchyBroadcastRoot,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { uuidv4 } from "../../lib/uuid";
import { hierarchyEnvironment } from "../../state/hierarchy";
import { useEnvironmentQuery } from "../../state/query";
import { useDebouncedValue } from "../../state/queries";
import { useAtomCommand } from "../../state/use-atom-command";

type ThreadTarget = { environmentId: EnvironmentId; threadId: ThreadId };
type BroadcastTarget = {
  environmentId: EnvironmentId;
  root: HierarchyBroadcastRoot;
  title: string;
};

function useInheritedPolicy({ environmentId, threadId }: ThreadTarget) {
  return useEnvironmentQuery(
    hierarchyEnvironment.inherited({ environmentId, input: { threadId } }),
  );
}

export function InheritedPolicyPill(props: ThreadTarget) {
  const gt = useGT();
  const navigation = useNavigation();
  const query = useInheritedPolicy(props);
  const count = query.data?.entries.length ?? 0;
  if (!count) return null;
  return (
    <Pressable
      accessibilityRole="button"
      className="mx-4 mb-1 self-start rounded-full bg-subtle px-3 py-1"
      hitSlop={6}
      onPress={() => navigation.navigate("InheritedPolicy", props)}
    >
      <AppText className="text-xs">{gt`Inherited instructions (${{ count }})`}</AppText>
    </Pressable>
  );
}

export function InheritedPolicySheet({ route }: StaticScreenProps<ThreadTarget>) {
  const gt = useGT();
  const navigation = useNavigation();
  const query = useInheritedPolicy(route.params);
  return (
    <FitSheet
      header={
        <SheetHeader title={gt`Inherited instructions`} onClose={() => navigation.goBack()} />
      }
    >
      {query.error ? (
        <Button label={gt`Could not load inherited instructions. Retry`} onPress={query.refresh} />
      ) : null}
      {query.data?.entries.map(({ source, sourceTitle, text }) => (
        <View
          className="gap-1"
          key={source.kind === "group" ? "group:" + source.groupId : "thread:" + source.threadId}
        >
          <AppText className="text-sm text-foreground-muted">
            {source.kind === "group"
              ? gt`Group · ${{ name: sourceTitle }}`
              : gt`Parent · ${{ name: sourceTitle }}`}
          </AppText>
          <AppText selectable>{text}</AppText>
        </View>
      ))}
      {query.data?.truncated && (
        <AppText>{gt`This list shows only the inherited instructions that fit in the size limit.`}</AppText>
      )}
    </FitSheet>
  );
}

export function HierarchyBroadcastSheet({ route }: StaticScreenProps<BroadcastTarget>) {
  const { environmentId, root, title } = route.params;
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const [broadcastId] = useState(uuidv4);
  const [input, setInput] = useState<HierarchyBroadcastPreviewInput>({
    root,
    scope: "direct_children",
    delivery: "steer_active_only",
    includeSettled: false,
  });
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const locked = sending || failed;
  const permitted = useAtomValue(hierarchyEnvironment.send.permissionAtom(environmentId));
  const send = useAtomCommand(hierarchyEnvironment.send, { reportFailure: false });
  const debounced = useDebouncedValue(input, 250);
  const query = useEnvironmentQuery(
    hierarchyEnvironment.preview({ environmentId, input: debounced }),
  );
  const preview = input === debounced && query.isSuccess && !query.isPending ? query.data : null;
  const { count, skipped, canSend } = broadcastPreviewState(
    text,
    preview,
    sending || !permitted,
    failed,
  );
  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    const result = await send({
      environmentId,
      input: { ...input, broadcastId, text: text.trim() },
    });
    setSending(false);
    if (result._tag !== "Success") {
      setFailed(true);
      return;
    }
    const totals = broadcastTotals(result.value);
    navigation.goBack();
    Dialog.alert(
      gt`Delivered to ${{ count: totals.delivered }} threads, ${{ skipped: totals.skipped }} skipped, ${{ failed: totals.failed }} failed`,
    );
  };
  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      header={
        <SheetHeader
          title={gt`Broadcast to active children`}
          subtitle={title}
          dismissDisabled={sending}
          onCancel={() => navigation.goBack()}
          confirm={{
            label: failed ? gt`Retry` : gt`Send`,
            disabled: !canSend,
            loading: sending,
            onPress: () => void submit(),
          }}
        />
      }
    >
      <View className="gap-1">
        <AppTextInput
          className="min-h-28 rounded-xl bg-subtle px-3 py-2 text-base"
          multiline
          textAlignVertical="top"
          editable={!locked}
          accessibilityLabel={gt`Message`}
          placeholder={gt`Message`}
          value={text}
          maxLength={4000}
          onChangeText={setText}
        />
        <AppText className="self-end text-xs text-foreground-muted">{text.length}/4000</AppText>
      </View>
      <View className="gap-2" pointerEvents={locked ? "none" : "auto"}>
        <AppText>{gt`Scope`}</AppText>
        <SegmentedControl
          options={[
            { value: "direct_children", label: gt`Direct children` },
            { value: "all_descendants", label: gt`All descendants` },
          ]}
          selected={input.scope}
          onSelect={(scope) => {
            if (!locked) setInput({ ...input, scope });
          }}
        />
        <AppText>{gt`Delivery`}</AppText>
        <SegmentedControl
          options={[
            { value: "steer_active_only", label: gt`Steer active only` },
            { value: "queue_next_turn", label: gt`Queue next turn` },
          ]}
          selected={input.delivery}
          onSelect={(delivery) => {
            if (!locked) setInput({ ...input, delivery });
          }}
        />
        <View className="flex-row items-center justify-between">
          <AppText>{gt`Include settled threads`}</AppText>
          <ThemedSwitch
            accessibilityLabel={gt`Include settled threads`}
            value={input.includeSettled}
            onValueChange={(includeSettled) => {
              if (!locked) setInput({ ...input, includeSettled });
            }}
          />
        </View>
      </View>
      {failed && (
        <AppText>{gt`Could not confirm delivery. Retry to resume the same broadcast.`}</AppText>
      )}
      {query.error && input === debounced ? (
        <Button label={gt`Could not load recipients. Retry`} onPress={query.refresh} />
      ) : (
        <AppText accessibilityLiveRegion="polite">
          {preview ? m(broadcastPreviewMessage(count, skipped)) : gt`Checking recipients…`}
        </AppText>
      )}
      <View className="gap-1">
        {preview?.recipients.map((row) => (
          <AppText key={row.threadId} numberOfLines={1}>
            {row.title}
          </AppText>
        ))}
        {preview?.skipped.map((row) => (
          <AppText key={row.threadId} className="text-sm text-foreground-muted">
            {row.title} · {m(broadcastReasons[row.reason])}
          </AppText>
        ))}
      </View>
    </FitSheet>
  );
}
