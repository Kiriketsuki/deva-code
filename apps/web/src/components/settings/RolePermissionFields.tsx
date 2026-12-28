import type {
  BuiltInRole,
  RolePermissions,
} from "@deva/client-runtime/state/constitution-settings";
import {
  GOVERNANCE_ROLE_IDS,
  resolveEffectiveAuthority,
  type RoleDenyCapability,
} from "@deva/contracts";
import { T, useGT, useMessages } from "gt-react";
import { RotateCcwIcon } from "lucide-react";
import { useId, useState } from "react";

import { PromptLineDiff } from "../chat/PromptLineDiff";
import { resolveThreadRoleDescription, resolveThreadRoleLabel } from "../chat/threadRoleCopy";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

interface RolePermissionFieldsProps {
  readonly value: RolePermissions;
  readonly disabled: boolean;
  readonly onChange: (change: Partial<RolePermissions>) => void;
}

/** The base role of an own role, and the rights that it keeps. A switch never adds a right. */
export function RolePermissionFields({ value, disabled, onChange }: RolePermissionFieldsProps) {
  const gt = useGT();
  const m = useMessages();
  const { baseRole, deny } = value;
  const base = resolveEffectiveAuthority(baseRole);
  const baseLabel = resolveThreadRoleLabel(baseRole, m);
  const rights: ReadonlyArray<readonly [RoleDenyCapability, string, boolean]> = [
    ["write", gt`Write`, base.canWrite],
    ["merge", gt`Merge`, base.canMerge],
    ["spawn", gt`Start threads`, base.canSpawn],
  ];

  return (
    <section className="grid gap-3">
      <h3 className="text-sm font-semibold">
        <T>What it may do</T>
      </h3>
      <div className="grid gap-1.5">
        <Label render={<span />}>
          <T>Based on</T>
        </Label>
        <Select
          disabled={disabled}
          value={baseRole}
          onValueChange={(next) => {
            if (next !== null) onChange({ baseRole: next });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Based on`}>
            <SelectValue>{baseLabel}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {GOVERNANCE_ROLE_IDS.map((roleId) => (
              <SelectItem key={roleId} value={roleId}>
                {resolveThreadRoleLabel(roleId, m)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <p className="text-xs text-muted-foreground">{resolveThreadRoleDescription(baseRole, m)}</p>
      </div>
      <div className="divide-y divide-border/50 rounded-lg border border-border/60">
        {rights.map(([capability, label, inBase]) => (
          <div key={capability} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="min-w-0">
              <p className="text-sm">{label}</p>
              {inBase ? null : (
                <p className="text-xs text-muted-foreground">{gt`${{ role: baseLabel }} does not have this right.`}</p>
              )}
            </div>
            <Switch
              aria-label={label}
              disabled={disabled || !inBase}
              checked={inBase && !deny.includes(capability)}
              onCheckedChange={(checked) =>
                onChange({
                  deny: checked
                    ? deny.filter((entry) => entry !== capability)
                    : [...deny, capability],
                })
              }
            />
          </div>
        ))}
      </div>
    </section>
  );
}

/** The role prompt. A built-in role compares its text with the shipped one and can take it back. */
export function RolePromptField({
  value,
  disabled,
  builtIn,
  sharedWith,
  onChange,
}: RolePermissionFieldsProps & {
  readonly builtIn: BuiltInRole | null;
  /** The other built-in roles that use the same prompt. */
  readonly sharedWith: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const m = useMessages();
  const labelId = useId();
  const [comparing, setComparing] = useState(false);
  const { prompt } = value;
  const changed = builtIn !== null && prompt !== builtIn.shippedPrompt;

  return (
    <section className="grid gap-1.5">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
        <h3 id={labelId} className="text-sm font-semibold">
          <T>Role prompt</T>
        </h3>
        {builtIn?.hasPrompt ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              aria-pressed={comparing}
              disabled={!changed}
              onClick={() => setComparing(!comparing)}
            >
              <T>Compare</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled || !changed}
              // A settings patch cannot delete one prompt, so the save writes the shipped text.
              onClick={() => onChange({ prompt: builtIn.shippedPrompt })}
            >
              <RotateCcwIcon aria-hidden />
              <T>Set back</T>
            </Button>
          </div>
        ) : null}
      </div>
      {builtIn?.hasPrompt === false ? (
        <p className="text-xs text-muted-foreground">
          <T>Threads with this role get no role prompt.</T>
        </p>
      ) : (
        <>
          <Textarea
            aria-labelledby={labelId}
            rows={5}
            value={prompt}
            disabled={disabled}
            placeholder={
              builtIn
                ? gt`No prompt.`
                : gt`Empty uses the prompt of ${{ role: resolveThreadRoleLabel(value.baseRole, m) }}.`
            }
            onChange={(event) => onChange({ prompt: event.target.value })}
          />
          {comparing && changed ? (
            <PromptLineDiff before={builtIn.shippedPrompt} after={prompt} />
          ) : null}
          <p className="text-xs text-muted-foreground">
            <T>New threads start with this text. A thread that has the role keeps its own copy.</T>{" "}
            {sharedWith.length > 0
              ? gt`This text is also the prompt of ${{ names: sharedWith.join(", ") }}.`
              : null}
          </p>
        </>
      )}
    </section>
  );
}
