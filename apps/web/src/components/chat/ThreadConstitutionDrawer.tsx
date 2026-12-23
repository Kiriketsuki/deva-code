import { HierarchyPolicyEditor, InheritedPolicyBanner } from "../HierarchyPolicyEditor";
import {
  renderThreadConstitutionPrompt,
  resolveEffectiveAuthority,
  resolveMainMergeGrant,
  THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
  THREAD_CONSTITUTION_HARD_MAX_BYTES,
  THREAD_CONSTITUTION_SOFT_WARN_BYTES,
  type EnvironmentId,
  type MainMergeGrantInput,
  type ThreadConstitution,
  type ThreadConstitutionInput,
  type ThreadConstitutionRevisionConflictError,
  type ThreadId,
} from "@deva/contracts";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import {
  findCustomRoleDefinition,
  hasRoleDefaultPromptChanged,
  resolveCurrentDefaultPrompt,
  type ThreadRoleSettings,
} from "@deva/client-runtime/state/thread-governance";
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

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useStableCallback } from "~/hooks/useStableCallback";
import { OwnerWindowContext } from "~/lib/ownerWindow";
import { useNativeTitlebarHeight } from "~/lib/windowControlsOverlay";
import { serverEnvironment } from "~/state/server";
import { threadConstitutionEnvironment } from "~/state/threadConstitution";
import { threadGovernanceEnvironment } from "~/state/threadGovernance";
import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { ScrollArea } from "../ui/scroll-area";
import { Separator } from "../ui/separator";
import { Sheet, SheetDescription, SheetPopup, SheetTitle } from "../ui/sheet";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { OwnerMainMergePanel } from "./OwnerMainMergePanel";
import { ThreadConstitutionAuthoritySection } from "./ThreadConstitutionAuthoritySection";
import {
  isThreadConstitutionRevisionConflictError,
  buildConstitutionPatch,
  constitutionDraftFrom,
  isConstitutionDraftDirty,
  isRoleSelectionChanged,
  type ConstitutionDraft,
} from "@deva/client-runtime/state/thread-constitution";
import {
  addDroppedPromptEdit,
  droppedPromptEdit,
  rebaseConstitutionDraft,
  type DroppedPromptEdit,
} from "./rebaseConstitutionDraft";
import {
  ConstitutionConflictAlert,
  DroppedPromptEditAlerts,
} from "./ThreadConstitutionDraftAlerts";
import { ThreadConstitutionPromptSection } from "./ThreadConstitutionPromptSection";
import { ThreadGovernanceFields } from "./ThreadGovernanceFields";
import { resolveThreadRoleDescription, ThreadRolePicker } from "./ThreadRolePicker";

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
  readonly governanceEnvironment?: typeof threadGovernanceEnvironment | undefined;
  /** Optional settings override for isolated tests; defaults to the environment's settings. */
  readonly roleSettings?: ThreadRoleSettings | undefined;
}

