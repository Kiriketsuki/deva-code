import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { type BotInvocationSummary, type BotProfile } from "@deva/contracts";
import { useAtom, useAtomValue } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import { useGT, msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { BotMessage, More, operationLabels, Choice, Field } from "./BotControls";
import { RunMemory } from "./BotMemory";
import { validText } from "./BotEditor";
import { type ProfileProps } from "./BotOwners";
import { bots, commandId, type PrivateViews, type Selection, useBotCommands } from "./botState";

const sourceLabels = {
  web: msg("Web"),
  mobile: msg("Mobile"),
  agent: msg("Agent"),
  directive: msg("Owner directive"),
  channel: msg("Channel"),
  schedule: msg("Schedule"),
  heartbeat: msg("Heartbeat"),
  webhook: msg("Webhook"),
  external: msg("External"),
};
const outcomeLabels = {
  applied: msg("Applied"),
  accepted: msg("Accepted"),
  rejected: msg("Rejected"),
  uncertain: msg("Uncertain"),
};
const runLabels = {
  received: msg("Received"),
  queued: msg("Queued"),
  held: msg("Held"),
  preparing: msg("Preparing"),
  submitted: msg("Submitted"),
  running: msg("Running"),
  waiting_for_human: msg("Waiting for review"),
  stopping: msg("Stopping"),
  succeeded: msg("Succeeded"),
  cancelled: msg("Cancelled"),
  expired: msg("Expired"),
  failed: msg("Failed"),
  interrupted: msg("Interrupted"),
  uncertain: msg("Uncertain"),
};
function Invocation({
  home,
  profile,
  views,
  item,
  chat,
}: ProfileProps & { item: BotInvocationSummary; chat: boolean }) {
  const [query] = useState(() =>
    views.query("bots.getInvocation", { botId: item.ref.botId, invocationId: item.invocationId }),
  );
  const result = useAtomValue(query);
  if (!result?.value) return <BotMessage reason={result?.error} />;
  return (
    <>
      <Text className="rounded-lg bg-subtle-strong p-3">{result.value.text}</Text>
      {result.value.result && <Text>{result.value.result}</Text>}
      {!chat &&
        home.capabilities?.privateMemory &&
        profile.allowedActions.includes("bots.memory.list") && (
          <RunMemory {...{ home, profile, views }} detail={result.value} />
        )}
    </>
  );
}
function Directive({ views, item }: { views: PrivateViews; item: BotInvocationSummary }) {
  const gt = useGT();
  const [query] = useState(() =>
    views.query("bots.getDirective", { botId: item.ref.botId, invocationId: item.invocationId }),
  );
  const result = useAtomValue(query);
  if (!result?.value) return <BotMessage reason={result?.error} />;
  const { directive, canReadResult, result: reply } = result.value;
  return (
    <View className="gap-3">
      <Text>
        {directive.execution?.projectId} {directive.execution?.threadId ?? directive.linkId}
      </Text>
      {directive.status === "held" && (
        <Text accessibilityLiveRegion="polite">{gt`The server held this target. Check access and pending reviews.`}</Text>
      )}
      {!canReadResult ? (
        <Text>{gt`This link lacks permission to read results.`}</Text>
      ) : (
        <Text>{reply}</Text>
      )}
    </View>
  );
}
export function Audit({ views, profile }: { views: PrivateViews; profile: BotProfile }) {
  const gt = useGT();
  const m = useMessages();
  const [page] = useState(() => views.pages("bots.audit", { botId: profile.ref.botId }));
  const result = useAtomValue(page.atom);
  if (!result?.value) return <BotMessage reason={result?.error} />;
  return (
    <View className="gap-3">
      <Text
        accessibilityRole="header"
        className="font-t3-medium text-lg"
      >{gt`Command history`}</Text>
      {result.value.items.map((item) => (
        <View key={item.commandId} className="gap-3 rounded-xl border border-border bg-card p-3">
          <Text>
            {DateTime.toDateUtc(item.at).toLocaleString()} ·{" "}
            {operationLabels[item.operation] ? m(operationLabels[item.operation]) : gt`Bot action`}{" "}
            · {m(outcomeLabels[item.outcome])}
          </Text>
          {item.reason && <BotMessage reason={item.reason} />}
        </View>
      ))}
      <More page={page} cursor={result.value.nextCursor} />
    </View>
  );
}
function Run({
  home,
  profile,
  views,
  item,
  chat,
}: ProfileProps & { item: BotInvocationSummary; chat: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const { run, notices, busy } = useBotCommands(home);
  const canStop = useAtomValue(home.permission("bots.stop"));
  const retry = useAtomValue(home.permission("bots.retry"));
  const { invocationId, status } = item;
  const botId = profile.ref.botId;
  const isChat = item.source === "web" || item.source === "mobile";
  const active =
    isChat && !["succeeded", "expired", "cancelled", "interrupted", "failed"].includes(status);
  const stopping =
    active &&
    (status === "stopping" ||
      notices.some(
        (n) =>
          n.method === "bots.stop" &&
          n.invocationId === invocationId &&
          (n.pending ||
            (n.receipt && n.receipt.outcome !== "rejected") ||
            n.error === "execution_uncertain"),
      ));
  return (
    <View className="gap-3 rounded-xl border border-border bg-card p-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text className="text-foreground-muted">
          {DateTime.toDateUtc(item.receivedAt).toLocaleString()} · {m(sourceLabels[item.source])} ·{" "}
          {m(runLabels[item.status])}
        </Text>
        {active && canStop && status !== "stopping" && (
          <Button
            tone="danger"
            disabled={busy("bots.stop")}
            onPress={() => void run("bots.stop", { botId, invocationId, commandId: commandId() })}
            label={gt`Stop`}
          />
        )}
        {isChat &&
          retry &&
          profile.state === "active" &&
          ["failed", "interrupted", "cancelled"].includes(status) && (
            <Button
              disabled={busy("bots.retry")}
              onPress={() =>
                void run("bots.retry", { botId, invocationId, commandId: commandId() })
              }
              label={gt`Retry`}
            />
          )}
        {!chat && (isChat || item.source === "directive") && (
          <Choice expanded={expanded} onPress={() => setExpanded(!expanded)} label={gt`Details`} />
        )}
      </View>
      {stopping && (
        <Text accessibilityLiveRegion="polite">{gt`Stop requested. The server has not confirmed completion.`}</Text>
      )}
      {item.reason && <BotMessage reason={item.reason} />}
      {(chat || expanded) &&
        (isChat ? (
          <Invocation {...{ home, profile, views, item, chat }} />
        ) : item.source === "directive" ? (
          <Directive {...{ views, item }} />
        ) : null)}
    </View>
  );
}
export function BotActivity({
  home,
  profile,
  views,
  chat,
  selected,
  select,
}: ProfileProps & { chat: boolean; selected: Selection; select: (value: Selection) => void }) {
  const gt = useGT();
  const { registry, run, busy } = useBotCommands(home);
  const { botId, homeEnvironmentId } = profile.ref;
  const [page] = useState(() => views.pages("bots.listInvocations", { botId }));
  const result = useAtomValue(page.atom);
  const send = useAtomValue(home.permission("bots.send"));
  const reset = useAtomValue(home.permission("bots.resetConversation"));
  const draftAtom = bots.draftAtom({
    homeEnvironmentId,
    botId,
    principal: home.principal,
    audienceId: profile.audienceId,
    generation: profile.resources.memory.generation,
  });
  const [text, setText] = useAtom(draftAtom);
  if (!result?.value) return <BotMessage reason={result?.error} />;
  const items = result.value.items;
  const chats = items.filter((i) => i.source === "web" || i.source === "mobile");
  const current =
    typeof selected === "string" ? chats.find((i) => i.invocationId === selected) : selected;
  const conversation = current
    ? { conversationId: current.conversationId, generation: current.generation }
    : null;
  const rows = chat
    ? chats
        .filter(
          (i) =>
            i.conversationId === conversation?.conversationId &&
            i.generation === conversation.generation,
        )
        .reverse()
    : items;
  const submit = async () => {
    const receipt = await run("bots.send", {
      botId,
      commandId: commandId(),
      conversation: conversation ?? "new",
      text,
    });
    if (!receipt) return;
    if (registry.get(draftAtom) === text) setText("");
    if (receipt.invocationId) select(receipt.invocationId);
  };
  return (
    <View className="gap-3">
      {chat && (
        <>
          <View className="flex-row flex-wrap items-center gap-2">
            <Choice
              role="tab"
              selected={selected === "new"}
              onPress={() => select("new")}
              label={gt`New conversation`}
            />
            {chats
              .filter(
                (row, index) =>
                  chats.findIndex(
                    (i) =>
                      i.conversationId === row.conversationId && i.generation === row.generation,
                  ) === index,
              )
              .map((row) => (
                <Choice
                  role="tab"
                  key={JSON.stringify([row.conversationId, row.generation])}
                  selected={
                    row.conversationId === conversation?.conversationId &&
                    row.generation === conversation.generation
                  }
                  onPress={() =>
                    select({ conversationId: row.conversationId, generation: row.generation })
                  }
                  label={gt`Chat ${{ id: row.conversationId.slice(-6) }}, generation ${{ number: String(row.generation) }}`}
                />
              ))}
          </View>
          {selected !== "new" && !current && <BotMessage reason="generation_conflict" />}
        </>
      )}
      {rows.map((item) => (
        <Run key={item.invocationId} {...{ home, profile, views, item, chat }} />
      ))}
      <More page={page} cursor={result.value.nextCursor} />
      {chat ? (
        <View className="gap-3">
          <Field label={gt`Private message`} value={text} change={setText} />

          <View className="flex-row flex-wrap items-center gap-2">
            <Button
              disabled={
                !send ||
                !profile.allowedActions.includes("bots.send") ||
                profile.state !== "active" ||
                (!conversation && selected !== "new") ||
                !validText(text, 16384) ||
                busy("bots.send")
              }
              onPress={() => void submit()}
              label={gt`Send`}
            />
            {conversation && reset && profile.state === "active" && (
              <Button
                disabled={busy("bots.resetConversation")}
                onPress={async () => {
                  const receipt = await run("bots.resetConversation", {
                    commandId: commandId(),
                    botId,
                    conversation,
                  });
                  if (receipt) select({ ...conversation, generation: conversation.generation + 1 });
                }}
                label={gt`Reset conversation`}
              />
            )}
          </View>
        </View>
      ) : profile.allowedActions.includes("bots.audit") ? (
        <Audit {...{ views, profile }} />
      ) : null}
    </View>
  );
}
