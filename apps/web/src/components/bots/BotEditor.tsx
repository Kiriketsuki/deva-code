import {
  BotId,
  type BotOwnerRight,
  type BotProfile,
  type ProjectId,
  type ModelSelection,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { useState } from "react";
import { useProjects } from "~/state/entities";
import { primaryServerProvidersAtom } from "~/state/server";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectTrigger, SelectValue, SelectPopup } from "../ui/select";
import { commandId, type Home, useBotCommands } from "./botState";
import { Rights } from "./BotControls";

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
  const providers = useAtomValue(primaryServerProvidersAtom);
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
  const options = models.map((m) => ({
    label: m.instanceId + " / " + m.model,
    value: JSON.stringify([m.instanceId, m.model]),
  }));
  return (
    <section className="space-y-4 text-sm">
      <h2 className="font-semibold">{profile ? gt`Edit Bot` : gt`Create a draft`}</h2>

      <label className="grid gap-1">
        {gt`Bot name`}
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={128} />
      </label>
      <label className="grid gap-1">
        {gt`Purpose`}
        <Input value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={1024} />
      </label>
      <label className="grid gap-1">
        {gt`Instructions`}
        <Textarea
          rows={4}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          maxLength={16384}
        />
      </label>
      <Select
        items={options}
        value={primary ? JSON.stringify([primary.instanceId, primary.model]) : null}
        onValueChange={(value) => setPrimary(models[options.findIndex((o) => o.value === value)])}
      >
        <SelectTrigger aria-label={gt`Provider and model`}>
          <SelectValue placeholder={gt`Choose a provider and model`} />
        </SelectTrigger>
        <SelectPopup>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {!profile && (
        <p className="text-muted-foreground">{gt`This Bot uses the trusted home host. Administrators can read transcripts. No guest isolation or provider fallback.`}</p>
      )}
      <fieldset className="grid gap-2">
        <legend className="mb-2 font-medium">{gt`Allowed projects`}</legend>
        {projects.map((p) => (
          <label key={p.id} className="flex items-center gap-2">
            <Checkbox
              checked={allowedProjects.includes(p.id)}
              onCheckedChange={(checked) =>
                setProjects(
                  checked
                    ? [...allowedProjects, p.id]
                    : allowedProjects.filter((id) => id !== p.id),
                )
              }
            />
            {p.title}
          </label>
        ))}
      </fieldset>
      <Rights
        choices={["status", "direct", "readResult", "cancelOwn"]}
        selected={selected}
        change={setSelected}
      />
      <div className="flex gap-2">
        <Button
          disabled={!valid || busy(profile ? "bots.update" : "bots.create")}
          onClick={() => void save()}
        >
          {profile ? gt`Save changes` : gt`Save draft`}
        </Button>
        <Button variant="outline" onClick={close}>{gt`Cancel`}</Button>
      </div>
    </section>
  );
}
