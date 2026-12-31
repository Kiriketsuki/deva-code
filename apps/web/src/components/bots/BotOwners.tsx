import {
  type BotProfile,
  type BotOwnerLink,
  type BotOwnerRight,
  type BotDecisionId,
  type BotId,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { BotMessage, More, Rights, rights } from "./BotControls";
import { type Home, type PrivateViews, commandId, useBotCommands } from "./botState";
import { validText } from "./BotEditor";

export interface ProfileProps {
  home: Home;
  profile: BotProfile;
  views: PrivateViews;
}

function Owner({
  home,
  profile,
  link,
  title,
  review,
}: {
  home: Home;
  profile: BotProfile;
  link: BotOwnerLink;
  title: string;
  review: (id: BotDecisionId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { run, busy } = useBotCommands(home);
  const [brief, setBrief] = useState("");
  const handle = { botId: profile.ref.botId, linkId: link.linkId, linkRevision: link.revision };
  const unlink = useAtomValue(home.permission("bots.unlinkOwner"));
  const direct =
    useAtomValue(home.permission("bots.directOwner")) &&
    profile.state === "active" &&
    link.state === "active";
  const send = async (text: string) => {
    const receipt = await run("bots.directOwner", {
      ...handle,
      commandId: commandId(),
      brief: text,
    });
    if (receipt?.decisionId) review(receipt.decisionId);
  };
  return (
    <article className="space-y-3 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{title}</h3>
        {unlink && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy("bots.unlinkOwner")}
            onClick={() =>
              void run("bots.unlinkOwner", {
                ...handle,
                commandId: commandId(),
                expectedRevision: profile.revision,
              })
            }
          >{gt`Unlink`}</Button>
        )}
      </div>
      <p className="text-muted-foreground">
        {link.rights.map((right) => m(rights[right])).join(" · ")}
      </p>
      {direct && link.rights.includes("status") && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy("bots.directOwner")}
          onClick={() => void send("status")}
        >{gt`Request status`}</Button>
      )}
      {direct && home.capabilities?.nativeDecisions && link.rights.includes("direct") && (
        <>
          <label className="grid gap-1">
            {gt`Custom brief (1,024 bytes maximum)`}
            <Textarea
              value={brief}
              onChange={(event) => setBrief(event.target.value)}
              maxLength={1024}
            />
          </label>
          <Button
            size="sm"
            disabled={
              busy("bots.directOwner") || !validText(brief, 1024) || brief.trim() === "status"
            }
            onClick={() => void send(brief)}
          >{gt`Review brief`}</Button>
        </>
      )}
    </article>
  );
}
export function BotOwners({
  home,
  profile,
  views,
  review,
}: ProfileProps & { review: (id: BotDecisionId) => void }) {
  const gt = useGT();
  const { run, busy } = useBotCommands(home);
  const { botId, homeEnvironmentId } = profile.ref;
  const [page] = useState(() => views.pages("bots.listOwners", { botId }));
  const result = useAtomValue(page.atom);
  const canLink = useAtomValue(home.permission("bots.linkOwner"));
  const threads = useVisibleThreadShells().filter(
    (t) =>
      t.environmentId === homeEnvironmentId &&
      t.constitutionSummary?.threadRole === "owner" &&
      !t.archivedAt &&
      (!t.handoff || t.handoff.state === "failed") &&
      profile.allowedProjects.includes(t.projectId),
  );
  const projects = useProjects().filter((p) => p.environmentId === homeEnvironmentId);
  const [selected, setSelected] = useState<readonly BotOwnerRight[]>(
    profile.role.rights.filter((r) => r === "status"),
  );
  const title = (projectId: string, threadId: string) =>
    (projects.find((p) => p.id === projectId)?.title ?? projectId) +
    " / " +
    (threads.find((t) => t.id === threadId)?.title ?? threadId);
  if (!result?.value) return <BotMessage reason={result?.error} />;
  const links = result.value.items;
  return (
    <section className="space-y-3 text-sm">
      {links.map((link) => (
        <Owner
          key={link.linkId}
          {...{ home, profile, link, review }}
          title={title(link.projectId, link.ownerThreadId)}
        />
      ))}
      <More page={page} cursor={result.value.nextCursor} />
      {canLink && profile.state !== "archived" && (
        <>
          <h3 className="font-medium">{gt`Link an existing Owner`}</h3>
          <Rights selected={selected} choices={profile.role.rights} change={setSelected} />
          {!selected.includes("status") && (
            <p>{gt`The home lists only links with status access. Include that right to manage this link.`}</p>
          )}
          {threads.length === 0 && <p>{gt`No Owners in the allowed projects.`}</p>}
          {threads
            .filter((t) => !links.some((l) => l.ownerThreadId === t.id))
            .map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-3">
                {title(t.projectId, t.id)}
                <Button
                  size="sm"
                  aria-label={gt`Link ${{ owner: title(t.projectId, t.id) }}`}
                  disabled={!selected.includes("status") || busy("bots.linkOwner")}
                  onClick={() =>
                    void run("bots.linkOwner", {
                      commandId: commandId(),
                      botId,
                      expectedRevision: profile.revision,
                      environmentId: homeEnvironmentId,
                      projectId: t.projectId,
                      ownerThreadId: t.id,
                      constitutionRevision: t.constitutionSummary!.revision,
                      rights: selected,
                    })
                  }
                >{gt`Link`}</Button>
              </div>
            ))}
        </>
      )}
    </section>
  );
}

