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
  type ThreadConstitutionRevisionConflictError,
  type ThreadId,
} from "@deva/contracts";
import { scopedThreadKey, scopeThreadRef } from "@deva/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import {
  findCustomRoleDefinition,
  hasRoleDefaultPromptChanged,
  resolveCurrentDefaultPrompt,
  type ThreadRoleSettings,
} from "@deva/client-runtime/state/thread-governance";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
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
  useLayoutEffect,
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
import { buildThreadRouteParams } from "~/threadRoutes";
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
import {
  isConstitutionDrawerOpen,
  showConstitutionWriteNotice,
  trackOpenConstitutionDrawer,
  type ConstitutionWrite,
} from "./constitutionWriteNotice";
import { KeptValueAlerts, SaveUnconfirmedAlert } from "./KeptConstitutionAlerts";
import {
  dismissDroppedPrompt,
  dismissKeptValue,
  followRefusedDraft,
  forgetKeptEdit,
  holdsConstitutionEdit,
  isSameConstitutionField,
  keepRefusedEdit,
  keptConstitutionAtom,
  listKeptValues,
  nextKeptEditId,
  restoreKeptEdits,
  settleSavedEdit,
  withConstitutionField,
  type KeptConstitution,
  type KeptConstitutionEdit,
  type KeptConstitutionValue,
  type SaveFailure,
} from "./keptConstitutionEdits";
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
  droppedPromptEditKey,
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

