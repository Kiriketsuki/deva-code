import {
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  type EnvironmentTemplate,
  type EnvironmentTemplateId,
} from "@deva/contracts";
import {
  resolveTemplateTitlePreview,
  estimateTemplateStartupBudget,
} from "@deva/shared/environmentTemplates";
import { T, useGT, useMessages, Var } from "gt-react";
import { LayersIcon, RotateCcwIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";
import {
  formatCompactTemplateBudget,
  isNonDefaultTemplate,
} from "../settings/templatesSettings.logic";

interface TemplatePickerOption {
  readonly template: EnvironmentTemplate;
  readonly titlePreview: string | undefined;
  readonly compactBudget: string;
}

function buildTemplatePickerOptions(input: {
  readonly templates: ReadonlyArray<EnvironmentTemplate>;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  readonly resolve: ReturnType<typeof useMessages>;
}): ReadonlyArray<TemplatePickerOption> {
  return input.templates.map((template) => {
    const estimate = estimateTemplateStartupBudget({
      template,
      configuredMcpServerNames: input.configuredMcpServerNames,
      knownSkillCount: input.knownSkillCount,
    });
    return {
      template,
      titlePreview: resolveTemplateTitlePreview({ template }).preview,
      compactBudget: formatCompactTemplateBudget(estimate, input.resolve),
    };
  });
}

export function TemplatePickerMenuItems({
  templates,
  configuredMcpServerNames,
  knownSkillCount,
  effectiveTemplateId,
  disabled = false,
  disabledReason,
  onSelectTemplate,
}: {
  readonly templates: ReadonlyArray<EnvironmentTemplate>;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  readonly effectiveTemplateId: EnvironmentTemplateId;
  readonly disabled?: boolean;
  readonly disabledReason?: string | undefined;
  readonly onSelectTemplate: (templateId: EnvironmentTemplateId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const options = buildTemplatePickerOptions({
    templates,
    configuredMcpServerNames,
    knownSkillCount,
    resolve: m,
  });
  const showResetToDefault = isNonDefaultTemplate(effectiveTemplateId);

  return (
    <div className="w-72 max-w-full">
      <MenuGroup>
        <MenuGroupLabel>
          <T>Environment template</T>
        </MenuGroupLabel>
        {disabled && disabledReason ? (
          <p className="px-2 pb-1.5 text-xs text-muted-foreground">{disabledReason}</p>
        ) : null}
        <MenuRadioGroup
          value={effectiveTemplateId}
          onValueChange={(next) => {
            if (typeof next === "string" && next !== effectiveTemplateId && !disabled) {
              onSelectTemplate(next);
            }
          }}
        >
          {options.map(({ template, compactBudget, titlePreview }) => (
            <MenuRadioItem key={template.id} value={template.id} disabled={disabled} closeOnClick>
              <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-foreground">{template.name}</span>
                  {template.description ? (
                    <span className="block truncate text-2xs text-muted-foreground">
                      {template.description}
                    </span>
                  ) : null}
                  {titlePreview ? (
                    <span className="block truncate font-mono text-2xs text-muted-foreground">
                      {titlePreview}
                    </span>
                  ) : null}
                  {template.starterPrompt?.trim() ? (
                    <span className="block truncate text-2xs text-muted-foreground/80 italic">
                      {gt`Starter: ${{ prompt: template.starterPrompt.trim() }}`}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                  {compactBudget}
                </span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuGroup>
      {showResetToDefault ? (
        <>
          <MenuSeparator />
          <MenuItem
            disabled={disabled}
            onClick={() => {
              if (!disabled) {
                onSelectTemplate(DEFAULT_ENVIRONMENT_TEMPLATE_ID);
              }
            }}
          >
            <RotateCcwIcon aria-hidden />
            <T>
              Reset to Default (<Var>{DEFAULT_ENVIRONMENT_TEMPLATE_ID}</Var>)
            </T>
          </MenuItem>
        </>
      ) : null}
    </div>
  );
}

/**
 * Composer toolbar control for choosing a draft or active thread's environment template.
 * Always available in the draft composer and in active threads; disables mid-turn with a tooltip.
 */
export function TemplatePickerControl({
  templates,
  configuredMcpServerNames,
  knownSkillCount,
  effectiveTemplateId,
  size = "sm",
  hidden = false,
  disabled = false,
  disabledReason,
  onSelectTemplate,
}: {
  readonly templates: ReadonlyArray<EnvironmentTemplate>;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  readonly effectiveTemplateId: EnvironmentTemplateId;
  readonly size?: "sm" | "xs";
  readonly hidden?: boolean;
  readonly disabled?: boolean;
  readonly disabledReason?: string | undefined;
  readonly onSelectTemplate: (templateId: EnvironmentTemplateId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(hidden);
  const activeTemplate =
    templates.find((candidate) => candidate.id === effectiveTemplateId) ?? templates[0];
  const activeName = activeTemplate?.name ?? effectiveTemplateId;
  const budget = activeTemplate
    ? formatCompactTemplateBudget(
        estimateTemplateStartupBudget({
          template: activeTemplate,
          configuredMcpServerNames,
          knownSkillCount,
        }),
        m,
      )
    : undefined;
  const nonDefault = isNonDefaultTemplate(effectiveTemplateId);
  const tooltipText =
    disabled && disabledReason
      ? disabledReason
      : budget
        ? gt`Template: ${{ name: activeName }} (${{ budget }})`
        : gt`Template: ${{ name: activeName }}`;

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <ComposerControl
                  size={size}
                  aria-label={gt`Environment template: ${{ name: activeName }}`}
                  data-composer-template-picker="true"
                />
              }
            />
          }
        >
          <ComposerControlIcon
            icon={LayersIcon}
            size={size}
            {...(nonDefault ? { className: "text-current" } : {})}
          />
          <span data-composer-control-label className="max-w-28 truncate">
            {activeName}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top">{tooltipText}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        <TemplatePickerMenuItems
          templates={templates}
          configuredMcpServerNames={configuredMcpServerNames}
          knownSkillCount={knownSkillCount}
          effectiveTemplateId={effectiveTemplateId}
          disabled={disabled}
          disabledReason={disabledReason}
          onSelectTemplate={onSelectTemplate}
        />
      </MenuPopup>
    </Menu>
  );
}

/**
 * Compact active template badge shown in `ChatHeader` when a thread uses a non-`default` template.
 * Clicking opens the template switcher menu so users can switch profiles or revert to `default`.
 */
export function ChatHeaderTemplateBadge({
  templates,
  configuredMcpServerNames,
  knownSkillCount,
  effectiveTemplateId,
  disabled = false,
  disabledReason,
  onSelectTemplate,
}: {
  readonly templates: ReadonlyArray<EnvironmentTemplate>;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  readonly effectiveTemplateId: EnvironmentTemplateId;
  readonly disabled?: boolean;
  readonly disabledReason?: string | undefined;
  readonly onSelectTemplate: (templateId: EnvironmentTemplateId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  if (!isNonDefaultTemplate(effectiveTemplateId)) return null;
  const activeTemplate =
    templates.find((candidate) => candidate.id === effectiveTemplateId) ?? templates[0];
  const activeName = activeTemplate?.name ?? effectiveTemplateId;
  const budget = activeTemplate
    ? formatCompactTemplateBudget(
        estimateTemplateStartupBudget({
          template: activeTemplate,
          configuredMcpServerNames,
          knownSkillCount,
        }),
        m,
      )
    : undefined;
  const tooltipText =
    disabled && disabledReason
      ? disabledReason
      : budget
        ? gt`Environment template: ${{ name: activeName }} (${{ budget }}). Click to switch.`
        : gt`Environment template: ${{ name: activeName }}. Click to switch.`;

  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Badge
                  variant="info"
                  size="sm"
                  render={
                    <button
                      type="button"
                      data-chat-header-template-badge="true"
                      aria-label={gt`Environment template: ${{ name: activeName }}`}
                    />
                  }
                />
              }
            />
          }
        >
          <LayersIcon aria-hidden />
          <span className="max-w-28 truncate">{activeName}</span>
        </TooltipTrigger>
        <TooltipPopup side="bottom">{tooltipText}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="start">
        <TemplatePickerMenuItems
          templates={templates}
          configuredMcpServerNames={configuredMcpServerNames}
          knownSkillCount={knownSkillCount}
          effectiveTemplateId={effectiveTemplateId}
          disabled={disabled}
          disabledReason={disabledReason}
          onSelectTemplate={onSelectTemplate}
        />
      </MenuPopup>
    </Menu>
  );
}
