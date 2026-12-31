import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  BotId,
  type BotOwnerRight,
  type BotProfile,
  type ProjectId,
  type ModelSelection,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { commandId, type Home, useBotCommands } from "./botState";
import { Rights, Choice, Field } from "./BotControls";

export function validText(text: string, limit: number) {
  return text.trim().length > 0 && new TextEncoder().encode(text).byteLength <= limit;
}
export function BotEditor({
  home,
  profile,
  close,
}: {
  home: Home;
  profile?: BotProfile;
  close: () => void;
}) {
  const gt = useGT();
  const { run, navigate, busy } = useBotCommands(home);
  const canWrite = useAtomValue(home.permission(profile ? "bots.update" : "bots.create"));
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(home.homeEnvironmentId)) ?? [];
  const projects = useProjects().filter((p) => p.environmentId === home.homeEnvironmentId);
  const models = providers
    .filter((p) => p.enabled)
    .flatMap((p) => p.models.map((model) => ({ instanceId: p.instanceId, model: model.slug })))
    .filter(({ instanceId, model }) =>
      home.capabilities?.providers?.some(
        (pin) => pin.instanceId === instanceId && pin.model === model,
      ),
    );

  const [name, setName] = useState(profile?.name ?? "");
  const [purpose, setPurpose] = useState(profile?.purpose ?? "");
  const [instructions, setInstructions] = useState(profile?.instructions ?? "");
  const [allowedProjects, setProjects] = useState<readonly ProjectId[]>(
    profile?.allowedProjects ?? [],
  );
  const [selected, setSelected] = useState<readonly BotOwnerRight[]>(
    profile?.role.rights ?? ["status"],
  );
  const [primary, setPrimary] = useState<ModelSelection | undefined>(
    profile?.route.primary ?? models.find((m) => m.instanceId === "devReplay"),
  );

  const valid =
    canWrite &&
    validText(name, 128) &&
    validText(purpose, 1024) &&
    validText(instructions, 16384) &&
    primary &&
    allowedProjects.length > 0 &&
    allowedProjects.length <= 64;
  const save = async () => {
    if (!primary || !valid) return;
    const defaults = profile?.defaultProjectId;
    const common = {
      name,
      purpose,
      instructions,
      allowedProjects,
      defaultProjectId:
        defaults && allowedProjects.includes(defaults) ? defaults : allowedProjects[0]!,
      role: { kind: "bot" as const, rights: selected },
      route: { primary, mode: "off" as const, candidates: [] },
    };
    if (profile) {
      const receipt = await run("bots.update", {
        botId: profile.ref.botId,
        commandId: commandId(),
        expectedRevision: profile.revision,
        patch: common,
      });
      if (receipt) close();
    } else {
      const receipt = await run("bots.create", {
        commandId: commandId(),
        settings: {
          ...common,
          delivery: "deva_only",
          triggers: [],
          computer: { kind: "host", environmentId: home.homeEnvironmentId },
          limits: {
            activePerBot: 1,
            queuedPerBot: 8,
            queuedPerConversation: 2,
            startsPerDay: 20,
            activeMinutes: 60,
          },
        },
      });
      if (receipt?.operationId)
        navigate({ kind: "profile", botId: BotId.make(receipt.operationId) });
    }
  };
  return (
    <View className="gap-3">
      <Text accessibilityRole="header" className="font-t3-medium text-lg">
        {profile ? gt`Edit Bot` : gt`Create a draft`}
      </Text>
      <Field label={gt`Bot name`} value={name} change={setName} limit={128} multiline={false} />
      <Field label={gt`Purpose`} value={purpose} change={setPurpose} limit={1024} />
      <Field label={gt`Instructions`} value={instructions} change={setInstructions} limit={16384} />
      <Text
        accessibilityRole="header"
        className="font-t3-medium text-lg"
      >{gt`Provider and model`}</Text>
      {!models.length && <Text>{gt`No compatible models available.`}</Text>}
      {models.map((model) => (
        <Choice
          role="radio"
          key={JSON.stringify(model)}
          label={model.instanceId + " / " + model.model}
          selected={model.instanceId === primary?.instanceId && model.model === primary.model}
          onPress={() => setPrimary(model)}
        />
      ))}
      {!profile && (
        <Text className="text-foreground-muted">{gt`This Bot uses the trusted home host. Administrators can read transcripts. No guest isolation or provider fallback.`}</Text>
      )}
      <View className="gap-3">
        <Text
          accessibilityRole="header"
          className="font-t3-medium text-lg"
        >{gt`Allowed projects`}</Text>
        {projects.map((p) => (
          <Choice
            key={p.id}
            label={p.title}
            selected={allowedProjects.includes(p.id)}
            onPress={() =>
              setProjects(
                allowedProjects.includes(p.id)
                  ? allowedProjects.filter((id) => id !== p.id)
                  : [...allowedProjects, p.id],
              )
            }
          />
        ))}
      </View>
      <Rights
        choices={["status", "direct", "readResult", "cancelOwn"]}
        selected={selected}
        change={setSelected}
      />
      <View className="flex-row flex-wrap items-center gap-2">
        <Button
          disabled={!valid || busy(profile ? "bots.update" : "bots.create")}
          onPress={() => void save()}
          label={profile ? gt`Save changes` : gt`Save draft`}
        />
        <Button onPress={close} label={gt`Cancel`} />
      </View>
    </View>
  );
}
