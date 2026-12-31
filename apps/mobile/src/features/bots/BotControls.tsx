import { Pressable, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import type { BotReason, BotOwnerRight, BotReceipt, CommandId } from "@deva/contracts";
import { RegistryContext, useAtomSubscribe, useAtomValue } from "@effect/atom-react";
import { msg, useMessages, useGT } from "gt-react-native";
import { use, useState } from "react";
import { type Home, type Notice, type Registry, useBotCommands } from "./botState";

export const stateLabels = {
  draft: msg("Draft"),
  active: msg("Active"),
  paused: msg("Paused"),
  archived: msg("Archived"),
};
export const healthLabels = {
  ready: msg("Ready"),
  blocked: msg("Blocked"),
  degraded: msg("Degraded"),
  stopping: msg("Stopping"),
};
export const operationLabels: Readonly<Record<string, string>> = {
  "bots.preview": msg("Preview access"),
  "bots.create": msg("Create Bot"),
  "bots.update": msg("Edit Bot"),
  "bots.setState": msg("Change Bot state"),
  "bots.pauseAll": msg("Pause all Bots"),
  "bots.listOwners": msg("View Owners"),
  "bots.linkOwner": msg("Link Owner"),
  "bots.unlinkOwner": msg("Unlink Owner"),
  "bots.directOwner": msg("Direct Owner"),
  "bots.listInvocations": msg("View runs"),
  "bots.audit": msg("View command history"),
  "bots.send": msg("Send messages"),
  "bots.retry": msg("Retry"),
  "bots.stop": msg("Stop"),
  "bots.resetConversation": msg("Reset conversation"),
  "bots.decide": msg("Review request"),
  "bots.memory.list": msg("View memory"),
  "bots.memory.export": msg("Export memory"),
  "bots.memory.get": msg("Inspect fact"),
  "bots.memory.save": msg("Save fact"),
  "bots.memory.edit": msg("Save correction"),
  "bots.memory.retire": msg("Retire fact"),
  "bots.memory.reactivate": msg("Reactivate fact"),
  "bots.memory.setPolicy": msg("Change memory policy"),
  "bots.memory.confirm": msg("Preview memory changes"),
  "bots.memory.clear": msg("Clear memory"),
  "bots.memory.purge": msg("Purge memory"),
  "bots.memory.restore": msg("Restore memory"),
  "bots.memory.provisionEmpty": msg("Create empty memory"),
};
const reasons = {
  revision_conflict: msg("Another device changed this item. Check the latest revision."),
  source_denied: msg("You no longer have access to this action."),
  capability_missing: msg("This server does not support this action."),
  computer_offline: msg("The computer is offline or unassigned."),
  memory_unavailable: msg("Private memory is unavailable."),
  rate_limited: msg("Too many requests. Try again later."),
  quota_held: msg("The server held this run for quota."),
  approval_stale: msg(
    "This request changed or another device already decided. Check the latest decision.",
  ),
  execution_uncertain: msg("Outcome unknown. Check the receipt before you try again."),
  not_found: msg("The server could not find this item."),
  invalid_input: msg("Check the fields and the current Bot state."),
  command_conflict: msg("The server has a different request for this command."),
  generation_conflict: msg("The generation changed. Select the current conversation."),
  policy_changed: msg("Access changed. Preview access again."),
  unavailable: msg("The server is unavailable."),
} satisfies Record<BotReason, string>;
export function BotMessage({ reason }: { reason?: BotReason | undefined }) {
  const m = useMessages();
  const gt = useGT();
  return (
    <Text accessibilityLiveRegion="polite" className="text-foreground-muted">
      {reason ? m(reasons[reason]) : gt`Waiting for current data…`}
    </Text>
  );
}
export function More({
  page,
  cursor,
}: {
  page: { more: (registry: Registry) => void };
  cursor?: string | undefined;
}) {
  const registry = use(RegistryContext);
  const gt = useGT();
  return cursor ? <Button onPress={() => page.more(registry)} label={gt`Load more`} /> : null;
}
export const rights = {
  status: msg("Request status"),
  direct: msg("Send reviewed briefs"),
  readResult: msg("Read results"),
  cancelOwn: msg("Cancel own directives"),
};
export function Rights({
  choices,
  selected,
  change,
}: {
  choices: readonly BotOwnerRight[];
  selected: readonly BotOwnerRight[];
  change: (next: readonly BotOwnerRight[]) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  return (
    <View className="flex-row flex-wrap items-center gap-2">
      <Text accessibilityRole="header" className="font-t3-medium text-lg">{gt`Owner rights`}</Text>
      {choices.map((right) => (
        <Choice
          key={right}
          label={m(rights[right])}
          selected={selected.includes(right)}
          onPress={() =>
            change(
              selected.includes(right) ? selected.filter((r) => r !== right) : [...selected, right],
            )
          }
        />
      ))}
    </View>
  );
}

function Receipt({ receipt }: { receipt: BotReceipt }) {
  const gt = useGT();
  if (receipt.reason || receipt.outcome === "uncertain")
    return <BotMessage reason={receipt.reason ?? "execution_uncertain"} />;
  if (receipt.outstandingStops)
    return (
      <Text accessibilityLiveRegion="polite">{gt`Stops that still need confirmation: ${{ count: String(receipt.outstandingStops) }}`}</Text>
    );
  return (
    <Text accessibilityLiveRegion="polite">
      {receipt.outcome === "rejected"
        ? gt`The server rejected this request.`
        : receipt.outcome === "accepted"
          ? gt`The server accepted this request.`
          : gt`The server applied this request.`}
    </Text>
  );
}
function Recovery({ home, notice }: { home: Home; notice: Notice }) {
  const [query] = useState(() => home.atoms.recover(notice.method, notice.commandId));
  const registry = use(RegistryContext);
  const result = useAtomValue(query);
  useAtomSubscribe(
    query,
    (response) => {
      const receipt = response?.value;
      if (!receipt || receipt.commandId !== notice.commandId || receipt.outcome === "uncertain")
        return;
      const { method, commandId, invocationId } = notice;
      registry.set(
        home.notices,
        registry
          .get(home.notices)
          .map((n) =>
            n === notice
              ? { method, commandId, ...(invocationId ? { invocationId } : {}), receipt }
              : n,
          ),
      );
    },
    { immediate: true },
  );
  return result?.value ? <Receipt receipt={result.value} /> : <BotMessage reason={result?.error} />;
}
function NoticeRow({
  home,
  notice,
  dismiss,
}: {
  home: Home;
  notice: Notice;
  dismiss: (id: CommandId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [attempt, setAttempt] = useState<{ notice: Notice; key: number } | null>(null);
  if (notice.pending)
    return <Text accessibilityLiveRegion="polite">{gt`Waiting for the server…`}</Text>;
  const uncertain =
    notice.error === "execution_uncertain" ||
    notice.receipt?.outcome === "uncertain" ||
    !!notice.receipt?.outstandingStops;
  return (
    <View className="gap-3 rounded-xl border border-border bg-card p-3">
      <Text accessibilityRole="header" className="font-t3-medium text-lg">
        {m(operationLabels[notice.method]!)}
      </Text>
      {attempt?.notice === notice || (uncertain && notice.method === "bots.decide") ? (
        <Recovery key={attempt?.key ?? 0} home={home} notice={notice} />
      ) : notice.error ? (
        <BotMessage reason={notice.error} />
      ) : notice.method === "bots.stop" &&
        (notice.receipt?.outcome === "accepted" || notice.receipt?.outcome === "applied") ? (
        <Text accessibilityLiveRegion="polite">{gt`The server received the stop request. Check Activity for completion.`}</Text>
      ) : notice.receipt ? (
        <Receipt receipt={notice.receipt} />
      ) : null}

      <View className="flex-row flex-wrap items-center gap-2">
        {uncertain && (
          <Button
            onPress={() => setAttempt({ notice, key: (attempt?.key ?? 0) + 1 })}
            label={gt`Check receipt`}
          />
        )}
        <Button tone="text" onPress={() => dismiss(notice.commandId)} label={gt`Dismiss`} />
      </View>
    </View>
  );
}
export function Notices({ home }: { home: Home }) {
  const { notices, dismiss } = useBotCommands(home);
  return notices.map((n) => (
    <NoticeRow key={n.commandId} home={home} notice={n} dismiss={dismiss} />
  ));
}

export function Choice({
  label,
  selected,
  role = "checkbox",
  expanded,
  onPress,
}: {
  label: string;
  role?: "tab" | "checkbox" | "radio";
  selected?: boolean;
  expanded?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={expanded === undefined ? role : "button"}
      accessibilityLabel={label}
      accessibilityState={
        expanded !== undefined
          ? { expanded }
          : role === "tab"
            ? { selected: !!selected }
            : { checked: !!selected }
      }
      onPress={onPress}
      className={
        selected
          ? "min-h-12 justify-center rounded-xl bg-primary px-4 py-2 active:opacity-70"
          : "min-h-12 justify-center rounded-xl bg-secondary px-4 py-2 active:opacity-70"
      }
    >
      <Text className={selected ? "text-primary-foreground" : "text-secondary-foreground"}>
        {label}
      </Text>
    </Pressable>
  );
}
export function Field({
  label,
  value,
  change,
  limit,
  multiline = true,
}: {
  label: string;
  value: string;
  change: (text: string) => void;
  limit?: number;
  multiline?: boolean;
}) {
  return (
    <View className="gap-1">
      <Text>{label}</Text>
      <AppTextInput
        accessibilityLabel={label}
        multiline={multiline}
        maxLength={limit}
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        className="min-h-12 rounded-xl border border-border bg-card px-3 py-2 text-foreground"
        value={value}
        onChangeText={change}
      />
    </View>
  );
}
