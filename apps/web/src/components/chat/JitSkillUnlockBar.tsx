import type { EnvironmentTemplate, ThreadToolOverrides } from "@deva/contracts";
import { findJitUnlockableComposerSkills } from "@deva/shared/environmentTemplates";
import { T, useGT } from "gt-react";
import { LockOpenIcon, PinIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface ComposerJitSkillUnlockConfig {
  readonly template: EnvironmentTemplate;
  readonly baselineDisabledSkills?: ReadonlyArray<string> | undefined;
  readonly projectDisabledSkills?: Readonly<Record<string, boolean>> | undefined;
  readonly threadOverrides?: ThreadToolOverrides | undefined;
  readonly disabled?: boolean;
  readonly disabledReason?: string | undefined;
  readonly onKeepForThread: (skillName: string) => void;
}

/**
 * Compact composer strip displayed when the current prompt explicitly mentions `$skill`
 * names blocked by an allowlist environment template. Skills are unlocked for one turn by
 * default, with an inline action to pin them onto the thread without mutating the template.
 */
export function JitSkillUnlockBar({
  prompt,
  config,
}: {
  readonly prompt: string;
  readonly config: ComposerJitSkillUnlockConfig | undefined;
}) {
  const gt = useGT();
  if (!config) return null;

  const unlockableSkills = findJitUnlockableComposerSkills({
    text: prompt,
    template: config.template,
    baselineDisabledSkills: config.baselineDisabledSkills,
    projectDisabledSkills: config.projectDisabledSkills,
    threadOverrides: config.threadOverrides,
  });
  if (unlockableSkills.length === 0) return null;

  const disabled = config.disabled === true;
  const keepTooltip =
    disabled && config.disabledReason
      ? config.disabledReason
      : gt`Enable this skill for the rest of this thread without modifying the template.`;

  return (
    <div
      data-chat-composer-jit-skills="true"
      className="flex flex-wrap items-center gap-1.5 px-3 pb-2 sm:px-4"
    >
      {unlockableSkills.map((skillName) => (
        <div
          key={skillName}
          data-jit-skill-chip={skillName}
          className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-border/60 bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
        >
          <LockOpenIcon className="size-3 shrink-0 text-info-foreground" aria-hidden="true" />
          <Badge variant="info" size="sm">
            <span className="font-mono">{`$${skillName}`}</span>
          </Badge>
          <span>
            <T>Unlocked for this turn</T>
          </span>
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" />}>
              <Button
                size="micro"
                variant="outline"
                disabled={disabled}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!disabled) {
                    config.onKeepForThread(skillName);
                  }
                }}
              >
                <PinIcon aria-hidden="true" />
                <T>Keep for this thread</T>
              </Button>
            </TooltipTrigger>
            <TooltipPopup side="top">{keepTooltip}</TooltipPopup>
          </Tooltip>
        </div>
      ))}
    </div>
  );
}
