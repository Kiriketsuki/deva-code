import {
  type BotDecisionId,
  type BotPreview,
  type BotProfile,
  type BotReason,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Audit, BotActivity } from "./BotActivity";
import {
  BotMessage,
  More,
  Notices,
  rights,
  stateLabels,
  healthLabels,
  operationLabels,
} from "./BotControls";
import { BotEditor } from "./BotEditor";
import { BotInbox, BotOwners, BotReview } from "./BotOwners";
import { type Home, type BotPage, type Tab, commandId, useBotCommands } from "./botState";

function Directory({ home }: { home: Home }) {
  const gt = useGT();
  const m = useMessages();
  const { navigate } = useBotCommands(home);
  const [page] = useState(() => home.atoms.pages("bots.list", {}));
  const result = useAtomValue(page.atom);
  if (!result?.value) return <BotMessage reason={result?.error} />;
  return (
    <section className="space-y-2">
      {result.value.items.length === 0 && <p>{gt`No Bots yet. Create a draft to start.`}</p>}
      {result.value.items.map((bot) => (
        <article key={bot.ref.botId} className="space-y-1 border-t py-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold">{bot.name}</h3>
              <p className="text-sm text-muted-foreground">
                {m(stateLabels[bot.state])} · {m(healthLabels[bot.health])} ·{" "}
                {gt`Queued: ${{ count: String(bot.queued) }}`} ·{" "}
                {gt`Pending: ${{ count: String(bot.pendingDecisions) }}`}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => navigate({ kind: "profile", botId: bot.ref.botId })}
            >{gt`Open profile`}</Button>
          </div>
          {bot.reason && <BotMessage reason={bot.reason} />}
        </article>
      ))}
      <More page={page} cursor={result.value.nextCursor} />
    </section>
  );
}

