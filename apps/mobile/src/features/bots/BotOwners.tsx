import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  type BotProfile,
  type BotOwnerLink,
  type BotOwnerRight,
  type BotDecisionId,
  type BotId,
} from "@deva/contracts";
import { useAtomSubscribe, useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { BotMessage, More, Rights, rights, Field } from "./BotControls";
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
    <View className="gap-3 rounded-xl border border-border bg-card p-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text accessibilityRole="header" className="font-t3-medium text-lg">
          {title}
        </Text>
        {unlink && (
          <Button
            disabled={busy("bots.unlinkOwner")}
            onPress={() =>
              void run("bots.unlinkOwner", {
                ...handle,
                commandId: commandId(),
                expectedRevision: profile.revision,
              })
            }
            label={gt`Unlink`}
          />
        )}
      </View>
      <Text className="text-foreground-muted">
        {link.rights.map((right) => m(rights[right])).join(" · ")}
      </Text>
      {direct && link.rights.includes("status") && profile.role.rights.includes("status") && (
        <Button
          disabled={busy("bots.directOwner")}
          onPress={() => void send("status")}
          label={gt`Request status`}
        />
      )}
      {direct &&
        home.capabilities?.nativeDecisions &&
        link.rights.includes("direct") &&
        profile.role.rights.includes("direct") && (
          <>
            <Field
              label={gt`Custom brief (1,024 bytes maximum)`}
              value={brief}
              change={setBrief}
              limit={1024}
            />

            <Button
              disabled={
                busy("bots.directOwner") || !validText(brief, 1024) || brief.trim() === "status"
              }
              onPress={() => void send(brief)}
              label={gt`Review brief`}
            />
          </>
        )}
    </View>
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
  const grants = selected.filter((r) => profile.role.rights.includes(r));
  const title = (projectId: string, threadId: string) =>
    (projects.find((p) => p.id === projectId)?.title ?? projectId) +
    " / " +
    (threads.find((t) => t.id === threadId)?.title ?? threadId);
  if (!result?.value) return <BotMessage reason={result?.error} />;
  const links = result.value.items;
  return (
    <View className="gap-3">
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
          <Text
            accessibilityRole="header"
            className="font-t3-medium text-lg"
          >{gt`Link an existing Owner`}</Text>
          <Rights selected={grants} choices={profile.role.rights} change={setSelected} />
          {!grants.includes("status") && (
            <Text>{gt`The home lists only links with status access. Include that right to manage this link.`}</Text>
          )}
          {threads.length === 0 && <Text>{gt`No Owners in the allowed projects.`}</Text>}
          {threads
            .filter((t) => !links.some((l) => l.ownerThreadId === t.id))
            .map((t) => (
              <View key={t.id} className="flex-row flex-wrap items-center gap-2">
                <Text>{title(t.projectId, t.id)}</Text>
                <Button
                  accessibilityLabel={gt`Link ${{ owner: title(t.projectId, t.id) }}`}
                  disabled={!grants.includes("status") || busy("bots.linkOwner")}
                  onPress={() =>
                    void run("bots.linkOwner", {
                      commandId: commandId(),
                      botId,
                      expectedRevision: profile.revision,
                      environmentId: homeEnvironmentId,
                      projectId: t.projectId,
                      ownerThreadId: t.id,
                      constitutionRevision: t.constitutionSummary!.revision,
                      rights: grants,
                    })
                  }
                  label={gt`Link`}
                />
              </View>
            ))}
        </>
      )}
    </View>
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
  // Resolve the home inbox reference once. Keep the card open when it leaves the pending list.
  useAtomSubscribe(
    page.atom,
    (snapshot) => {
      if (!decisionId) return;
      const match = snapshot?.value?.items.find(
        (item) =>
          item.decisionId === decisionId && item.ref.homeEnvironmentId === home.homeEnvironmentId,
      );
      if (match) navigate({ kind: "profile", botId: match.ref.botId, decisionId });
    },
    { immediate: true },
  );
  if (!result?.value) return <BotMessage reason={result?.error} />;
  const items = result.value.items.filter(
    (item) => !decisionId && (!botId || item.ref.botId === botId),
  );
  return (
    <View className="gap-3">
      <Text accessibilityRole="header" className="font-t3-medium text-lg">{gt`Needs You`}</Text>
      {items.map((item) => (
        <View key={item.decisionId} className="flex-row flex-wrap items-center gap-2">
          <Text>{item.ref.botId}</Text>
          <Button
            onPress={() =>
              navigate({ kind: "profile", botId: item.ref.botId, decisionId: item.decisionId })
            }
            label={gt`Review request`}
          />
        </View>
      ))}
      {items.length === 0 && !result.value.nextCursor && (
        <Text accessibilityLiveRegion="polite">
          {decisionId ? gt`This request is no longer pending.` : gt`No pending requests.`}
        </Text>
      )}
      <More page={page} cursor={result.value.nextCursor} />
    </View>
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
  if (
    card.decisionId !== decisionId ||
    card.ref.botId !== profile.ref.botId ||
    card.ref.homeEnvironmentId !== home.homeEnvironmentId
  )
    return <BotMessage reason="approval_stale" />;
  const delivery = {
    pending_approval: gt`Waiting for approval`,
    ready: gt`Ready`,
    sending: gt`Sending`,
    sent: gt`Sent`,
    retry_at: gt`Retry scheduled`,
    denied: gt`Denied`,
    expired: gt`Expired`,
    cancelled: gt`Cancelled`,
    failed: gt`Failed`,
    uncertain: gt`Uncertain`,
  };
  const statuses = {
    approved: gt`Approved`,
    declined: gt`Declined`,
    expired: gt`Expired`,
    cancelled: gt`Cancelled`,
    superseded: gt`Superseded`,
    pending: gt`Pending`,
  };
  return (
    <View className="gap-3 rounded-xl border border-border bg-card p-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text
          accessibilityRole="header"
          className="font-t3-medium text-lg"
        >{gt`Review request`}</Text>
        <Text
          accessibilityLiveRegion="polite"
          accessibilityRole="header"
          className="font-t3-medium text-lg"
        >
          {statuses[card.status]}
        </Text>
      </View>
      <View className="gap-3">
        <Text className="text-foreground-muted">{gt`Requester`}</Text>
        <Text>{card.requester}</Text>
        <Text className="text-foreground-muted">{gt`Action`}</Text>
        <Text>
          {card.operation === "owner_brief"
            ? gt`Owner brief`
            : card.operation === "same_dm_release"
              ? gt`Direct message`
              : card.operation}
        </Text>
        <Text className="text-foreground-muted">
          {card.operation === "owner_brief" ? gt`Project` : gt`Scope`}
        </Text>
        <Text>{card.scope}</Text>
        <Text className="text-foreground-muted">
          {card.operation === "owner_brief" ? gt`Owner` : gt`Destination`}
        </Text>
        <Text>{card.destination}</Text>
        {card.source && (
          <>
            <Text className="text-foreground-muted">{gt`Decision source`}</Text>
            <Text>
              {card.source === "verifiedDm" ? gt`Verified direct message` : gt`Native review`}
            </Text>
          </>
        )}
        {card.deliveryStatus && (
          <>
            <Text className="text-foreground-muted">{gt`Delivery`}</Text>
            <Text>{delivery[card.deliveryStatus]}</Text>
          </>
        )}
      </View>
      <Text className="rounded-lg bg-subtle-strong p-3">{card.consequences}</Text>
      {canDecide && card.status === "pending" && (
        <View className="flex-row flex-wrap items-center gap-2">
          {card.options.map((option) => (
            <Button
              key={option.optionId}
              disabled={busy("bots.decide")}
              tone={option.decision === "accept" ? "primary" : "secondary"}
              onPress={() =>
                void run("bots.decide", {
                  commandId: commandId(),
                  decisionId: card.decisionId,
                  expectedRevision: card.revision,
                  digest: card.digest,
                  optionId: option.optionId,
                })
              }
              label={option.label}
            />
          ))}
        </View>
      )}
    </View>
  );
}