function constitutionSeedKey(constitution: ThreadConstitution | null): string | null {
  if (constitution === null) return null;
  return `${constitution.threadId}:${constitution.revision}:${constitution.updatedAt}`;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function ThreadConstitutionDrawer({
  open,
  onOpenChange,
  environmentId,
  threadId,
  workspaceCwd,
  shellRevision,
  constitutionEnvironment = threadConstitutionEnvironment,
  governanceEnvironment = threadGovernanceEnvironment,
  roleSettings,
}: ThreadConstitutionDrawerProps) {
  const gt = useGT();
  const narrow = useMediaQuery("max-sm");
  // The popup starts below the native window controls, so they never cover Close or the header.
  const view = useContext(OwnerWindowContext);
  const nativeTitlebarHeight = useNativeTitlebarHeight(view ?? undefined);
  // A very short window keeps only the title in the header. The status strip scrolls with the body.
  const cramped = useMediaQuery("(max-height: 20rem)");
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const threadKey = `${environmentId}:${threadId}`;
  const cachedConstitution = useAtomValue(constitutionEnvironment.cachedAtom(threadRef));
  const environmentSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const settings: ThreadRoleSettings | null = roleSettings ?? environmentSettings;
  const canEdit = useAtomValue(constitutionEnvironment.update.permissionAtom(environmentId));
  const canSync = useAtomValue(constitutionEnvironment.syncDefault.permissionAtom(environmentId));

  const getConstitution = useAtomCommand(constitutionEnvironment.get, { reportFailure: false });
  const updateConstitution = useAtomCommand(constitutionEnvironment.update, {
    reportFailure: false,
  });
  const syncDefault = useAtomCommand(constitutionEnvironment.syncDefault, {
    reportFailure: false,
  });

  // Each thread switch starts a new visit, also a switch back to an earlier thread. A reply
  // changes this state only while the visit that sent the request is still open.
  const [visit, setVisit] = useState({ threadKey });
  const openVisit = useStableCallback(() => visit);
  const [syncedConstitution, setSyncedConstitution] = useState<ThreadConstitution | null>(
    cachedConstitution,
  );
  const [draft, setDraft] = useState<ConstitutionDraft>(() =>
    constitutionDraftFrom(cachedConstitution),
  );
  const [editorMode, setEditorMode] = useState<"write" | "preview">("write");
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ThreadConstitutionRevisionConflictError | null>(null);
  const [grantPreview, setGrantPreview] = useState<MainMergeGrantInput | null>(null);
  const [droppedPromptEdits, setDroppedPromptEdits] = useState<ReadonlyArray<DroppedPromptEdit>>(
    [],
  );
  // The scope and Stakeholder inputs keep their own text. This counter remounts them when
  // something other than typing replaces the draft value.
  const [governanceFieldsEpoch, setGovernanceFieldsEpoch] = useState(0);

  const fetchCounterRef = useRef(0);

  const syncedBase = constitutionDraftFrom(syncedConstitution);

  const currentSeedKey = constitutionSeedKey(cachedConstitution);
  const syncedSeedKey = constitutionSeedKey(syncedConstitution);
  if (visit.threadKey !== threadKey) {
    setVisit({ threadKey });
    setSyncedConstitution(cachedConstitution);
    setDraft(constitutionDraftFrom(cachedConstitution));
    setEditorMode("write");
    setLoadError(null);
    setSaving(false);
    setReloading(false);
    setGrantPreview(null);
    setSaveError(null);
    setConflict(null);
    setDroppedPromptEdits([]);
    setLoadedRequestKey(null);
  } else if (cachedConstitution !== null && currentSeedKey !== syncedSeedKey) {
    // A newer revision arrived from a sync, a grant change or a refresh. A field the user edited
    // keeps its draft value. Every other field takes the new revision.
    const nextBase = constitutionDraftFrom(cachedConstitution);
    const nextDraft =
      syncedConstitution === null ? nextBase : rebaseConstitutionDraft(syncedBase, nextBase, draft);
    const replaced = buildConstitutionPatch(draft, nextDraft);
    const dropped =
      syncedConstitution === null ? null : droppedPromptEdit(syncedBase, nextBase, draft);
    setSyncedConstitution(cachedConstitution);
    setDraft(nextDraft);
    setDroppedPromptEdits((edits) => addDroppedPromptEdit(edits, dropped));
    if ("ownerScope" in replaced || "stakeholders" in replaced) {
      setGovernanceFieldsEpoch((epoch) => epoch + 1);
    }
  }

  const serverBase = constitutionDraftFrom(cachedConstitution);
  const serverRevision = cachedConstitution?.revision ?? shellRevision ?? 0;
  const isDirty = syncedConstitution !== null && isConstitutionDraftDirty(serverBase, draft);
  const promptDirty = draft.promptSnapshot !== serverBase.promptSnapshot;
  const roleChanging = isRoleSelectionChanged(serverBase, draft);
  // Until a load succeeds there is no revision to write against, so every field stays off.
  const canWrite = canEdit && cachedConstitution !== null;

  const fetchTargetKey = `${threadKey}:${shellRevision ?? "none"}`;
  const loadFallbackError = gt`Could not load the Constitution.`;
  const loading =
    open &&
    cachedConstitution === null &&
    loadError === null &&
    loadedRequestKey !== fetchTargetKey;
  // An interrupted load reports no error, but the fields are off and the user must see why.
  const shownLoadError =
    loadError ?? (open && !loading && cachedConstitution === null ? loadFallbackError : null);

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
      if (openVisit() !== visit || fetchCounterRef.current !== requestId) return;
      setLoadedRequestKey(fetchTargetKey);
      if (result._tag === "Success") {
        setLoadError(null);
      } else if (!isAtomCommandInterrupted(result)) {
        setLoadError(errorMessage(squashAtomCommandFailure(result), loadFallbackError));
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
    visit,
    openVisit,
  ]);

  const customRole = findCustomRoleDefinition(settings, draft.customRoleId) ?? null;
  const currentDefault = resolveCurrentDefaultPrompt(draft, settings);
  const renderedPrompt = roleChanging ? currentDefault : draft.promptSnapshot;
  const mainMergeGrant = grantPreview
    ? resolveMainMergeGrant(grantPreview, {
        updatedAt: cachedConstitution?.updatedAt ?? "1970-01-01T00:00:00.000Z",
        updatedBy: "preview",
      })
    : (cachedConstitution?.mainMergeGrant ?? null);
  const rendered = renderThreadConstitutionPrompt(
    {
      standingAuthority: draft.standingAuthority,
      threadRole: draft.threadRole,
      ...(draft.customRoleId === undefined ? {} : { customRoleId: draft.customRoleId }),
      ...(draft.ownerScope === null ? {} : { ownerScope: draft.ownerScope }),
      stakeholders: draft.stakeholders,
      mainMergeGrant,
      promptSnapshot: renderedPrompt,
      threadDoc: draft.threadDoc,
    },
    { customRole },
  );
  const authority = resolveEffectiveAuthority(draft.threadRole, customRole);
  const defaultChanged =
    cachedConstitution !== null && !roleChanging
      ? hasRoleDefaultPromptChanged(cachedConstitution, settings)
      : false;
  const selectedRoleDescription =
    customRole === null
      ? resolveThreadRoleDescription(draft.threadRole, m)
      : gt`Custom role ${{ name: customRole.name }}.`;

  const applySavedConstitution = (saved: ThreadConstitution) => {
    const savedDraft = constitutionDraftFrom(saved);
    // The seed check may not have run on this revision yet, so this path reports the edit too.
    const dropped = droppedPromptEdit(serverBase, savedDraft, draft);
    setDroppedPromptEdits((edits) => addDroppedPromptEdit(edits, dropped));
    setSyncedConstitution(saved);
    setDraft(savedDraft);
    setConflict(null);
    setSaveError(null);
    setLoadError(null);
    setGovernanceFieldsEpoch((epoch) => epoch + 1);
  };

  const handleReloadLatest = async () => {
    if (reloading) return;
    setReloading(true);
    const requestId = ++fetchCounterRef.current;
    const result = await getConstitution({ environmentId, input: { threadId } });
    if (openVisit() !== visit) return;
    setReloading(false);
    if (fetchCounterRef.current !== requestId) return;
    setLoadedRequestKey(fetchTargetKey);
    if (result._tag === "Success") {
      // The cache already holds the new revision. The seed check above rebases the draft onto it.
      setLoadError(null);
      setSaveError(null);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setLoadError(errorMessage(squashAtomCommandFailure(result), loadFallbackError));
    }
  };

  const handleRevert = () => {
    if (!canWrite || saving) return;
    setDraft(serverBase);
    setConflict(null);
    setSaveError(null);
    setGovernanceFieldsEpoch((epoch) => epoch + 1);
  };

  /** Returns the saved constitution, or null when the write failed or its visit is over. */
  const sendUpdate = async (patch: ThreadConstitutionInput) => {
    if (cachedConstitution === null) return null;
    setSaving(true);
    setSaveError(null);
    setConflict(null);
    const result = await updateConstitution({
      environmentId,
      input: {
        threadId,
        ...patch,
        expectedRevision: cachedConstitution.revision,
      },
    });
    if (openVisit() !== visit) return null;
    setSaving(false);
    setGrantPreview(null);
    if (result._tag === "Success") return result.value.constitution;
    if (isAtomCommandInterrupted(result)) return null;
    const error = squashAtomCommandFailure(result);
    if (isThreadConstitutionRevisionConflictError(error)) setConflict(error);
    else setSaveError(errorMessage(error, gt`Could not save the Constitution.`));
    return null;
  };

  const handleSave = async () => {
    if (!canWrite || !isDirty || saving) return;
    const saved = await sendUpdate(buildConstitutionPatch(serverBase, draft));
    if (saved !== null) applySavedConstitution(saved);
  };

  const handleGrantChange = async (mainMergeGrant: MainMergeGrantInput) => {
    if (!canWrite || saving) return;
    setGrantPreview(mainMergeGrant);
    await sendUpdate({ mainMergeGrant });
  };

  const handleSyncDefault = async () => {
    if (cachedConstitution === null) return;
    setSaveError(null);
    setConflict(null);
    const result = await syncDefault({
      environmentId,
      input: { threadId, expectedRevision: cachedConstitution.revision },
    });
    if (openVisit() !== visit) return;
    if (result._tag === "Success") {
      // The cache already holds the new revision. The seed check above rebases the draft onto it.
      setLoadError(null);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    if (isThreadConstitutionRevisionConflictError(error)) setConflict(error);
    else setSaveError(errorMessage(error, gt`Could not sync the role prompt.`));
  };

  // The drawer stays mounted after a close, so the banner would outlive the visit.
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setConflict(null);
    onOpenChange(nextOpen);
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
      if (canWrite && isDirty && !saving && !event.repeat) {
        void handleSave();
      }
    }
  };

  const budgetVariant = rendered.truncated
    ? ("error" as const)
    : rendered.overSoftLimit
      ? ("warning" as const)
      : ("outline" as const);
  const statusStrip = (
    <div className="flex flex-wrap items-center gap-1.5" data-constitution-status-strip>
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
  );
  const governanceFieldsKey = `${threadKey}:${draft.threadRole}:${governanceFieldsEpoch}`;

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetPopup
        side="right"
        size="lg"
        onKeyDown={handleKeyDown}
        className="[@media(max-width:22rem)]:w-full"
        style={nativeTitlebarHeight > 0 ? { marginTop: nativeTitlebarHeight } : undefined}
      >
        {/* A plain header keeps SheetHeader's spacing but shrinks it in short or narrow windows. */}
        <div
          className="flex flex-col gap-2 p-6 max-sm:pb-4 [@media(max-height:30rem)]:py-3 [@media(max-height:20rem)]:py-2 [@media(max-width:22rem)]:ps-3 [@media(max-width:22rem)]:pe-12"
          data-constitution-header
        >
          <SheetTitle>
            <span className="block truncate">
              <T>Constitution</T>
            </span>
          </SheetTitle>
          <SheetDescription className="[@media(max-height:30rem)]:sr-only">
            <T>
              The saved role, Instructions (THREAD.md) and rules for this thread. Saved updates
              apply on the next turn.
            </T>
          </SheetDescription>
          {cramped ? null : <div className="mt-1">{statusStrip}</div>}
        </div>

        <Separator />

        <div className="min-h-0 flex-1 overflow-hidden">
          <ScrollArea focusRing={false}>
            <div className="flex flex-col gap-4 p-6 [@media(max-height:30rem)]:py-3 [@media(max-width:22rem)]:px-3">
              {cramped ? statusStrip : null}
              {!canEdit ? (
                <Alert variant="info" size="compact">
                  <LockIcon aria-hidden />
                  <AlertTitle>
                    <T>Read-only access</T>
                  </AlertTitle>
                  <AlertDescription>
                    <T>
                      You do not have permission to edit this thread&apos;s role or Instructions
                      (THREAD.md).
                    </T>
                  </AlertDescription>
                </Alert>
              ) : null}

              {shownLoadError ? (
                <Alert variant="error" size="compact">
                  <ShieldAlertIcon aria-hidden />
                  <AlertTitle>
                    <T>Failed to load Constitution</T>
                  </AlertTitle>
                  <AlertDescription>{shownLoadError}</AlertDescription>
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
                <ConstitutionConflictAlert
                  behind={(cachedConstitution?.revision ?? -1) < conflict.actualRevision}
                  dirty={isDirty}
                  reloading={reloading}
                  onReload={() => void handleReloadLatest()}
                />
              ) : null}

              <DroppedPromptEditAlerts
                edits={droppedPromptEdits}
                settings={settings}
                onDismiss={(edit) =>
                  setDroppedPromptEdits((edits) => edits.filter((entry) => entry !== edit))
                }
              />

              {saveError ? (
                <Alert variant="error" size="compact">
                  <ShieldAlertIcon aria-hidden />
                  <AlertTitle>
                    <T>Failed to save Constitution</T>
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
                      The rendered Constitution exceeds{" "}
                      <Var>{THREAD_CONSTITUTION_HARD_MAX_BYTES}</Var> UTF-8 bytes. Deva Code
                      truncates the role prompt and Instructions (THREAD.md) before delivery. The
                      locked authority header is never truncated.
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
                      <Var>{THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES}</Var> bytes). A long
                      Constitution is split across sections.
                    </T>
                  </AlertDescription>
                </Alert>
              ) : null}

              {loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                  <Spinner />
                  <T>Loading Constitution…</T>
                </div>
              ) : (
                <>
                  <section className="flex flex-col gap-2">
                    <Label>
                      <T>Role</T>
                    </Label>
                    <ThreadRolePicker
                      value={draft.threadRole}
                      customRoleId={draft.customRoleId}
                      customRoles={settings?.threadCustomRoles}
                      onChange={(selection) =>
                        setDraft({
                          ...draft,
                          threadRole: selection.threadRole,
                          customRoleId: selection.customRoleId,
                        })
                      }
                      disabled={!canWrite || saving}
                      size="sm"
                    />
                    <p className="text-xs text-muted-foreground">{selectedRoleDescription}</p>
                    {roleChanging ? (
                      <Alert variant="info" size="compact" data-role-prompt-replacement>
                        <InfoIcon aria-hidden />
                        <AlertDescription>
                          <T>
                            Saving the new role replaces the Role prompt with the role&apos;s
                            default prompt.
                          </T>
                        </AlertDescription>
                      </Alert>
                    ) : null}
                  </section>
                  <section className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label htmlFor="thread-constitution-doc">
                        <T>Instructions (THREAD.md)</T>
                      </Label>
                      <ToggleGroup
                        aria-label={gt`Instructions (THREAD.md) view mode`}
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
                        aria-label={gt`Instructions (THREAD.md)`}
                        rows={12}
                        value={draft.threadDoc}
                        disabled={!canWrite || saving}
                        placeholder={gt`Write Markdown instructions, constraints, or conventions for this thread…`}
                        className="min-h-56 w-full resize-y [@media(max-height:30rem)]:h-40 [@media(max-height:30rem)]:min-h-32 rounded-lg border border-input bg-background px-3 py-2 font-mono text-sm leading-relaxed text-foreground outline-none placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-64 dark:bg-input/32"
                        onChange={(event) => setDraft({ ...draft, threadDoc: event.target.value })}
                      />
                    ) : (
                      <div
                        data-constitution-preview="true"
                        className="min-h-56 rounded-lg border border-border/70 bg-muted/20 p-3.5 [@media(max-height:30rem)]:min-h-32"
                      >
                        {draft.threadDoc.trim().length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            <T>No Instructions (THREAD.md) yet.</T>
                          </p>
                        ) : (
                          <ChatMarkdown
                            text={draft.threadDoc}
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

              {open && <InheritedPolicyBanner environmentId={environmentId} threadId={threadId} />}

              {!loading && (
                <>
                  <Separator />

                  <section className="flex flex-col gap-2">
                    <Label>
                      <T>Decision authority</T>
                    </Label>
                    <div className="overflow-x-auto">
                      <ToggleGroup
                        aria-label={gt`Decision authority`}
                        variant="segmented"
                        orientation={narrow ? "vertical" : "horizontal"}
                        disabled={!canWrite || saving}
                        value={[draft.standingAuthority]}
                        onValueChange={([value]) => {
                          if (
                            value === "ask-first" ||
                            value === "act-and-log" ||
                            value === "autonomous"
                          )
                            setDraft({ ...draft, standingAuthority: value });
                        }}
                      >
                        <Toggle value="ask-first">
                          <T>Ask first</T>
                        </Toggle>
                        <Toggle value="act-and-log">
                          <T>Act on routine and log</T>
                        </Toggle>
                        <Toggle value="autonomous">
                          <T>Decide within limits</T>
                        </Toggle>
                      </ToggleGroup>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {draft.standingAuthority === "ask-first" ? (
                        <T>Ask before making decisions on your behalf.</T>
                      ) : draft.standingAuthority === "act-and-log" ? (
                        <T>Handle routine work and record each choice.</T>
                      ) : (
                        <T>
                          Make decisions within the assigned scope and permissions. This never
                          grants permission to merge.
                        </T>
                      )}
                    </p>
                  </section>

                  <ThreadConstitutionAuthoritySection
                    header={rendered.authorityHeader}
                    threadRole={draft.threadRole}
                    authority={authority}
                    deny={customRole?.deny ?? []}
                    ownerScope={draft.ownerScope}
                    stakeholders={draft.stakeholders}
                  />

                  <ThreadGovernanceFields
                    key={governanceFieldsKey}
                    threadRole={draft.threadRole}
                    ownerScope={draft.ownerScope}
                    stakeholders={draft.stakeholders}
                    disabled={!canWrite || saving}
                    onOwnerScopeChange={(ownerScope) => setDraft({ ...draft, ownerScope })}
                    onStakeholdersChange={(stakeholders) => setDraft({ ...draft, stakeholders })}
                  />

                  {cachedConstitution !== null && cachedConstitution.threadRole === "owner" ? (
                    <OwnerMainMergePanel
                      key={`main-merges:${threadKey}`}
                      environmentId={environmentId}
                      ownerThreadId={threadId}
                      grant={mainMergeGrant}
                      canEditGrant={canWrite}
                      busy={saving}
                      governanceEnvironment={governanceEnvironment}
                      onGrantChange={(grant) => void handleGrantChange(grant)}
                    />
                  ) : null}

                  <Separator />

                  <ThreadConstitutionPromptSection
                    key={`role-prompt:${threadKey}`}
                    value={draft.promptSnapshot}
                    onChange={(promptSnapshot) => setDraft({ ...draft, promptSnapshot })}
                    promptRevision={cachedConstitution?.promptRevision ?? 0}
                    pendingRolePrompt={roleChanging ? currentDefault : null}
                    currentDefault={currentDefault}
                    defaultChanged={defaultChanged}
                    canEdit={canWrite}
                    canSync={canSync && cachedConstitution !== null}
                    syncBlocked={promptDirty}
                    busy={saving}
                    onSync={handleSyncDefault}
                  />
                </>
              )}

              {open && (
                <>
                  <Separator />
                  {/* At minimum width a single child action needs both gutters. */}
                  <div className="min-w-0 [&_.justify-end]:flex-wrap [@media(max-width:14rem)]:[&_.justify-end]:-mx-3">
                    <HierarchyPolicyEditor
                      key={threadKey}
                      environmentId={environmentId}
                      target={{ kind: "thread", threadId }}
                    />
                  </div>
                </>
              )}
            </div>
          </ScrollArea>
        </div>

        <Separator />

        <div
          data-slot="sheet-footer"
          className="flex flex-wrap items-center justify-between gap-2 px-6 py-4 [@media(max-height:30rem)]:py-2 [@media(max-width:22rem)]:px-3"
        >
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={reloading || saving}
            onClick={() => void handleReloadLatest()}
          >
            <RefreshCwIcon aria-hidden />
            <span className="[@media(max-width:22rem)]:sr-only">
              <T>Reload</T>
            </span>
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!canWrite || !isDirty || saving}
              onClick={handleRevert}
            >
              <RotateCcwIcon aria-hidden />
              <span className="[@media(max-width:22rem)]:sr-only">
                <T>Revert</T>
              </span>
            </Button>
            <Button
              size="sm"
              variant="default"
              disabled={!canWrite || !isDirty || saving}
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
