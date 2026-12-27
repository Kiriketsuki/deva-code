import { randomUUID } from "../../lib/utils";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { msg, useGT, useMessages } from "gt-react";
import { AuthSettingsWriteScope, type EnvironmentId } from "@deva/contracts";
import { useEnvironmentScope } from "../../state/session";
import {
  quotaDraft,
  quotaPatch,
  quotaSections,
  type QuotaDraft,
} from "@deva/client-runtime/state/quota-editor";
import { priorityQuota } from "../../state/priorityQuota";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ProviderQuota } from "../PriorityQuota";

export function QuotaSettingsPanel({
  environmentId,
  readOnly,
}: {
  environmentId: EnvironmentId;
  readOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const snapshot = useAtomValue(priorityQuota.snapshotAtom(environmentId));
  const granted = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const canWrite =
    useEnvironmentScope(environmentId, AuthSettingsWriteScope) && granted && !readOnly;
  const save = useAtomCommand(serverEnvironment.updateSettings);
  const [draft, setDraft] = useState<QuotaDraft | null>(null);
  const [pending, setPending] = useState(false);
  if (!config) return null;
  const providers = config.providers.map((provider) => provider.instanceId);
  const sections = quotaSections(
    draft ?? quotaDraft(config.settings),
    setDraft,
    config.settings,
    providers,
    randomUUID,
    msg("Template"),
  );
  const patch = draft && quotaPatch(draft);
  return (
    <div className="grid gap-4 p-4 text-sm">
      <div className="grid gap-1 text-xs text-muted-foreground">
        {snapshot?.providers.length
          ? snapshot.providers.map((provider) => (
              <ProviderQuota key={provider.providerInstanceId} provider={provider} />
            ))
          : gt`No quota data available`}
      </div>
      <fieldset disabled={!canWrite || pending} className="grid min-w-0 gap-4">
        {sections.map((section) => (
          <div key={section.key} className="flex flex-wrap items-end gap-3">
            {section.title ? <h4 className="w-full font-medium">{m(section.title)}</h4> : null}
            {section.controls.map((control) => {
              const label = m(control.label);
              switch (control.kind) {
                case "text":
                  return (
                    <label key={control.label} className="grid min-w-36 flex-1 gap-1 text-xs">
                      {label}
                      <Input
                        value={control.value}
                        type={control.numeric ? "number" : "text"}
                        onChange={(event) => control.change(event.target.value)}
                      />
                    </label>
                  );
                case "toggle":
                  return (
                    <label
                      key={control.label}
                      className="flex w-full items-center justify-between gap-2"
                    >
                      {label}
                      <Switch checked={control.selected} onCheckedChange={control.run} />
                    </label>
                  );
                case "action":
                  return (
                    <Button
                      key={control.label}
                      variant="outline"
                      size="xs"
                      disabled={control.disabled}
                      onClick={control.run}
                    >
                      {label}
                    </Button>
                  );
                case "choices":
                  return (
                    <div
                      role="group"
                      aria-label={label}
                      key={control.label}
                      className="grid w-full gap-1 text-xs"
                    >
                      {label}
                      <div className="flex flex-wrap gap-1">
                        {control.choices.map((option) => (
                          <Button
                            key={option.value}
                            variant={option.selected ? "default" : "outline"}
                            size="xs"
                            aria-pressed={option.selected}
                            onClick={option.run}
                          >
                            {m(option.label)}
                          </Button>
                        ))}
                      </div>
                    </div>
                  );
              }
            })}
          </div>
        ))}
        {draft && !patch ? (
          <p
            role="alert"
            className="text-xs text-destructive"
          >{gt`Use a threshold from 0 to 100, positive whole numbers for limits and waits, and a label for each chain.`}</p>
        ) : null}
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={!patch || !canWrite || pending}
            onClick={async () => {
              if (!patch || !canWrite || pending) return;
              setPending(true);
              const response = await save({ environmentId, input: { patch } });
              setPending(false);
              if (response._tag === "Success") setDraft(null);
              else toastManager.add({ type: "error", title: gt`Could not save quota settings` });
            }}
          >{gt`Save`}</Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!draft}
            onClick={() => setDraft(null)}
          >{gt`Cancel`}</Button>
        </div>
      </fieldset>
    </div>
  );
}