/** The user waits for this read after a lost reply, so a dead connection must not hold it. */
const SAVE_CHECK_TIMEOUT_MS = 5_000;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function saveFailure(
  result: AtomCommandResult<unknown, unknown>,
  fallback: string,
): SaveFailure | null {
  if (result._tag === "Success") return null;
  if (isAtomCommandOutcomeUnknown(result)) return { kind: "unknown" };
  const error = squashAtomCommandFailure(result);
  return isThreadConstitutionRevisionConflictError(error)
    ? { kind: "conflict", error }
    : { kind: "error", message: errorMessage(error, fallback) };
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
  const threadKey = scopedThreadKey(threadRef);
  const navigate = useNavigate();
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
  // The visit while its drawer is open and in the page. A closing sheet still runs the handlers of
  // its last open render, so each handler that edits or writes checks this first.
  const shownVisitRef = useRef<typeof visit | null>(null);
  const keptAtom = keptConstitutionAtom(threadKey);
  const kept = useAtomValue(keptAtom);
  /** The last Save of this visit, or a kept edit in the draft, that did not succeed. */
  const [refused, setRefused] = useState<Pick<KeptConstitutionEdit, "id" | "failure"> | null>(null);
  const [saveUnconfirmed, setSaveUnconfirmed] = useState(false);
  /** What a restore made of the page store. The layout effect below writes it back. */
  const [restoration, setRestoration] = useState<{
    readonly from: KeptConstitution;
    readonly kept: KeptConstitution;
  } | null>(null);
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

  const clearWriteAlerts = () => {
    setSaveError(null);
    setConflict(null);
    setSaveUnconfirmed(false);
  };

  const showSaveFailure = (failure: SaveFailure) => {
    setConflict(failure.kind === "conflict" ? failure.error : null);
    setSaveError(failure.kind === "error" ? failure.message : null);
    setSaveUnconfirmed(failure.kind === "unknown");
  };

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
    setRefused(null);
    setSaveUnconfirmed(false);
    setRestoration(null);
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
    // The new revision holds the unconfirmed edit, so that Save went through after all.
    if (saveUnconfirmed && !isConstitutionDraftDirty(nextBase, nextDraft)) {
      setSaveUnconfirmed(false);
      setRefused(null);
    }
    if ("ownerScope" in replaced || "stakeholders" in replaced) {
      setGovernanceFieldsEpoch((epoch) => epoch + 1);
    }
  } else if (
    open &&
    canEdit &&
    cachedConstitution !== null &&
    !saving &&
    kept !== restoration?.from &&
    kept.edits.some((edit) => edit.id !== refused?.id)
  ) {
    const restored = restoreKeptEdits(kept, constitutionDraftFrom(cachedConstitution), draft);
    const replaced = buildConstitutionPatch(draft, restored.draft);
    setRestoration({ from: kept, kept: restored.kept });
    setDraft(restored.draft);
    if ("ownerScope" in replaced || "stakeholders" in replaced) {
      setGovernanceFieldsEpoch((epoch) => epoch + 1);
    }
    setRefused(restored.edit);
    if (restored.edit !== null) showSaveFailure(restored.edit.failure);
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

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- tells code outside React which visit has an open drawer
  useLayoutEffect(() => {
    if (!open) return;
    shownVisitRef.current = visit;
    const stopTracking = trackOpenConstitutionDrawer(registry, threadKey);
    return () => {
      shownVisitRef.current = null;
      stopTracking();
    };
  }, [open, registry, shownVisitRef, threadKey, visit]);

  // The store of refused edits changes before the paint, so no key falls between the two.
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- writes the restored or edited draft to the page store that outlives this drawer
  useLayoutEffect(() => {
    if (restoration !== null && kept === restoration.from) {
      registry.set(keptAtom, restoration.kept);
      return;
    }
    if (refused === null || cachedConstitution === null) return;
    const edit = { ...refused, base: constitutionDraftFrom(cachedConstitution), draft };
    const followed = followRefusedDraft(kept, edit, droppedPromptEdits);
    if (followed !== kept) registry.set(keptAtom, followed);
  });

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
    clearWriteAlerts();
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
      setSaveUnconfirmed(false);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setLoadError(errorMessage(squashAtomCommandFailure(result), loadFallbackError));
    }
  };

  const handleRevert = () => {
    if (!canWrite || saving || shownVisitRef.current !== visit) return;
    if (refused !== null) registry.update(keptAtom, (kept) => forgetKeptEdit(kept, refused.id));
    setRefused(null);
    setDraft(serverBase);
    clearWriteAlerts();
    setGovernanceFieldsEpoch((epoch) => epoch + 1);
  };

  const editDraft = (change: Partial<ConstitutionDraft>) => {
    if (shownVisitRef.current === visit) setDraft({ ...draft, ...change });
  };

  /** Reports a write whose visit no longer has an open drawer. */
  const notifyFailedWrite = (write: ConstitutionWrite, unknown: boolean) =>
    showConstitutionWriteNotice({
      write,
      unknown,
      threadRef,
      registry,
      m,
      openThread: () =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        }),
    });

  /** Reads the latest revision after a lost reply. Null when it does not hold the edit. */
  const readSavedEdit = async (edit: Pick<KeptConstitutionEdit, "base" | "draft">) => {
    await getConstitution(
      { environmentId, input: { threadId } },
      { signal: AbortSignal.timeout(SAVE_CHECK_TIMEOUT_MS) },
    );
    const latest = registry.get(constitutionEnvironment.cachedAtom(threadRef));
    return latest !== null && holdsConstitutionEdit(constitutionDraftFrom(latest), edit)
      ? latest
      : null;
  };

  const handleSave = async () => {
    if (cachedConstitution === null || !canWrite || !isDirty || saving) return;
    if (shownVisitRef.current !== visit) return;
    const edit = { id: nextKeptEditId(), base: serverBase, draft };
    if (refused !== null) registry.update(keptAtom, (kept) => forgetKeptEdit(kept, refused.id));
    setRefused(null);
    setSaving(true);
    clearWriteAlerts();
    const result = await updateConstitution({
      environmentId,
      input: {
        threadId,
        ...buildConstitutionPatch(edit.base, edit.draft),
        expectedRevision: cachedConstitution.revision,
      },
    });
    const failure = saveFailure(result, gt`Could not save the Constitution.`);
    const keep = (failure: SaveFailure) =>
      registry.update(keptAtom, (kept) => keepRefusedEdit(kept, { ...edit, failure }));
    // The user can come back and save again during the check below, so the edit is kept before it.
    const keptEarly = failure !== null && shownVisitRef.current !== visit;
    if (keptEarly) keep(failure);
    const saved =
      result._tag === "Success"
        ? result.value.constitution
        : failure?.kind === "unknown"
          ? await readSavedEdit(edit)
          : null;
    if (openVisit() === visit) {
      setSaving(false);
      setGrantPreview(null);
    }
    if (saved !== null) {
      registry.update(keptAtom, (kept) => settleSavedEdit(kept, edit));
      if (openVisit() === visit) applySavedConstitution(saved);
      return;
    }
    if (failure === null) return;
    if (shownVisitRef.current === visit) {
      // From here on the layout effect above keeps the draft.
      if (!keptEarly) {
        setRefused({ id: edit.id, failure });
        showSaveFailure(failure);
      }
      return;
    }
    if (!keptEarly) keep(failure);
    // The next visit then starts from the revision that won.
    if (failure.kind === "conflict") void getConstitution({ environmentId, input: { threadId } });
    const waits = registry.get(keptAtom).edits.some(({ id }) => id === edit.id);
    if (waits && !isConstitutionDrawerOpen(registry, threadKey)) {
      notifyFailedWrite("save", failure.kind === "unknown");
    }
  };

  const handleGrantChange = async (mainMergeGrant: MainMergeGrantInput) => {
    if (cachedConstitution === null || !canWrite || saving) return;
    if (shownVisitRef.current !== visit) return;
    setGrantPreview(mainMergeGrant);
    setSaving(true);
    clearWriteAlerts();
    const result = await updateConstitution({
      environmentId,
      input: { threadId, mainMergeGrant, expectedRevision: cachedConstitution.revision },
    });
    if (openVisit() === visit) {
      setSaving(false);
      setGrantPreview(null);
    }
    showWriteResult("merge-setting", result, gt`Could not save the Constitution.`);
  };

  const handleSyncDefault = async () => {
    if (cachedConstitution === null || shownVisitRef.current !== visit) return;
    clearWriteAlerts();
    const result = await syncDefault({
      environmentId,
      input: { threadId, expectedRevision: cachedConstitution.revision },
    });
    // The cache already holds the new revision. The seed check above rebases the draft onto it.
    if (result._tag === "Success" && openVisit() === visit) setLoadError(null);
    showWriteResult("role-prompt-sync", result, gt`Could not sync the role prompt.`);
  };

  /** Reports a failed write that has no text to keep. A closed drawer also shows it when it opens. */
  const showWriteResult = (
    write: ConstitutionWrite,
    result: AtomCommandResult<unknown, unknown>,
    fallback: string,
  ) => {
    if (result._tag === "Success") return;
    if (shownVisitRef.current !== visit) {
      notifyFailedWrite(write, isAtomCommandOutcomeUnknown(result));
    }
    if (openVisit() !== visit || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    if (isThreadConstitutionRevisionConflictError(error)) setConflict(error);
    else setSaveError(errorMessage(error, fallback));
  };

  const handleDismissValue = (value: KeptConstitutionValue) => {
    registry.update(keptAtom, (kept) => dismissKeptValue(kept, value));
    // A field that is off can hold the dismissed value, and the draft would keep it again.
    if (!canWrite && isSameConstitutionField(value.field, draft, value.draft)) {
      setDraft(withConstitutionField(value.field, serverBase, draft));
    }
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

  const fieldsOff = !canWrite && !loading;
  const keptValues = fieldsOff
    ? listKeptValues(kept, cachedConstitution === null ? null : serverBase)
    : kept.values;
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
        inert={!open}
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
                edits={droppedPromptEdits.reduce(addDroppedPromptEdit, kept.droppedPrompts)}
                settings={settings}
                onDismiss={(edit) => {
                  const key = droppedPromptEditKey(edit);
                  registry.update(keptAtom, (kept) => dismissDroppedPrompt(kept, edit));
                  setDroppedPromptEdits((edits) =>
                    edits.filter((entry) => droppedPromptEditKey(entry) !== key),
                  );
                }}
              />

              <KeptValueAlerts
                values={keptValues}
                fieldsOff={fieldsOff}
                settings={settings}
                onDismiss={handleDismissValue}
              />

              {saveUnconfirmed && isDirty ? <SaveUnconfirmedAlert /> : null}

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
                        editDraft({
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
                        onChange={(event) => editDraft({ threadDoc: event.target.value })}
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
                            editDraft({ standingAuthority: value });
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
                    onOwnerScopeChange={(ownerScope) => editDraft({ ownerScope })}
                    onStakeholdersChange={(stakeholders) => editDraft({ stakeholders })}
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
                    onChange={(promptSnapshot) => editDraft({ promptSnapshot })}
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
