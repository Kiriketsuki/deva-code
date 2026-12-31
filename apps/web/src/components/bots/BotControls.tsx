import type { BotReason, BotOwnerRight, BotReceipt, CommandId } from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { msg, useMessages, useGT } from "gt-react";
import { use, useState } from "react";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
    <p role="status" className="text-sm text-muted-foreground">
      {reason ? m(reasons[reason]) : gt`Waiting for current data…`}
    </p>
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
  return cursor ? (
    <Button variant="outline" onClick={() => page.more(registry)}>{gt`Load more`}</Button>
  ) : null;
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
    <fieldset className="flex flex-wrap gap-3">
      <legend className="mb-2 font-medium">{gt`Owner rights`}</legend>
      {choices.map((right) => (
        <label key={right} className="flex items-center gap-2">
          <Checkbox
            checked={selected.includes(right)}
            onCheckedChange={(checked) =>
              change(checked ? [...selected, right] : selected.filter((r) => r !== right))
            }
          />
          {m(rights[right])}
        </label>
      ))}
    </fieldset>
  );
}

function Receipt({ receipt }: { receipt: BotReceipt }) {
  const gt = useGT();
  if (receipt.reason || receipt.outcome === "uncertain")
    return <BotMessage reason={receipt.reason ?? "execution_uncertain"} />;
  if (receipt.outstandingStops)
    return (
      <p role="status">{gt`Stops that still need confirmation: ${{ count: String(receipt.outstandingStops) }}`}</p>
    );
  return (
    <p role="status">
      {receipt.outcome === "rejected"
        ? gt`The server rejected this request.`
        : receipt.outcome === "accepted"
          ? gt`The server accepted this request.`
          : gt`The server applied this request.`}
    </p>
  );
}
function Recovery({ home, notice }: { home: Home; notice: Notice }) {
  const [query] = useState(() => home.atoms.recover(notice.method, notice.input.commandId));
  const result = useAtomValue(query);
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
  const [attempt, setAttempt] = useState(0);
  if (notice.pending) return <p role="status">{gt`Waiting for the server…`}</p>;
  const uncertain =
    notice.error === "execution_uncertain" || notice.receipt?.outcome === "uncertain";
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <strong>{m(operationLabels[notice.method]!)}</strong>
      {notice.error ? (
        <BotMessage reason={notice.error} />
      ) : notice.method === "bots.stop" &&
        (notice.receipt?.outcome === "accepted" || notice.receipt?.outcome === "applied") ? (
        <p role="status">{gt`The server received the stop request. Check Activity for completion.`}</p>
      ) : notice.receipt ? (
        <Receipt receipt={notice.receipt} />
      ) : null}
      {attempt > 0 && <Recovery key={attempt} home={home} notice={notice} />}
      <div className="flex gap-2">
        {uncertain && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setAttempt(attempt + 1)}
          >{gt`Check receipt`}</Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => dismiss(notice.input.commandId)}
        >{gt`Dismiss`}</Button>
      </div>
    </div>
  );
}
export function Notices({ home }: { home: Home }) {
  const { notices, dismiss } = useBotCommands(home);
  return notices.map((n) => (
    <NoticeRow key={n.input.commandId} home={home} notice={n} dismiss={dismiss} />
  ));
}
