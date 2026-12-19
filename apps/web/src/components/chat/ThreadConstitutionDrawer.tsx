import {
  renderThreadConstitutionPrompt,
  THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
  THREAD_CONSTITUTION_HARD_MAX_BYTES,
  THREAD_CONSTITUTION_SOFT_WARN_BYTES,
  THREAD_ROLE_PRESETS,
  type EnvironmentId,
  type ThreadConstitution,
  type ThreadConstitutionRevisionConflictError,
  type ThreadId,
  type ThreadRoleId,
  type ThreadRolePresetOverrides,
} from "@deva/contracts";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { isThreadConstitutionRevisionConflictError } from "@deva/client-runtime/state/thread-constitution";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  InfoIcon,
  LockIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  ShieldAlertIcon,
} from "lucide-react";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { threadConstitutionEnvironment } from "~/state/threadConstitution";
import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ScrollArea } from "../ui/scroll-area";
import { Separator } from "../ui/separator";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  resolveThreadRoleAuthorityLabel,
  resolveThreadRoleDescription,
  ThreadRolePicker,
} from "./ThreadRolePicker";

export interface ThreadConstitutionDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceCwd?: string | undefined;
  /** Revision from the thread shell summary, used to refresh when updated externally (e.g. MCP). */
  readonly shellRevision?: number | undefined;
  /** Optional runtime override for isolated tests; defaults to the app singleton. */
  readonly constitutionEnvironment?: typeof threadConstitutionEnvironment | undefined;
}

function buildRolePresetOverrides(
  role: ThreadRoleId,
  customLabel: string,
  baseRole: ThreadRoleId | undefined,
  baseOverrides: ThreadRolePresetOverrides | undefined,
): ThreadRolePresetOverrides | null {
  const trimmedLabel = role === "custom" ? customLabel.trim() : "";
  const next: {
    customLabel?: string;
    titlePrefix?: string;
    promptOverride?: string;
    disableDefaultPrompt?: boolean;
  } = {};
  if (trimmedLabel.length > 0) {
    next.customLabel = trimmedLabel;
  }
  const preserveRoleOverrides = role !== "none" && baseRole !== undefined && role === baseRole;
  if (preserveRoleOverrides) {
    if (baseOverrides?.titlePrefix !== undefined) {
      next.titlePrefix = baseOverrides.titlePrefix;
    }
    if (baseOverrides?.promptOverride !== undefined) {
      next.promptOverride = baseOverrides.promptOverride;
    }
    if (baseOverrides?.disableDefaultPrompt === true) {
      next.disableDefaultPrompt = true;
    }
  }
  return Object.keys(next).length === 0 ? null : (next as ThreadRolePresetOverrides);
}

function constitutionSeedKey(constitution: ThreadConstitution | null): string | null {
  if (constitution === null) return null;
  return `${constitution.threadId}:${constitution.revision}:${constitution.updatedAt}`;
}

