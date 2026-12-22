import { scopeThreadRef } from "@deva/client-runtime/environment";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import {
  THREAD_DOC_FILENAME,
  derivePersistentPromptPreview,
} from "@deva/client-runtime/state/thread-constitution";
import { findCustomRoleDefinition } from "@deva/client-runtime/state/thread-governance";
import {
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@deva/contracts";
import { resolveEffectiveEnvironmentTemplate } from "@deva/shared/environmentTemplates";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, EyeIcon, PencilIcon, ScrollTextIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { useQuietThreadShell } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { threadConstitutionEnvironment } from "~/state/threadConstitution";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { resolveThreadRoleLabel } from "./ThreadRolePicker";

export function ThreadDetailsPersistentPrompt({
  environmentId,
  threadId,
  projectId,
  workspaceCwd,
  compact,
  onOpenConstitution,
  constitutionEnvironment = threadConstitutionEnvironment,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  workspaceCwd?: string | undefined;
  compact: boolean;
  onOpenConstitution?: (() => void) | undefined;
  constitutionEnvironment?: typeof threadConstitutionEnvironment;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const shell = useQuietThreadShell(threadRef);
  const cached = useAtomValue(constitutionEnvironment.cachedAtom(threadRef));
  const settings =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId)) ?? DEFAULT_SERVER_SETTINGS;
  const canEdit = useAtomValue(constitutionEnvironment.update.permissionAtom(environmentId));
  const template = resolveEffectiveEnvironmentTemplate(
    settings,
    projectId,
    shell?.source?.toolOverrides,
  );
  const templateName = template.id === DEFAULT_ENVIRONMENT_TEMPLATE_ID ? undefined : template.name;
  const preview = derivePersistentPromptPreview({ cached, summary: shell?.constitutionSummary });
  const [expanded, setExpanded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [failedRequest, setFailedRequest] = useState<string | null>(null);
  const requestId = useRef(0);
  const requestKey = JSON.stringify([environmentId, threadId, preview.revision, retry]);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- fetch the document when the shell advertises an uncached constitution revision
  useEffect(() => {
    if (!preview.needsHydration) return;
    const id = ++requestId.current;
    void runAtomCommand(
      registry,
      constitutionEnvironment.get,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    ).then((result) => {
      if (id !== requestId.current) return;
      if (result._tag !== "Success" || result.value.constitution.revision < preview.revision)
        setFailedRequest(requestKey);
    });
    return () => {
      requestId.current++;
    };
  }, [
    registry,
    constitutionEnvironment.get,
    environmentId,
    threadId,
    requestKey,
    preview.needsHydration,
    preview.revision,
  ]);

  const title = gt`Constitution`;
  const headingId = "thread-details-persistent-prompt-heading";
  const openLabel = canEdit ? gt`Edit Constitution` : gt`View Constitution`;
  const roleName = preview.hasRole
    ? resolveThreadRoleLabel(
        preview.role,
        m,
        preview.customRoleName ?? findCustomRoleDefinition(settings, preview.customRoleId)?.name,
      )
    : undefined;
  const labels = [roleName, templateName, preview.hasDoc ? THREAD_DOC_FILENAME : undefined];
  const empty = !preview.isConfigured && !preview.needsHydration && !templateName;
  const fallbackPreview =
    preview.source === "promptSnapshot"
      ? gt`Role prompt: ${{ text: preview.previewText }}`
      : preview.previewText;

  if (empty || compact) {
    return (
      <ThreadDetailsSection
        headingId={headingId}
        title={title}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <ThreadDetailsControl
          tone="muted"
          disabled={!onOpenConstitution || (empty && !canEdit)}
          onClick={onOpenConstitution}
        >
          <ScrollTextIcon aria-hidden />
          <span className="min-w-0 truncate">
            {empty
              ? canEdit
                ? gt`Add Constitution`
                : gt`No Constitution`
              : labels.filter(Boolean).join(" · ") || fallbackPreview || title}
          </span>
        </ThreadDetailsControl>
      </ThreadDetailsSection>
    );
  }

  const toggle = () => setExpanded((value) => !value);
  const OpenIcon = canEdit ? PencilIcon : EyeIcon;
  return (
    <ThreadDetailsSection
      headingId={headingId}
      title={title}
      actions={
        <>
          {preview.fullText ? (
            <Button
              size="micro"
              variant="ghost-muted"
              aria-expanded={expanded}
              aria-label={expanded ? gt`Collapse Constitution` : gt`Expand Constitution`}
              onClick={toggle}
            >
              <ChevronDownIcon aria-hidden className={expanded ? "rotate-180" : undefined} />
            </Button>
          ) : null}
          <SharedTooltipTrigger
            label={openLabel}
            render={
              <Button
                size="micro"
                variant="ghost-muted"
                aria-label={openLabel}
                disabled={!onOpenConstitution}
                onClick={onOpenConstitution}
              />
            }
          >
            <OpenIcon aria-hidden />
          </SharedTooltipTrigger>
        </>
      }
    >
      <div className="flex min-w-0 flex-col items-start gap-1.5 px-2.5 text-xs text-muted-foreground">
        <div className="flex max-w-full flex-wrap gap-1 empty:hidden">
          {roleName ? (
            <Badge size="sm" variant="secondary">
              <span className="truncate">{roleName}</span>
            </Badge>
          ) : null}
          {templateName ? (
            <Badge size="sm" variant="outline">
              <span className="truncate">{templateName}</span>
            </Badge>
          ) : null}
          {preview.hasDoc ? (
            <Badge size="sm" variant="outline">
              {THREAD_DOC_FILENAME}
            </Badge>
          ) : null}
        </div>
        {/* An empty THREAD.md falls back to the saved role prompt, so the preview names it. */}
        {!preview.needsHydration && preview.source === "promptSnapshot" ? (
          <span className="font-medium text-foreground">{gt`Role prompt`}</span>
        ) : null}
        {preview.needsHydration ? (
          failedRequest === requestKey ? (
            <div role="alert">
              {gt`Could not load the Constitution.`}{" "}
              <Button
                variant="ghost"
                size="micro"
                onClick={() => setRetry((n) => n + 1)}
              >{gt`Retry`}</Button>
            </div>
          ) : (
            <span role="status">{gt`Loading…`}</span>
          )
        ) : preview.fullText ? (
          expanded ? (
            <>
              <div
                data-thread-details-prompt-preview
                className="max-h-56 w-full overflow-y-auto wrap-anywhere text-foreground"
              >
                {preview.source === "threadDoc" ? (
                  <ChatMarkdown
                    text={preview.fullText}
                    cwd={workspaceCwd}
                    environmentId={environmentId}
                    threadRef={threadRef}
                  />
                ) : (
                  <div className="whitespace-pre-wrap">{preview.fullText}</div>
                )}
              </div>
              <Button
                size="micro"
                variant="ghost-muted"
                disabled={!onOpenConstitution}
                onClick={onOpenConstitution}
              >
                {openLabel}
              </Button>
            </>
          ) : (
            <button
              type="button"
              className="line-clamp-3 w-full cursor-pointer text-left whitespace-pre-wrap wrap-anywhere hover:text-foreground"
              aria-expanded={false}
              onClick={toggle}
            >
              {preview.previewText}
            </button>
          )
        ) : canEdit ? (
          <Button
            variant="ghost-muted"
            size="micro"
            disabled={!onOpenConstitution}
            onClick={onOpenConstitution}
          >{gt`Add Instructions (THREAD.md)`}</Button>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