type Preview = {
  revision: number;
  audience: string;
  generation: number;
  value?: BotPreview;
  error?: BotReason;
};
function Overview({ profile, preview }: { profile: BotProfile; preview: Preview | null }) {
  const gt = useGT();
  const m = useMessages();
  const computer = profile.resources.computer;
  return (
    <section className="space-y-3 text-sm">
      <p>{profile.purpose}</p>
      {profile.state === "active" && (
        <p className="text-muted-foreground">{gt`Pause and preview the saved settings before you resume with expanded access.`}</p>
      )}
      <p className="whitespace-pre-wrap">{profile.instructions}</p>
      <h3 className="font-semibold">{gt`Staged access`}</h3>
      <p>
        {computer.kind === "host"
          ? gt`Trusted host. Administrators can read transcripts. This is not an isolated guest.`
          : computer.kind === "personal"
            ? gt`Personal computer`
            : gt`No computer assigned`}
      </p>
      <p>
        {computer.kind === "host"
          ? computer.environmentId
          : computer.kind === "personal"
            ? computer.computerId
            : null}
      </p>
      <p>
        {profile.route.primary.instanceId} / {profile.route.primary.model}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        <dt>{gt`Default project`}</dt>
        <dd>{profile.defaultProjectId}</dd>
        <dt>{gt`Allowed projects`}</dt>
        <dd>{profile.allowedProjects.join(", ")}</dd>
        <dt>{gt`Owner rights`}</dt>
        <dd>{profile.role.rights.map((right) => m(rights[right])).join(", ") || gt`None`}</dd>
        <dt>{gt`Daily starts`}</dt>
        <dd>{profile.limits.startsPerDay}</dd>
        <dt>{gt`Active minutes`}</dt>
        <dd>{profile.limits.activeMinutes}</dd>
      </dl>
      <p className="text-muted-foreground">{gt`Each Owner link can grant fewer rights. The home checks access again for each request.`}</p>
      {preview?.error && <BotMessage reason={preview.error} />}
      {preview?.value && (
        <div role="status" className="space-y-1 rounded-lg border p-3">
          <h3 className="font-medium">
            {preview.value.health === "ready" ? gt`Access preview ready` : gt`Activation blocked`}
          </h3>
          <p>{gt`Available actions`}</p>
          <p>
            {profile.allowedActions
              .map((action) => (operationLabels[action] ? m(operationLabels[action]) : action))
              .join(", ")}
          </p>
          {preview.value.reasons.map((reason) => (
            <BotMessage key={reason} reason={reason} />
          ))}
        </div>
      )}
    </section>
  );
}
function Profile({ home, page }: { home: Home; page: Extract<BotPage, { kind: "profile" }> }) {
  const m = useMessages();
  const { botId, decisionId: reviewId } = page;
  const gt = useGT();
  const { run, busy, registry, navigate } = useBotCommands(home);
  const tab = page.tab ?? (reviewId ? "needs" : "overview");
  const [stage, setStage] = useState<Preview | null>(null);

  const read = useAtomValue(home.atoms.profile(botId));
  const stateAllowed = useAtomValue(home.permission("bots.setState"));
  const canPreview = useAtomValue(home.permission("bots.preview"));
  const canEdit = useAtomValue(home.permission("bots.update"));
  const profile = read?.value;
  if (
    !profile ||
    profile.ref.homeEnvironmentId !== home.homeEnvironmentId ||
    profile.ref.botId !== botId
  )
    return <BotMessage reason={read?.error} />;
  const { revision, state, audienceId, allowedActions } = profile;
  const generation = profile.resources.memory.generation;
  const views = home.atoms.forBot(botId, audienceId, generation);
  const props = { home, profile, views };
  const scope = JSON.stringify([audienceId, generation]);
  const setTab = (next: Tab, decisionId?: BotDecisionId) => {
    if (registry.get(home.page) !== page) return;
    navigate({
      kind: "profile",
      botId,
      tab: next,
      ...(decisionId ? { decisionId } : {}),
      ...(next === "edit" ? { editRevision: revision } : {}),
      ...(page.conversation?.scope === scope ? { conversation: page.conversation } : {}),
    });
  };
  const canChange = stateAllowed && allowedActions.includes("bots.setState");
  const eligible = state === "draft" || state === "paused";
  const preview =
    stage &&
    stage.revision === revision &&
    stage.audience === audienceId &&
    stage.generation === generation
      ? stage
      : null;
  const check = async () => {
    const result = await Effect.runPromise(
      Effect.match(
        home.atoms.mutate("bots.preview").run(registry, { botId, expectedRevision: revision }),
        {
          onSuccess: (value) =>
            "previewDigest" in value ? { value } : { error: "unavailable" as const },
          onFailure: (e) => ({ error: e.reason }),
        },
      ),
    ).catch(() => ({ error: "unavailable" as const }));
    setStage({ revision, audience: audienceId, generation, ...result });
  };
  const change = (next: "paused" | "archived") =>
    run("bots.setState", {
      commandId: commandId(),
      botId,
      expectedRevision: revision,
      state: next,
    });
  const labels = {
    overview: gt`Profile`,
    owners: gt`Owners`,
    chat: gt`Chat`,
    needs: gt`Needs You`,
    activity: gt`Activity`,
    memory: gt`Memory`,
    edit: gt`Edit`,
  };
  const visible = {
    overview: true,
    owners: home.capabilities?.ownerLinks && allowedActions.includes("bots.listOwners"),
    chat: allowedActions.includes("bots.listInvocations"),
    needs: home.capabilities?.nativeDecisions,
    activity:
      allowedActions.includes("bots.listInvocations") || allowedActions.includes("bots.audit"),
    memory: home.capabilities?.privateMemory && allowedActions.includes("bots.memory.list"),
    edit: canEdit && allowedActions.includes("bots.update") && state !== "archived",
  };
  const current = visible[tab] ? tab : "overview";
  const digest = preview?.value?.health === "ready" ? preview.value.previewDigest : null;
  return (
    <div className="space-y-4 wrap-anywhere">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="me-auto font-semibold">
          {profile.name} · {m(stateLabels[state])}
        </h2>
        {canChange && (state === "active" || state === "archived") && (
          <Button size="sm" disabled={busy("bots.setState")} onClick={() => void change("paused")}>
            {state === "archived" ? gt`Restore to paused` : gt`Pause`}
          </Button>
        )}
        {stateAllowed && state === "paused" && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy("bots.setState")}
            onClick={() => void change("archived")}
          >{gt`Archive`}</Button>
        )}
      </header>
      <nav aria-label={gt`Bot sections`} className="flex flex-wrap gap-1">
        {(Object.keys(labels) as Tab[])
          .filter((key) => visible[key])
          .map((key) => (
            <Button
              key={key}
              size="sm"
              variant={current === key ? "default" : "ghost"}
              aria-pressed={current === key}
              onClick={() => {
                setTab(key);
              }}
            >
              {labels[key]}
            </Button>
          ))}
      </nav>
      <div key={scope} className="space-y-3">
        {current === "overview" && (
          <>
            <Overview profile={profile} preview={preview} />
            {stage && !preview && eligible && <BotMessage reason="revision_conflict" />}
            {eligible && canPreview && allowedActions.includes("bots.preview") && (
              <Button variant="outline" onClick={() => void check()}>{gt`Preview access`}</Button>
            )}
            {eligible && digest && canChange && (
              <Button
                disabled={busy("bots.setState")}
                onClick={() => {
                  setStage(null);
                  void run("bots.setState", {
                    botId,
                    commandId: commandId(),
                    expectedRevision: revision,
                    state: "active",
                    previewDigest: digest,
                  });
                }}
              >
                {state === "draft" ? gt`Activate` : gt`Resume`}
              </Button>
            )}
          </>
        )}
        {current === "edit" &&
          (page.editRevision !== revision ? (
            <>
              <BotMessage reason="revision_conflict" />
              <Button onClick={() => setTab("edit")}>{gt`Edit latest revision`}</Button>
            </>
          ) : (
            <BotEditor home={home} profile={profile} close={() => setTab("overview")} />
          ))}
        {current === "owners" && (
          <BotOwners
            {...props}
            review={(id) => {
              setTab("needs", id);
            }}
          />
        )}
        {current === "needs" &&
          (reviewId ? (
            <BotReview key={reviewId} {...props} decisionId={reviewId} />
          ) : (
            <BotInbox home={home} botId={botId} />
          ))}
        {current === "activity" && !visible.chat && <Audit {...props} />}
        {visible.chat && (current === "activity" || current === "chat") && (
          <BotActivity
            {...props}
            chat={current === "chat"}
            selected={page.conversation?.scope === scope ? page.conversation.selected : "new"}
            select={(selected) => {
              if (registry.get(home.page) === page)
                navigate({ ...page, conversation: { scope, selected } });
            }}
          />
        )}
        {current === "memory" && (
          <section>
            <h3>{gt`Private memory`}</h3>
            <p>{gt`Generation ${{ number: String(generation) }}`}</p>
          </section>
        )}
      </div>
    </div>
  );
}
export default function BotWorkspace({ home }: { home: Home }) {
  const gt = useGT();
  const { navigate, run, busy } = useBotCommands(home);
  const canCreate = useAtomValue(home.permission("bots.create"));
  const canPause = useAtomValue(home.permission("bots.pauseAll"));
  const page = useAtomValue(home.page);
  if (!page) return null;
  const back = () => navigate({ kind: "directory" });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) navigate(null);
      }}
    >
      <DialogPopup
        onKeyDownCapture={(event) => {
          if (event.ctrlKey && event.shiftKey && event.code === "Period" && !event.repeat) {
            const stop = event.currentTarget.querySelector<HTMLButtonElement>(
              "[data-bot-stop]:not(:disabled)",
            );
            if (stop) {
              event.preventDefault();
              event.stopPropagation();
              stop.click();
            }
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{gt`Bots`}</DialogTitle>
          <div className="flex flex-wrap gap-2">
            {page.kind !== "directory" && (
              <Button size="sm" variant="outline" onClick={back}>{gt`Directory`}</Button>
            )}
            {page.kind === "directory" && canCreate && (
              <Button
                size="sm"
                onClick={() => navigate({ kind: "create" })}
              >{gt`Create Bot`}</Button>
            )}
            {page.kind === "directory" && home.capabilities?.nativeDecisions && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => navigate({ kind: "inbox" })}
              >{gt`Needs You`}</Button>
            )}
            {canPause && page.kind !== "emergency" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => navigate({ kind: "emergency" })}
              >{gt`Pause all`}</Button>
            )}
          </div>
        </DialogHeader>
        <DialogPanel>
          <Notices home={home} />
          {page.kind === "directory" && <Directory home={home} />}
          {page.kind === "create" && canCreate && <BotEditor home={home} close={back} />}
          {page.kind === "inbox" && home.capabilities?.nativeDecisions && (
            <BotInbox home={home} decisionId={page.decisionId} />
          )}
          {page.kind === "profile" && (
            <Profile key={JSON.stringify([page.botId, page.decisionId])} home={home} page={page} />
          )}
          {page.kind === "emergency" && canPause && (
            <>
              <p>{gt`Stop intake for all active Bots on this home. Resume each Bot separately after an access preview.`}</p>
              <Button
                variant="destructive"
                disabled={busy("bots.pauseAll")}
                onClick={async () => {
                  if (await run("bots.pauseAll", { commandId: commandId() })) back();
                }}
              >{gt`Pause all Bots`}</Button>
            </>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
