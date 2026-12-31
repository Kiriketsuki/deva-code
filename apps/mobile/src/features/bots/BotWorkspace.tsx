import { Modal, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  type BotDecisionId,
  type BotPreview,
  type BotProfile,
  type BotReason,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { useGT, useMessages } from "gt-react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { useState } from "react";
import { Audit, BotActivity } from "./BotActivity";
import {
  Choice,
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
    <View className="gap-3">
      {result.value.items.length === 0 && <Text>{gt`No Bots yet. Create a draft to start.`}</Text>}
      {result.value.items.map((bot) => (
        <View key={bot.ref.botId} className="gap-3 rounded-xl border border-border bg-card p-3">
          <View className="flex-row flex-wrap items-center gap-2">
            <View className="gap-3">
              <Text accessibilityRole="header" className="font-t3-medium text-lg">
                {bot.name}
              </Text>
              <Text className="text-foreground-muted">
                {m(stateLabels[bot.state])} · {m(healthLabels[bot.health])} ·{" "}
                {gt`Queued: ${{ count: String(bot.queued) }}`} ·{" "}
                {gt`Pending: ${{ count: String(bot.pendingDecisions) }}`}
              </Text>
            </View>
            <Button
              onPress={() => navigate({ kind: "profile", botId: bot.ref.botId })}
              label={gt`Open profile`}
            />
          </View>
          {bot.reason && <BotMessage reason={bot.reason} />}
        </View>
      ))}
      <More page={page} cursor={result.value.nextCursor} />
    </View>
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
    <View className="gap-3">
      <Text>{profile.purpose}</Text>
      {profile.state === "active" && (
        <Text className="text-foreground-muted">{gt`Pause and preview the saved settings before you resume with expanded access.`}</Text>
      )}
      <Text>{profile.instructions}</Text>
      <Text accessibilityRole="header" className="font-t3-medium text-lg">{gt`Staged access`}</Text>
      <Text>
        {computer.kind === "host"
          ? gt`Trusted host. Administrators can read transcripts. This host provides no guest isolation.`
          : computer.kind === "personal"
            ? gt`Personal computer`
            : gt`No computer assigned`}
      </Text>
      <Text>
        {computer.kind === "host"
          ? computer.environmentId
          : computer.kind === "personal"
            ? computer.computerId
            : null}
      </Text>
      <Text>
        {profile.route.primary.instanceId} / {profile.route.primary.model}
      </Text>
      <View className="gap-3">
        <Text className="text-foreground-muted">{gt`Default project`}</Text>
        <Text>{profile.defaultProjectId}</Text>
        <Text className="text-foreground-muted">{gt`Allowed projects`}</Text>
        <Text>{profile.allowedProjects.join(", ")}</Text>
        <Text className="text-foreground-muted">{gt`Owner rights`}</Text>
        <Text>{profile.role.rights.map((right) => m(rights[right])).join(", ") || gt`None`}</Text>
        <Text className="text-foreground-muted">{gt`Daily starts`}</Text>
        <Text>{profile.limits.startsPerDay}</Text>
        <Text className="text-foreground-muted">{gt`Active minutes`}</Text>
        <Text>{profile.limits.activeMinutes}</Text>
      </View>
      <Text className="text-foreground-muted">{gt`Each Owner link can grant fewer rights. The home checks access again for each request.`}</Text>
      {preview?.error && <BotMessage reason={preview.error} />}
      {preview?.value && (
        <View role="status" className="gap-3 rounded-xl border border-border bg-card p-3">
          <Text accessibilityRole="header" className="font-t3-medium text-lg">
            {preview.value.health === "ready" ? gt`Access preview ready` : gt`Activation blocked`}
          </Text>
          <Text>{gt`Available actions`}</Text>
          <Text>
            {profile.allowedActions
              .map((action) =>
                operationLabels[action] ? m(operationLabels[action]) : gt`Bot action`,
              )
              .join(", ")}
          </Text>
          {preview.value.reasons.map((reason) => (
            <BotMessage key={reason} reason={reason} />
          ))}
        </View>
      )}
    </View>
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
    <View className="gap-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text accessibilityRole="header" className="font-t3-medium text-lg">
          {profile.name} · {m(stateLabels[state])}
        </Text>
        {canChange && (state === "active" || state === "archived") && (
          <Button
            disabled={busy("bots.setState")}
            onPress={() => void change("paused")}
            label={state === "archived" ? gt`Restore to paused` : gt`Pause`}
          />
        )}
        {stateAllowed && state === "paused" && (
          <Button
            disabled={busy("bots.setState")}
            onPress={() => void change("archived")}
            label={gt`Archive`}
          />
        )}
      </View>
      <View className="flex-row flex-wrap items-center gap-2">
        {(Object.keys(labels) as Tab[])
          .filter((key) => visible[key])
          .map((key) => (
            <Choice
              role="tab"
              key={key}
              selected={current === key}
              onPress={() => {
                setTab(key);
              }}
              label={labels[key]}
            />
          ))}
      </View>
      <View key={scope} className="gap-3">
        {current === "overview" && (
          <>
            <Overview profile={profile} preview={preview} />
            {stage && !preview && eligible && <BotMessage reason="revision_conflict" />}
            {eligible && canPreview && allowedActions.includes("bots.preview") && (
              <Button onPress={() => void check()} label={gt`Preview access`} />
            )}
            {eligible && digest && canChange && (
              <Button
                disabled={busy("bots.setState")}
                onPress={() => {
                  setStage(null);
                  void run("bots.setState", {
                    botId,
                    commandId: commandId(),
                    expectedRevision: revision,
                    state: "active",
                    previewDigest: digest,
                  });
                }}
                label={state === "draft" ? gt`Activate` : gt`Resume`}
              />
            )}
          </>
        )}
        {current === "edit" &&
          (page.editRevision !== revision ? (
            <>
              <BotMessage reason="revision_conflict" />
              <Button onPress={() => setTab("edit")} label={gt`Edit latest revision`} />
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
          <View className="gap-3">
            <Text
              accessibilityRole="header"
              className="font-t3-medium text-lg"
            >{gt`Private memory`}</Text>
            <Text>{gt`Generation ${{ number: String(generation) }}`}</Text>
          </View>
        )}
      </View>
    </View>
  );
}
export default function BotWorkspace({ home }: { home: Home }) {
  const gt = useGT();
  const { navigate, run, busy } = useBotCommands(home);
  const canCreate = useAtomValue(home.permission("bots.create"));
  const canPause = useAtomValue(home.permission("bots.pauseAll"));
  const page = useAtomValue(home.page);
  const [confirming, setConfirming] = useState(false);
  const emergency = canPause && confirming;
  if (!page) return null;
  const directory = () => navigate({ kind: "directory" });
  const back = () => {
    if (emergency) setConfirming(false);
    else if (page.kind === "directory") navigate(null);
    else if (page.kind === "profile" && page.decisionId)
      navigate({ kind: "profile", botId: page.botId, tab: "needs" });
    else if (page.kind === "profile" && page.tab && page.tab !== "overview")
      navigate({ kind: "profile", botId: page.botId });
    else directory();
  };
  return (
    <Modal visible onRequestClose={back} presentationStyle="fullScreen">
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-screen">
          <SafeAreaView style={{ flex: 1 }}>
            <View className="flex-row flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
              <Button
                label={!emergency && page.kind === "directory" ? gt`Close` : gt`Back`}
                tone="text"
                onPress={back}
              />
              <Text accessibilityRole="header" className="font-t3-medium text-lg">{gt`Bots`}</Text>
              {canPause && !emergency && (
                <Button label={gt`Pause all`} onPress={() => setConfirming(true)} />
              )}
            </View>
            {emergency && (
              <ScrollView>
                <View className="gap-3 p-4">
                  <Notices home={home} />
                  <Text>{gt`Stop intake for all active Bots on this home. Resume each Bot separately after an access preview.`}</Text>
                  <Button
                    tone="danger"
                    label={gt`Pause all Bots`}
                    disabled={busy("bots.pauseAll")}
                    onPress={async () => {
                      if (await run("bots.pauseAll", { commandId: commandId() })) {
                        setConfirming(false);
                        directory();
                      }
                    }}
                  />
                  <Button label={gt`Cancel`} onPress={back} />
                </View>
              </ScrollView>
            )}
            <ScrollView
              style={{ display: emergency ? "none" : "flex" }}
              key={
                page.kind === "profile"
                  ? JSON.stringify([page.botId, page.tab, page.decisionId])
                  : page.kind
              }
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets
            >
              <View className="gap-4 p-4">
                {!emergency && <Notices home={home} />}
                {page.kind === "directory" && (
                  <>
                    <View className="flex-row flex-wrap gap-2">
                      {canCreate && (
                        <Button
                          tone="primary"
                          label={gt`Create Bot`}
                          onPress={() => navigate({ kind: "create" })}
                        />
                      )}
                      {home.capabilities?.nativeDecisions && (
                        <Button label={gt`Needs You`} onPress={() => navigate({ kind: "inbox" })} />
                      )}
                    </View>
                    <Directory home={home} />
                  </>
                )}
                {page.kind === "create" && canCreate && <BotEditor home={home} close={directory} />}
                {page.kind === "inbox" && home.capabilities?.nativeDecisions && (
                  <BotInbox home={home} decisionId={page.decisionId} />
                )}
                {page.kind === "profile" && <Profile home={home} page={page} />}
              </View>
            </ScrollView>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
