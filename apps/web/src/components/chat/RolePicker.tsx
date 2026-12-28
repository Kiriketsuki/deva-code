import { scopedThreadKey } from "@deva/client-runtime/environment";
import {
  constitutionRoleLabel,
  groupTemplateTiles,
  hasEditedPrompt,
} from "@deva/client-runtime/state/constitution-role";
import {
  answerPromptQuestion,
  chooseRole,
  dismissRole,
  retryRole,
  ROLE_FAILURE_COPY,
  roleChoiceAtom,
  type RoleChoiceContext,
} from "@deva/client-runtime/state/role-choice";
import { resolveCurrentDefaultPrompt } from "@deva/client-runtime/state/thread-governance";
import {
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  isBuiltInEnvironmentTemplateId,
  type BuiltInEnvironmentTemplateId,
  type EnvironmentTemplate,
  type EnvironmentTemplateId,
  type ScopedThreadRef,
  type ServerSettings,
} from "@deva/contracts";
import {
  estimateTemplateStartupBudget,
  listEnvironmentTemplates,
} from "@deva/shared/environmentTemplates";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  AppWindowIcon,
  CheckIcon,
  CodeIcon,
  CrownIcon,
  FileTextIcon,
  LayersIcon,
  MenuIcon,
  MessageCircleIcon,
  MessageCircleQuestionIcon,
  RefreshCwIcon,
  SearchIcon,
  TriangleAlertIcon,
  WorkflowIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import { useContext } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { buildThreadRouteParams } from "~/threadRoutes";
import {
  buildTemplatePickerOptions,
  formatCompactTemplateBudget,
} from "../settings/templatesSettings.logic";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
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
import { roleChoiceContext } from "./roleChoice";
import { useComposerMenuState } from "./useComposerMenuState";

const ROLE_ICONS: Readonly<Record<BuiltInEnvironmentTemplateId, LucideIcon>> = {
  default: MenuIcon,
  minimal: MessageCircleIcon,
  owner: CrownIcon,
  orchestrator: WorkflowIcon,
  answerer: MessageCircleQuestionIcon,
  coder: CodeIcon,
  fix: WrenchIcon,
  review: CheckIcon,
  plan: FileTextIcon,
  research: SearchIcon,
  "browser-qa": AppWindowIcon,
};

function roleIcon(id: EnvironmentTemplateId | null): LucideIcon {
  return id !== null && isBuiltInEnvironmentTemplateId(id) ? ROLE_ICONS[id] : LayersIcon;
}

/** The icon of the role, or a neutral one when the role and the tools do not fit. */
export function renderRoleIcon(picker: {
  readonly matches: boolean;
  readonly template: Pick<EnvironmentTemplate, "id">;
}) {
  const Icon = roleIcon(picker.matches ? picker.template.id : null);
  return <Icon aria-hidden className="size-4.5" />;
}

type CurrentRole = Parameters<typeof constitutionRoleLabel>[1];

/** The role that each place of a thread shows: the kept choice, or what the server holds. */
export function useShownRole(
  threadRef: ScopedThreadRef | null,
  settings: ServerSettings,
  toolsTemplate: EnvironmentTemplate,
  current: CurrentRole,
) {
  const m = useMessages();
  const state = useAtomValue(
    roleChoiceAtom(threadRef === null ? "new-thread" : scopedThreadKey(threadRef)),
  );
  const templates = listEnvironmentTemplates(settings);
  const choice = state.saving || state.failure !== null ? state.choice : null;
  const template =
    templates.find((candidate) => candidate.id === choice?.templateId) ?? toolsTemplate;
  const role = choice ?? current;
  return {
    ...constitutionRoleLabel(template, role, settings, m),
    state,
    templates,
    template,
    /** False for a thread that nobody gave a role. */
    isSet:
      template.id !== DEFAULT_ENVIRONMENT_TEMPLATE_ID ||
      (role?.threadRole ?? "none") !== "none" ||
      Boolean(role?.customRoleId),
  };
}

interface RolePickerInput {
  /** Null for a new thread, whose choice only changes the draft. */
  readonly threadRef: ScopedThreadRef | null;
  readonly settings: ServerSettings;
  /** The definition that gives the thread its tools and skills now. */
  readonly template: EnvironmentTemplate;
  readonly current: CurrentRole;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  readonly disabledReason: string | undefined;
  readonly onSelectDraft: (templateId: EnvironmentTemplateId) => void;
  /** Overrides for isolated tests. */
  readonly constitutionEnvironment?: RoleChoiceContext["constitutionEnvironment"];
  readonly setToolOverrides?: RoleChoiceContext["setToolOverrides"];
}

export type RolePicker = ReturnType<typeof useRolePicker>;