export function ThreadConstitutionDrawer({
  open,
  onOpenChange,
  environmentId,
  threadId,
  workspaceCwd,
  shellRevision,
  constitutionEnvironment = threadConstitutionEnvironment,
}: ThreadConstitutionDrawerProps) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const threadKey = `${environmentId}:${threadId}`;
  const cachedConstitution = useAtomValue(constitutionEnvironment.cachedAtom(threadRef));
  const canEdit = useAtomValue(constitutionEnvironment.update.permissionAtom(environmentId));

  const getConstitution = useAtomCommand(constitutionEnvironment.get, {
    reportFailure: false,
  });
  const updateConstitution = useAtomCommand(constitutionEnvironment.update, {
    reportFailure: false,
  });

  const [syncedThreadKey, setSyncedThreadKey] = useState(threadKey);
  const [syncedConstitution, setSyncedConstitution] = useState<ThreadConstitution | null>(
    cachedConstitution,
  );
  const [draftRole, setDraftRole] = useState<ThreadRoleId>(cachedConstitution?.role ?? "none");
  const [draftCustomLabel, setDraftCustomLabel] = useState(
    cachedConstitution?.rolePresetOverrides?.customLabel ?? "",
  );
  const [draftDoc, setDraftDoc] = useState(cachedConstitution?.threadDoc ?? "");
  const [editorMode, setEditorMode] = useState<"write" | "preview">("write");
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ThreadConstitutionRevisionConflictError | null>(null);

  const fetchCounterRef = useRef(0);

  const baselineRole: ThreadRoleId = syncedConstitution?.role ?? "none";
  const baselineCustomLabel = syncedConstitution?.rolePresetOverrides?.customLabel ?? "";
  const baselineDoc = syncedConstitution?.threadDoc ?? "";
  const normalizedDraftCustomLabel = draftRole === "custom" ? draftCustomLabel.trim() : "";
  const normalizedBaselineCustomLabel = baselineRole === "custom" ? baselineCustomLabel.trim() : "";
  const hasLocalEdits =
    syncedConstitution !== null &&
    (draftRole !== baselineRole ||
      normalizedDraftCustomLabel !== normalizedBaselineCustomLabel ||
      draftDoc !== baselineDoc);

  const currentSeedKey = constitutionSeedKey(cachedConstitution);
  const syncedSeedKey = constitutionSeedKey(syncedConstitution);
  if (syncedThreadKey !== threadKey) {
    setSyncedThreadKey(threadKey);
    setSyncedConstitution(cachedConstitution);
    setDraftRole(cachedConstitution?.role ?? "none");
    setDraftCustomLabel(cachedConstitution?.rolePresetOverrides?.customLabel ?? "");
    setDraftDoc(cachedConstitution?.threadDoc ?? "");
    setEditorMode("write");
    setLoadError(null);
    setSaveError(null);
    setConflict(null);
    setLoadedRequestKey(null);
  } else if (
    cachedConstitution !== null &&
    currentSeedKey !== syncedSeedKey &&
    (syncedConstitution === null || !hasLocalEdits)
  ) {
    setSyncedConstitution(cachedConstitution);
    setDraftRole(cachedConstitution.role);
    setDraftCustomLabel(cachedConstitution.rolePresetOverrides?.customLabel ?? "");
    setDraftDoc(cachedConstitution.threadDoc);
  }

  const serverRole: ThreadRoleId = cachedConstitution?.role ?? "none";
  const serverCustomLabel = cachedConstitution?.rolePresetOverrides?.customLabel ?? "";
  const serverDoc = cachedConstitution?.threadDoc ?? "";
  const serverRevision = cachedConstitution?.revision ?? shellRevision ?? 0;
  const normalizedServerCustomLabel = serverRole === "custom" ? serverCustomLabel.trim() : "";
  const isDirty =
    syncedConstitution !== null &&
    (draftRole !== serverRole ||
      normalizedDraftCustomLabel !== normalizedServerCustomLabel ||
      draftDoc !== serverDoc);

  const fetchTargetKey = `${threadKey}:${shellRevision ?? "none"}`;
  const loadFallbackError = gt`Could not load thread constitution.`;
  const loading =
    open &&
    cachedConstitution === null &&
    loadError === null &&
    loadedRequestKey !== fetchTargetKey;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- loads latest server constitution over RPC when drawer opens or server revision advances
  useEffect(() => {
    if (!open) return;
    const needsFetch =
      cachedConstitution === null ||
      (shellRevision !== undefined && shellRevision > cachedConstitution.revision);
    if (!needsFetch) return;
    const requestId = ++fetchCounterRef.current;
    void runAtomCommand(
      registry,
      constitutionEnvironment.get,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    ).then((result) => {
      if (fetchCounterRef.current !== requestId) return;
      setLoadedRequestKey(fetchTargetKey);
      if (result._tag === "Success") {
        setLoadError(null);
      } else if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setLoadError(error instanceof Error ? error.message : loadFallbackError);
      }
    });
  }, [
    open,
    environmentId,
    threadId,
    shellRevision,
    cachedConstitution,
    fetchTargetKey,
    registry,
    loadFallbackError,
    constitutionEnvironment.get,
  ]);

  const previewOverrides = buildRolePresetOverrides(
    draftRole,
    draftCustomLabel,
    cachedConstitution?.role,
    cachedConstitution?.rolePresetOverrides,
  );
  const rendered = renderThreadConstitutionPrompt({
    role: draftRole,
    ...(previewOverrides ? { rolePresetOverrides: previewOverrides } : {}),
    threadDoc: draftDoc,
  });

  const selectedPreset = THREAD_ROLE_PRESETS[draftRole];
  const hasPromptOverride = previewOverrides?.promptOverride !== undefined;
  const effectiveRolePrompt = hasPromptOverride
    ? previewOverrides.promptOverride.trim()
    : previewOverrides?.disableDefaultPrompt === true
      ? ""
      : selectedPreset.defaultPrompt.trim();
  const selectedAuthorityLabel = resolveThreadRoleAuthorityLabel(selectedPreset.authority.level, m);
  const selectedRoleDescription = resolveThreadRoleDescription(draftRole, m);

  const applyServerConstitution = (next: ThreadConstitution) => {
    setSyncedConstitution(next);
    setDraftRole(next.role);
    setDraftCustomLabel(next.rolePresetOverrides?.customLabel ?? "");
    setDraftDoc(next.threadDoc);
    setConflict(null);
    setSaveError(null);
    setLoadError(null);
  };

  const handleReloadLatest = async () => {
    if (reloading) return;
    setReloading(true);
    const requestId = ++fetchCounterRef.current;
    const result = await getConstitution({
      environmentId,
      input: { threadId },
    });
    if (fetchCounterRef.current !== requestId) return;
    setReloading(false);
    setLoadedRequestKey(fetchTargetKey);
    if (result._tag === "Success") {
      applyServerConstitution(result.value.constitution);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setLoadError(
        error instanceof Error ? error.message : gt`Could not load thread constitution.`,
      );
    }
  };

  const handleRevert = () => {
    if (!canEdit || saving) return;
    setDraftRole(serverRole);
    setDraftCustomLabel(serverCustomLabel);
    setDraftDoc(serverDoc);
    setConflict(null);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (!canEdit || !isDirty || saving || loading) return;
    setSaving(true);
    setSaveError(null);
    setConflict(null);
    const nextOverrides = buildRolePresetOverrides(
      draftRole,
      draftCustomLabel,
      cachedConstitution?.role,
      cachedConstitution?.rolePresetOverrides,
    );
    const result = await updateConstitution({
      environmentId,
      input: {
        threadId,
        role: draftRole,
        rolePresetOverrides: nextOverrides,
        threadDoc: draftDoc,
        ...(cachedConstitution !== null ? { expectedRevision: cachedConstitution.revision } : {}),
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      applyServerConstitution(result.value.constitution);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    if (isThreadConstitutionRevisionConflictError(error)) {
      setConflict(error);
      return;
    }
    setSaveError(error instanceof Error ? error.message : gt`Could not save thread constitution.`);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (
      event.key === "Enter" &&
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (canEdit && isDirty && !saving && !loading && !event.repeat) {
        void handleSave();
      }
    }
  };

  const budgetVariant = rendered.truncated
    ? ("error" as const)
    : rendered.overSoftLimit
      ? ("warning" as const)
      : ("outline" as const);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right" size="lg" onKeyDown={handleKeyDown}>
        <SheetHeader>
          <SheetTitle>
            <T>Thread constitution</T>
          </SheetTitle>
          <SheetDescription>
            <T>
              Choose a role and edit persistent THREAD.md directives. Saved updates apply on the
              next turn.
            </T>
          </SheetDescription>
          <div className="mt-1 flex flex-wrap items-center gap-1.5" data-constitution-status-strip>
            <Badge size="sm" variant="secondary">
              {gt`rev ${{ revision: String(serverRevision) }}`}
            </Badge>
            <Badge size="sm" variant={isDirty ? "warning" : "outline"}>
              {isDirty ? <T>Unsaved changes</T> : <T context="state, no unsaved edits">Saved</T>}
            </Badge>
            <Badge size="sm" variant={budgetVariant} data-constitution-byte-meter>
              {gt`${{ bytes: String(rendered.byteLength) }} / ${{ max: String(THREAD_CONSTITUTION_HARD_MAX_BYTES) }} B`}
            </Badge>
            {rendered.sections.length > 1 ? (
              <Badge size="sm" variant="outline">
                {gt`${{ count: String(rendered.sections.length) }} sections`}
              </Badge>
            ) : null}
          </div>
        </SheetHeader>

        <Separator />

        <div className="min-h-0 flex-1 overflow-hidden">
          <ScrollArea focusRing={false}>
            <div className="flex flex-col gap-4 p-6">
              {!canEdit ? (
                <Alert variant="info" size="compact">
                  <LockIcon aria-hidden />
                  <AlertTitle>
                    <T>Read-only access</T>
                  </AlertTitle>
                  <AlertDescription>
                    <T>
                      You do not have permission to edit this thread&apos;s role or THREAD.md
                      directives.
                    </T>
                  </AlertDescription>
                </Alert>
              ) : null}

              {loadError ? (
                <Alert variant="error" size="compact">
                  <ShieldAlertIcon aria-hidden />
                  <AlertTitle>
                    <T>Failed to load constitution</T>
                  </AlertTitle>
                  <AlertDescription>{loadError}</AlertDescription>
                  <AlertAction>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={reloading}
                      onClick={() => void handleReloadLatest()}
                    >
                      <RefreshCwIcon aria-hidden />
                      <T>Retry</T>
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}

              {conflict ? (
                <Alert variant="warning" size="compact">
                  <AlertTriangleIcon aria-hidden />
                  <AlertTitle>
                    <T>Revision conflict</T>
                  </AlertTitle>
                  <AlertDescription>
                    <T>
                      This constitution changed on the server (revision{" "}
                      <Var>{conflict.actualRevision}</Var> vs your revision{" "}
                      <Var>{conflict.expectedRevision}</Var>). Reload the latest version before
                      saving.
                    </T>
                  </AlertDescription>
                  <AlertAction>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={reloading}
                      onClick={() => void handleReloadLatest()}
                    >
                      <RefreshCwIcon aria-hidden />
                      <T>Reload latest</T>
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}

              {saveError ? (
                <Alert variant="error" size="compact">
                  <ShieldAlertIcon aria-hidden />
                  <AlertTitle>
                    <T>Failed to save constitution</T>
                  </AlertTitle>
                  <AlertDescription>{saveError}</AlertDescription>
                </Alert>
              ) : null}

              {rendered.truncated ? (
                <Alert variant="error" size="compact">
                  <ShieldAlertIcon aria-hidden />
                  <AlertTitle>
                    <T>Constitution exceeds hard limit</T>
                  </AlertTitle>
                  <AlertDescription>
                    <T>
                      The rendered constitution exceeds{" "}
                      <Var>{THREAD_CONSTITUTION_HARD_MAX_BYTES}</Var> UTF-8 bytes and will be
                      truncated before delivery to the agent.
                    </T>
                  </AlertDescription>
                </Alert>
              ) : rendered.overSoftLimit ? (
                <Alert variant="warning" size="compact">
                  <AlertTriangleIcon aria-hidden />
                  <AlertTitle>
                    <T>Approaching single-section size target</T>
                  </AlertTitle>
                  <AlertDescription>
                    <T>
                      Above <Var>{THREAD_CONSTITUTION_SOFT_WARN_BYTES}</Var> UTF-8 bytes (Codex
                      single-section target:{" "}
                      <Var>{THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES}</Var> bytes). Long
                      constitutions are split across sections.
                    </T>
                  </AlertDescription>
                </Alert>
              ) : null}

              {loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                  <Spinner />
                  <T>Loading constitution…</T>
                </div>
              ) : (
                <>
                  <section className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <Label>
                        <T>Role preset</T>
                      </Label>
                      <Badge size="sm" variant="outline">
                        {selectedAuthorityLabel}
                      </Badge>
                    </div>
                    <ThreadRolePicker
                      value={draftRole}
                      onChange={setDraftRole}
                      customLabel={draftCustomLabel}
                      disabled={!canEdit || saving}
                      size="sm"
                    />
                    <p className="text-xs text-muted-foreground">{selectedRoleDescription}</p>
                    {draftRole === "custom" ? (
                      <div className="mt-1 flex flex-col gap-1.5">
                        <Label htmlFor="thread-constitution-custom-label">
                          <T>Custom role label</T>
                        </Label>
                        <Input
                          id="thread-constitution-custom-label"
                          size="sm"
                          value={draftCustomLabel}
                          placeholder={gt`e.g. Security Auditor`}
                          disabled={!canEdit || saving}
                          onChange={(event) => setDraftCustomLabel(event.target.value)}
                        />
                      </div>
                    ) : null}
                    {effectiveRolePrompt.length > 0 ? (
                      <div className="mt-1 rounded-lg border border-border/70 bg-muted/30 p-3">
                        <div className="mb-1 flex items-center gap-1.5 font-medium text-xs text-foreground">
                          <InfoIcon aria-hidden className="size-3.5 text-muted-foreground" />
                          {hasPromptOverride ? (
                            <T>Custom role prompt override</T>
                          ) : (
                            <T>Built-in role prompt</T>
                          )}
                        </div>
                        <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                          {effectiveRolePrompt}
                        </p>
                      </div>
                    ) : null}
                  </section>

                  <Separator />

                  <section className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="thread-constitution-doc">
                        <T>THREAD.md directives</T>
                      </Label>
                      <ToggleGroup
                        aria-label={gt`THREAD.md view mode`}
                        variant="segmented"
                        value={[editorMode]}
                        onValueChange={(next) => {
                          const mode = next[0];
                          if (mode === "write" || mode === "preview") setEditorMode(mode);
                        }}
                      >
                        <Toggle value="write">
                          <T context="verb, markdown editor mode">Edit</T>
                        </Toggle>
                        <Toggle value="preview">
                          <T context="markdown editor mode">Preview</T>
                        </Toggle>
                      </ToggleGroup>
                    </div>

                    {editorMode === "write" ? (
                      <textarea
                        id="thread-constitution-doc"
                        aria-label={gt`THREAD.md directives`}
                        rows={12}
                        value={draftDoc}
                        disabled={!canEdit || saving}
                        placeholder={gt`Write persistent Markdown instructions, constraints, or conventions for this thread…`}
                        className="min-h-56 w-full resize-y rounded-lg border border-input bg-background px-3 py-2 font-mono text-sm leading-relaxed text-foreground outline-none placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-64 dark:bg-input/32"
                        onChange={(event) => setDraftDoc(event.target.value)}
                      />
                    ) : (
                      <div
                        data-constitution-preview="true"
                        className="min-h-56 rounded-lg border border-border/70 bg-muted/20 p-3.5"
                      >
                        {draftDoc.trim().length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            <T>No THREAD.md directives yet.</T>
                          </p>
                        ) : (
                          <ChatMarkdown
                            text={draftDoc}
                            cwd={workspaceCwd}
                            environmentId={environmentId}
                            threadRef={threadRef}
                          />
                        )}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </ScrollArea>
        </div>

        <Separator />

        <div data-slot="sheet-footer" className="flex items-center justify-between gap-2 px-6 py-4">
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={reloading || saving}
            onClick={() => void handleReloadLatest()}
          >
            <RefreshCwIcon aria-hidden />
            <T>Reload</T>
          </Button>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!canEdit || !isDirty || saving}
              onClick={handleRevert}
            >
              <RotateCcwIcon aria-hidden />
              <T>Revert</T>
            </Button>
            <Button
              size="sm"
              variant="default"
              disabled={!canEdit || !isDirty || saving || loading}
              onClick={() => void handleSave()}
            >
              <SaveIcon aria-hidden />
              {saving ? <T>Saving…</T> : <T context="verb, saves constitution changes">Save</T>}
            </Button>
          </div>
        </div>
      </SheetPopup>
    </Sheet>
  );
}