export function BotInbox({
  home,
  botId,
  decisionId,
}: {
  home: Home;
  botId?: BotId;
  decisionId?: BotDecisionId | undefined;
}) {
  const gt = useGT();
  const { navigate } = useBotCommands(home);
  const [page] = useState(() => home.atoms.pages("bots.inbox", {}));
  const result = useAtomValue(page.atom);
  if (!result?.value) return <BotMessage reason={result?.error} />;
  const items = result.value.items.filter(
    (item) =>
      (!botId || item.ref.botId === botId) && (!decisionId || item.decisionId === decisionId),
  );
  return (
    <section className="space-y-3">
      <h2 className="font-semibold">{gt`Needs You`}</h2>
      {items.map((item) => (
        <div key={item.decisionId} className="flex items-center justify-between gap-2 text-sm">
          <span>{item.ref.botId}</span>
          <Button
            size="sm"
            onClick={() =>
              navigate({ kind: "profile", botId: item.ref.botId, decisionId: item.decisionId })
            }
          >{gt`Review request`}</Button>
        </div>
      ))}
      {items.length === 0 && !result.value.nextCursor && (
        <p role="status">
          {decisionId ? gt`This request is no longer pending.` : gt`No pending requests.`}
        </p>
      )}
      <More page={page} cursor={result.value.nextCursor} />
    </section>
  );
}

export function BotReview({
  home,
  profile,
  views,
  decisionId,
}: ProfileProps & { decisionId: BotDecisionId }) {
  const gt = useGT();
  const { run, busy } = useBotCommands(home);
  const [query] = useState(() =>
    views.query("bots.getAction", { botId: profile.ref.botId, decisionId }),
  );
  const result = useAtomValue(query);
  const canDecide = useAtomValue(home.permission("bots.decide"));
  if (!result?.value) return <BotMessage reason={result?.error} />;
  const card = result.value;
  const statuses = {
    approved: gt`Approved`,
    declined: gt`Declined`,
    expired: gt`Expired`,
    cancelled: gt`Cancelled`,
    superseded: gt`Superseded`,
    pending: gt`Pending`,
  };
  return (
    <article className="space-y-3 rounded-xl border p-4 text-sm">
      <div className="flex justify-between">
        <h2 className="font-semibold">{gt`Review request`}</h2>
        <strong role="status">{statuses[card.status]}</strong>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        <dt>{gt`Requester`}</dt>
        <dd>{card.requester}</dd>
        <dt>{gt`Action`}</dt>
        <dd>{card.operation}</dd>
        <dt>{card.operation === "owner_brief" ? gt`Project` : gt`Scope`}</dt>
        <dd>{card.scope}</dd>
        <dt>{card.operation === "owner_brief" ? gt`Owner` : gt`Destination`}</dt>
        <dd>{card.destination}</dd>
        {card.source && (
          <>
            <dt>{gt`Decision source`}</dt>
            <dd>{card.source}</dd>
          </>
        )}
        {card.deliveryStatus && (
          <>
            <dt>{gt`Delivery`}</dt>
            <dd>{card.deliveryStatus}</dd>
          </>
        )}
      </dl>
      <p className="whitespace-pre-wrap rounded-md bg-muted p-3">{card.consequences}</p>
      {canDecide && card.status === "pending" && (
        <div className="flex flex-wrap gap-2">
          {card.options.map((option) => (
            <Button
              key={option.optionId}
              disabled={busy("bots.decide")}
              variant={option.decision === "accept" ? "default" : "outline"}
              onClick={() =>
                void run("bots.decide", {
                  commandId: commandId(),
                  decisionId: card.decisionId,
                  expectedRevision: card.revision,
                  digest: card.digest,
                  optionId: option.optionId,
                })
              }
            >
              {option.label}
            </Button>
          ))}
        </div>
      )}
    </article>
  );
}