/** The one role choice of a thread. Composer, header, side panel and drawer show this value. */
export function useRolePicker(input: RolePickerInput) {
  const { threadRef, settings } = input;
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  const { state, templates, template, name, matches, isSet } = useShownRole(
    threadRef,
    settings,
    input.template,
    input.current,
  );

  const run = <A,>(action: (ctx: RoleChoiceContext) => A) => {
    if (threadRef === null) return;
    return action(
      roleChoiceContext({
        registry,
        threadRef,
        settings,
        m,
        constitutionEnvironment: input.constitutionEnvironment,
        setToolOverrides: input.setToolOverrides,
        openThread: () =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          }),
      }),
    );
  };
  const onSelect = useStableCallback((templateId: EnvironmentTemplateId) => {
    const next = templates.find((candidate) => candidate.id === templateId);
    if (next === undefined || input.disabledReason !== undefined) return;
    if (threadRef === null) input.onSelectDraft(templateId);
    else void run((ctx) => chooseRole(ctx, next));
  });
  const onRetry = useStableCallback(() => void run(retryRole));
  const onDismiss = useStableCallback(() => run(dismissRole));
  const onAnswer = useStableCallback(
    (answer: "keep" | "replace" | "cancel") => void run((ctx) => answerPromptQuestion(ctx, answer)),
  );

  return {
    templates,
    configuredMcpServerNames: input.configuredMcpServerNames,
    knownSkillCount: input.knownSkillCount,
    settings,
    template,
    toolsTemplate: input.template,
    name,
    matches,
    isSet,
    saving: state.saving,
    failure:
      state.failure === null || state.saving ? undefined : m(ROLE_FAILURE_COPY[state.failure]),
    asksForPrompt: state.edited !== null,
    /** The choice holds text of the person, not the prompt of the role. */
    choiceHasOwnText:
      state.choice !== null &&
      hasEditedPrompt(
        state.choice.promptSnapshot,
        resolveCurrentDefaultPrompt(state.choice, settings),
      ),
    disabledReason: input.disabledReason,
    onSelect,
    onRetry,
    onDismiss,
    onAnswer,
  };
}

/** The list of roles for each menu that offers the choice. */
export function RoleMenuItems({ picker }: { readonly picker: RolePicker }) {
  const m = useMessages();
  const { template, matches, failure, disabledReason, onSelect } = picker;
  const disabled = disabledReason !== undefined || picker.saving;
  // Without a fitting role nothing is selected, so the present tools stay a possible choice.
  const selectedId = matches && failure === undefined ? template.id : "";

  return (
    <div className="w-80 max-w-full" data-role-menu>
      {disabledReason ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">{disabledReason}</p>
      ) : null}
      {failure ? (
        <>
          <p role="alert" className="px-2 py-1.5 text-xs text-destructive-foreground">
            {failure}
          </p>
          <MenuItem disabled={disabled} onClick={picker.onRetry}>
            <RefreshCwIcon aria-hidden />
            <T>Try again</T>
          </MenuItem>
          <MenuSeparator />
        </>
      ) : null}
      {groupTemplateTiles(picker.templates).map((group) => (
        <MenuGroup key={group.templates[0]!.id}>
          <MenuGroupLabel>{m(group.title)}</MenuGroupLabel>
          <MenuRadioGroup
            value={selectedId}
            onValueChange={(next) => {
              if (typeof next === "string" && next !== selectedId && !disabled) onSelect(next);
            }}
          >
            {buildTemplatePickerOptions({
              templates: group.templates,
              configuredMcpServerNames: picker.configuredMcpServerNames,
              knownSkillCount: picker.knownSkillCount,
              resolve: m,
            }).map((option) => {
              const Icon = roleIcon(option.id);
              return (
                <MenuRadioItem key={option.id} value={option.id} disabled={disabled} closeOnClick>
                  <span className="flex min-w-0 flex-1 items-center gap-2.5">
                    <Icon aria-hidden className="text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-foreground">{option.name}</span>
                      {option.description ? (
                        <span className="block whitespace-normal break-words text-2xs text-muted-foreground">
                          {option.description}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                      {option.budget}
                    </span>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        </MenuGroup>
      ))}
    </div>
  );
}

/** The composer control. It names the role of the thread and opens the list of roles. */
export function RolePickerControl({
  picker,
  size = "sm",
  hidden = false,
}: {
  readonly picker: RolePicker;
  readonly size?: "sm" | "xs";
  readonly hidden?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(hidden);
  const { name, matches, template, failure, disabledReason } = picker;
  const budget = formatCompactTemplateBudget(
    estimateTemplateStartupBudget({
      template,
      configuredMcpServerNames: picker.configuredMcpServerNames,
      knownSkillCount: picker.knownSkillCount,
    }),
    m,
  );
  const tooltip =
    failure ??
    disabledReason ??
    (matches
      ? gt`Role: ${{ role: name }} (${{ budget }})`
      : gt`Tools and skills from ${{ name: template.name }}`);

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <ComposerControl
                  size={size}
                  aria-label={gt`Role: ${{ role: name }}`}
                  data-composer-role-picker="true"
                />
              }
            />
          }
        >
          <ComposerControlIcon
            icon={failure ? TriangleAlertIcon : roleIcon(matches ? template.id : null)}
            size={size}
            {...(picker.isSet ? { className: "text-current" } : {})}
          />
          <span data-composer-control-label className="max-w-28 truncate">
            {name}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top">{tooltip}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        <RoleMenuItems picker={picker} />
      </MenuPopup>
    </Menu>
  );
}

/** Asks before a role choice replaces a prompt that somebody edited by hand. */
export function RolePromptQuestion({ picker }: { readonly picker: RolePicker }) {
  const off = picker.disabledReason !== undefined;
  return (
    <AlertDialog
      open={picker.asksForPrompt}
      onOpenChange={(open) => {
        if (!open) picker.onAnswer("cancel");
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Replace the edited role prompt?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {picker.disabledReason ?? (
              <T>
                Somebody edited the role prompt of this thread by hand. The role and its tools
                change with each of the two answers.
              </T>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" size="sm" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            variant="outline"
            size="sm"
            disabled={off}
            onClick={() => picker.onAnswer("keep")}
          >
            <T>Keep the edited text</T>
          </Button>
          <Button size="sm" disabled={off} onClick={() => picker.onAnswer("replace")}>
            {picker.choiceHasOwnText ? <T>Use my text</T> : <T>Use the new prompt</T>}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
