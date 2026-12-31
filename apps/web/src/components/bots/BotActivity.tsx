import { type BotInvocationSummary, type BotProfile } from "@deva/contracts";
import { useAtom, useAtomValue } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import { useGT, msg, useMessages } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { BotMessage, More, operationLabels } from "./BotControls";
import { RunMemory } from "./BotMemory";
import { validText } from "./BotEditor";
import { type ProfileProps } from "./BotOwners";
import { bots, commandId, type PrivateViews, type Selection, useBotCommands } from "./botState";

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
      <p className="whitespace-pre-wrap rounded-lg bg-muted p-3">{result.value.text}</p>
      {result.value.result && <p className="whitespace-pre-wrap">{result.value.result}</p>}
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
    <div className="space-y-2">
      <p>
        {directive.execution?.projectId} {directive.execution?.threadId ?? directive.linkId}
      </p>
      {directive.status === "held" && (
        <p role="status">{gt`The server held this target. Check access and pending reviews.`}</p>
      )}
      {!canReadResult ? (
        <p>{gt`This link lacks permission to read results.`}</p>
      ) : (
        <p className="whitespace-pre-wrap">{reply}</p>
      )}
    </div>
  );
}
export function Audit({ views, profile }: { views: PrivateViews; profile: BotProfile }) {
  const gt = useGT();
  const m = useMessages();
  const [page] = useState(() => views.pages("bots.audit", { botId: profile.ref.botId }));
  const result = useAtomValue(page.atom);
  if (!result?.value) return <BotMessage reason={result?.error} />;
  return (
    <section className="space-y-2">
      <h3 className="font-medium">{gt`Command history`}</h3>
      {result.value.items.map((item) => (
        <div key={item.commandId} className="border-t py-2">
          <p>
            {DateTime.toDateUtc(item.at).toLocaleString()} ·{" "}
            {operationLabels[item.operation] ? m(operationLabels[item.operation]) : item.operation}{" "}
            · {item.outcome}
          </p>
          {item.reason && <BotMessage reason={item.reason} />}
        </div>
      ))}
      <More page={page} cursor={result.value.nextCursor} />
    </section>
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
          "invocationId" in n.input &&
          n.input.invocationId === invocationId &&
          (n.pending || n.receipt || n.error === "execution_uncertain"),
      ));
  return (
    <article className="space-y-2 border-t py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {DateTime.toDateUtc(item.receivedAt).toLocaleString()} · {item.source} ·{" "}
          {m(runLabels[item.status])}
        </span>
        {active && canStop && status !== "stopping" && (
          <Button
            size="sm"
            variant="destructive"
            data-bot-stop=""
            aria-keyshortcuts="Control+Shift+."
            disabled={busy("bots.stop")}
            onClick={() => void run("bots.stop", { botId, invocationId, commandId: commandId() })}
          >{gt`Stop`}</Button>
        )}
        {isChat &&
          retry &&
          profile.state === "active" &&
          ["failed", "interrupted", "cancelled"].includes(status) && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy("bots.retry")}
              onClick={() =>
                void run("bots.retry", { botId, invocationId, commandId: commandId() })
              }
            >{gt`Retry`}</Button>
          )}
        {!chat && (isChat || item.source === "directive") && (
          <Button
            variant="outline"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >{gt`Details`}</Button>
        )}
      </div>
      {stopping && (
        <p role="status">{gt`Stop requested. The server has not confirmed completion.`}</p>
      )}
      {item.reason && <BotMessage reason={item.reason} />}
      {(chat || expanded) &&
        (isChat ? (
          <Invocation {...{ home, profile, views, item, chat }} />
        ) : item.source === "directive" ? (
          <Directive {...{ views, item }} />
        ) : null)}
    </article>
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
    <section className="space-y-3 text-sm">
      {chat && (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={selected === "new" ? "default" : "outline"}
              onClick={() => select("new")}
            >{gt`New conversation`}</Button>
            {chats
              .filter(
                (row, index) =>
                  chats.findIndex(
                    (i) =>
                      i.conversationId === row.conversationId && i.generation === row.generation,
                  ) === index,
              )
              .map((row) => (
                <Button
                  size="sm"
                  key={row.conversationId}
                  variant={
                    row.conversationId === conversation?.conversationId ? "default" : "outline"
                  }
                  onClick={() =>
                    select({ conversationId: row.conversationId, generation: row.generation })
                  }
                >
                  {row.conversationId.slice(-6)} ·{" "}
                  {gt`Generation ${{ number: String(row.generation) }}`}
                </Button>
              ))}
          </div>
          <p className="text-muted-foreground">{gt`Ctrl+Shift+. stops the first visible active or queued run.`}</p>
          {selected !== "new" && !current && <BotMessage reason="generation_conflict" />}
        </>
      )}
      {rows.map((item) => (
        <Run key={item.invocationId} {...{ home, profile, views, item, chat }} />
      ))}
      <More page={page} cursor={result.value.nextCursor} />
      {chat ? (
        <div className="space-y-2">
          <label className="grid gap-1">
            {gt`Private message`}
            <Textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={
                !send ||
                !profile.allowedActions.includes("bots.send") ||
                profile.state !== "active" ||
                (!conversation && selected !== "new") ||
                !validText(text, 16384) ||
                busy("bots.send")
              }
              onClick={() => void submit()}
            >{gt`Send`}</Button>
            {conversation && reset && profile.state === "active" && (
              <Button
                variant="outline"
                disabled={busy("bots.resetConversation")}
                onClick={async () => {
                  const receipt = await run("bots.resetConversation", {
                    commandId: commandId(),
                    botId,
                    conversation,
                  });
                  if (receipt) select({ ...conversation, generation: conversation.generation + 1 });
                }}
              >{gt`Reset conversation`}</Button>
            )}
          </div>
        </div>
      ) : profile.allowedActions.includes("bots.audit") ? (
        <Audit {...{ views, profile }} />
      ) : null}
    </section>
  );
}
