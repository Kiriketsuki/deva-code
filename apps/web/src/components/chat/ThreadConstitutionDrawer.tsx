import { HierarchyPolicyEditor, InheritedPolicyBanner } from "../HierarchyPolicyEditor";
import {
  renderThreadConstitutionPrompt,
  resolveEffectiveAuthority,
  resolveMainMergeGrant,
  roleDefaultSettlePolicy,
  THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
  THREAD_CONSTITUTION_HARD_MAX_BYTES,
  THREAD_CONSTITUTION_SOFT_WARN_BYTES,
  type EnvironmentId,
  type MainMergeGrantInput,
  type ThreadConstitutionRevisionConflictError,
  type ThreadId,
  type ThreadSettlePolicy,
} from "@deva/contracts";
import {
  resolveOwnerCustomRoleMergeStatus,
  resolveServerPresetSupport,
  selectFreshCachedConstitution,
} from "@deva/client-runtime/state/merge-rules";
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
import { useQuietThreadShell } from "~/state/entities";
import { serverEnvironment as defaultServerEnvironment } from "~/state/server";
import {
  threadConstitutionEnvironment,
  type ThreadConstitutionFocusSection,
} from "~/state/threadConstitution";
import { threadGovernanceEnvironment } from "~/state/threadGovernance";
import { threadEnvironment as defaultThreadEnvironment } from "~/state/threads";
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
  trackConstitutionDrawer,
  trackOpenConstitutionDrawer,
  updateKeptConstitution,
  type ConstitutionWrite,
} from "./constitutionWriteNotice";
import { KeptValueAlerts, SaveUnconfirmedAlert } from "./KeptConstitutionAlerts";
import {
  beginConstitutionSave,
  dismissDroppedPrompt,
  dismissKeptValue,
  draftOf,
  editConstitutionDraft,
  holdsConstitutionEdit,
  isEditKept,
  keepRefusedEdit,
  keptConstitutionAtom,
  listKeptValues,
  newestFailure,
  nextSentEditId,
  reconcileConstitution,
  revertConstitutionDraft,
  setRefusedFailure,
  settleSavedEdit,
  takeWaitingEdits,
  type KeptConstitution,
  type SaveFailure,
  type SentConstitutionEdit,
} from "@deva/client-runtime/state/kept-constitution-edits";
import { OwnerMainMergePanel } from "./OwnerMainMergePanel";
import { ThreadConstitutionAuthoritySection } from "./ThreadConstitutionAuthoritySection";
import {
  isThreadConstitutionRevisionConflictError,
  buildConstitutionPatch,
  constitutionDraftFrom,
  isConstitutionDraftDirty,
  type ConstitutionDraft,
} from "@deva/client-runtime/state/thread-constitution";
import {
  ConstitutionConflictAlert,
  DroppedPromptEditAlerts,
} from "./ThreadConstitutionDraftAlerts";
import { ThreadConstitutionPromptSection } from "./ThreadConstitutionPromptSection";
import { ThreadGovernanceFields } from "./ThreadGovernanceFields";
import { RolePromptQuestion, type RolePicker } from "./RolePicker";
import { ThreadConstitutionRoleSection } from "./ThreadConstitutionRoleSection";
import { TuneWithAgent } from "./TuneWithAgent";

export interface ThreadConstitutionDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The role choice of the thread. It has its own write, so it is no part of the draft. */
  readonly role: RolePicker;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly workspaceCwd?: string | undefined;
  /** Revision from the thread shell summary, used to refresh when updated externally (e.g. MCP). */
  readonly shellRevision?: number | undefined;
  /** Optional runtime override for isolated tests; defaults to the app singleton. */
  readonly constitutionEnvironment?: typeof threadConstitutionEnvironment | undefined;
  readonly governanceEnvironment?: typeof threadGovernanceEnvironment | undefined;
  readonly serverEnvironment?:
    | Pick<typeof defaultServerEnvironment, "settingsValueAtom" | "configValueAtom">
    | undefined;
  readonly settlePolicyCommand?: typeof defaultThreadEnvironment.setSettlePolicy | undefined;
  /** Optional settings override for isolated tests; defaults to the environment's settings. */
  readonly roleSettings?: ThreadRoleSettings | undefined;
  /** Optional machine pause override for isolated tests. */
  readonly machinePaused?: boolean | undefined;
  /** Optional section to scroll into view when opened from Merge rules. */
  readonly focusSection?: ThreadConstitutionFocusSection | undefined;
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
  if (isAtomCommandOutcomeUnknown(result)) return { kind: "pending" };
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
  role,
  onOpenThread,
  workspaceCwd,
  shellRevision,
  constitutionEnvironment = threadConstitutionEnvironment,
  governanceEnvironment = threadGovernanceEnvironment,
  serverEnvironment = defaultServerEnvironment,
  settlePolicyCommand = defaultThreadEnvironment.setSettlePolicy,
  roleSettings,
  machinePaused,
  focusSection,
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
  const threadShell = useQuietThreadShell(threadRef);
  const shellSummary = threadShell?.constitutionSummary;
  const effectiveSummary =
    shellSummary ?? (shellRevision !== undefined ? { revision: shellRevision } : undefined);
  const freshSavedConstitution = selectFreshCachedConstitution(
    cachedConstitution,
    effectiveSummary,
  );
  const staleWithoutSummary =
    cachedConstitution !== null && freshSavedConstitution === null && shellSummary === undefined;
  const environmentSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const environmentConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings: ThreadRoleSettings | null = roleSettings ?? environmentSettings;
  const mergeSettingsLoading =
    staleWithoutSummary ||
    (roleSettings === undefined && environmentSettings === null && machinePaused === undefined);
  const effectiveMachinePaused =
    machinePaused ?? environmentSettings?.governanceMainAutoMergePaused ?? false;
  const savedCustomRoleStatus = resolveOwnerCustomRoleMergeStatus(
    freshSavedConstitution !== null
      ? freshSavedConstitution.customRoleId
      : shellSummary?.customRoleId,
    settings?.threadCustomRoles,
  );
  // The server refuses each change on a helper thread, so it cannot get other rights.
  const isHelper = shellSummary?.tunesThreadId !== undefined;
  const permitted = useAtomValue(constitutionEnvironment.update.permissionAtom(environmentId));
  const canEdit = permitted && !isHelper;
  const canSync = useAtomValue(constitutionEnvironment.syncDefault.permissionAtom(environmentId));
  const supportsSettlePolicy =
    environmentConfig?.environment.capabilities.threadSettlePolicy === true;
  const canEditSettlePolicy = canEdit;
  const savedSettlePolicy: ThreadSettlePolicy =
    threadShell?.settlePolicy ??
    (threadShell?.autoSettleDisabledAt == null ? "inherit" : "explicit");
  const roleSettlePolicy = roleDefaultSettlePolicy(
    threadShell?.hierarchyRole ??
      (cachedConstitution?.threadRole === "owner" || cachedConstitution?.threadRole === "orch"
        ? cachedConstitution.threadRole
        : undefined),
  );
  const setSettlePolicy = useAtomCommand(settlePolicyCommand, { reportFailure: false });
  const settlePolicyRef = useRef<HTMLElement>(null);
  const [savingSettlePolicy, setSavingSettlePolicy] = useState(false);
  const [pendingSettlePolicy, setPendingSettlePolicy] = useState<{
    readonly threadKey: string;
    readonly policy: ThreadSettlePolicy;
  } | null>(null);
  const [settlePolicyError, setSettlePolicyError] = useState<{
    readonly threadKey: string;
    readonly message: string;
  } | null>(null);
  const activePendingSettlePolicy =
    pendingSettlePolicy !== null && pendingSettlePolicy.threadKey === threadKey
      ? pendingSettlePolicy.policy
      : null;
  if (activePendingSettlePolicy !== null && activePendingSettlePolicy === savedSettlePolicy) {
    setPendingSettlePolicy(null);
  }
  const settlePolicy = activePendingSettlePolicy ?? savedSettlePolicy;
  const activeSettlePolicyError =
    settlePolicyError !== null && settlePolicyError.threadKey === threadKey
      ? settlePolicyError.message
      : null;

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
  const stored = useAtomValue(keptConstitutionAtom(threadKey));
  const [editorMode, setEditorMode] = useState<"write" | "preview">("write");
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [writing, setSaving] = useState(false);
  const saving = writing || role.saving;
  const [reloading, setReloading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ThreadConstitutionRevisionConflictError | null>(null);
  const [grantPreview, setGrantPreview] = useState<MainMergeGrantInput | null>(null);
  // A close or a reload can end the alert of a failure while its edit stays in the draft.
  const [hiddenFailureId, setHiddenFailureId] = useState<number | null>(null);
  // The scope and Stakeholder inputs keep their own text. This counter remounts them when
  // something other than typing replaces the draft value.
  const [governanceFieldsEpoch, setGovernanceFieldsEpoch] = useState(0);

  const fetchCounterRef = useRef(0);

  const serverBase = constitutionDraftFrom(cachedConstitution);
  // Until a load succeeds there is no revision to write against, so every field stays off.
  const canWrite = canEdit && cachedConstitution !== null;

  // An open drawer takes the refused edits that wait into the draft. Both steps give the same
  // result for each drawer of the thread, so two drawers never write against each other.
  const followServer = (state: KeptConstitution) => {
    if (cachedConstitution === null) return state;
    const current = reconcileConstitution(state, serverBase);
    return open && canWrite ? takeWaitingEdits(current, serverBase) : current;
  };
  const kept = followServer(stored);
  const draft = cachedConstitution === null ? serverBase : draftOf(kept, serverBase);

  const [shownScope, setShownScope] = useState({
    ownerScope: draft.ownerScope,
    stakeholders: draft.stakeholders,
  });
  const { ownerScope, stakeholders } = draft;
  if (visit.threadKey !== threadKey) {
    setVisit({ threadKey });
    setEditorMode("write");
    setLoadError(null);
    setSaving(false);
    setReloading(false);
    setGrantPreview(null);
    setSaveError(null);
    setConflict(null);
    setHiddenFailureId(null);
    setLoadedRequestKey(null);
  }
  if (
    JSON.stringify([shownScope.ownerScope, shownScope.stakeholders]) !==
    JSON.stringify([ownerScope, stakeholders])
  ) {
    setShownScope({ ownerScope, stakeholders });
    setGovernanceFieldsEpoch((epoch) => epoch + 1);
  }

  const serverRevision = cachedConstitution?.revision ?? shellRevision ?? 0;
  const isDirty = isConstitutionDraftDirty(serverBase, draft);
  const promptDirty = draft.promptSnapshot !== serverBase.promptSnapshot;
  const refused = newestFailure(kept);
  const failure = refused !== null && refused.id !== hiddenFailureId ? refused.failure : null;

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

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- counts the drawers of the thread, because the page store holds the draft until the last one is gone
  useLayoutEffect(() => trackConstitutionDrawer(registry, threadKey), [registry, threadKey]);

  const updateKept = (change: (state: KeptConstitution) => KeptConstitution) =>
    updateKeptConstitution(registry, threadKey, change);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- moves the page store of the draft onto the latest revision
  useLayoutEffect(() => {
    if (kept !== stored) updateKept(followServer);
  });

  const readCached = () => registry.get(constitutionEnvironment.cachedAtom(threadRef));

  /** For code outside a render. The page can forget the revision while no drawer is open. */
  const reconcileLatest = (state: KeptConstitution) => {
    const latest = readCached();
    return latest === null ? state : reconcileConstitution(state, constitutionDraftFrom(latest));
  };

  /** A Save on its way shows no alert yet. Its refusal keeps the id, so that id stays visible. */
  const hideFailure = () => {
    if (refused !== null && refused.failure.kind !== "pending") setHiddenFailureId(refused.id);
  };

  const clearWriteAlerts = () => {
    setSaveError(null);
    setConflict(null);
    hideFailure();
  };

  const customRole = findCustomRoleDefinition(settings, draft.customRoleId) ?? null;
  const currentDefault = resolveCurrentDefaultPrompt(draft, settings);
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
      promptSnapshot: draft.promptSnapshot,
      threadDoc: draft.threadDoc,
    },
    { customRole },
  );
  const authority = resolveEffectiveAuthority(draft.threadRole, customRole);
  const defaultChanged =
    cachedConstitution !== null && hasRoleDefaultPromptChanged(cachedConstitution, settings);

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
      // The cache already holds the new revision, and the draft follows it.
      setLoadError(null);
      setSaveError(null);
      if (failure !== null && failure.kind !== "conflict") hideFailure();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setLoadError(errorMessage(squashAtomCommandFailure(result), loadFallbackError));
    }
  };

  const handleRevert = () => {
    if (!canWrite || saving || shownVisitRef.current !== visit) return;
    updateKept(revertConstitutionDraft);
    clearWriteAlerts();
    setGovernanceFieldsEpoch((epoch) => epoch + 1);
  };

  const editDraft = (change: Partial<ConstitutionDraft>) => {
    if (shownVisitRef.current !== visit) return;
    if (change.ownerScope !== undefined || change.stakeholders !== undefined) {
      setShownScope({ ownerScope, stakeholders, ...change });
    }
    // The cache can hold a newer revision than this render.
    const base = constitutionDraftFrom(readCached() ?? cachedConstitution);
    updateKept((state) => editConstitutionDraft(state, base, change));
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
      // Another reader can bring a revision that holds the edit. No open drawer follows it here.
      watch: () =>
        registry.subscribe(constitutionEnvironment.cachedAtom(threadRef), () =>
          updateKept(reconcileLatest),
        ),
    });

  const readLatest = () =>
    getConstitution(
      { environmentId, input: { threadId } },
      { signal: AbortSignal.timeout(SAVE_CHECK_TIMEOUT_MS) },
    );

  /** Reads the latest revision after a lost reply. Null when it does not hold the edit. */
  const readSavedEdit = async (edit: SentConstitutionEdit) => {
    await readLatest();
    const latest = readCached();
    return latest !== null && holdsConstitutionEdit(constitutionDraftFrom(latest), edit)
      ? latest
      : null;
  };

  const handleSave = async () => {
    if (cachedConstitution === null || !canWrite || !isDirty || saving) return;
    if (shownVisitRef.current !== visit) return;
    const edit = { id: nextSentEditId(), base: serverBase, draft };
    updateKept((state) => beginConstitutionSave(state, edit));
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
    // The user can come back and save again during the read below, so the edit is kept before it.
    if (failure !== null) {
      updateKept((state) => reconcileLatest(keepRefusedEdit(state, { ...edit, failure })));
    }
    const saved =
      result._tag === "Success"
        ? result.value.constitution
        : failure?.kind === "pending"
          ? await readSavedEdit(edit)
          : null;
    if (openVisit() === visit) {
      setSaving(false);
      setGrantPreview(null);
      if (saved !== null) {
        setLoadError(null);
        setGovernanceFieldsEpoch((epoch) => epoch + 1);
      }
    }
    if (saved !== null) {
      updateKept((state) => settleSavedEdit(state, edit, constitutionDraftFrom(saved)));
      return;
    }
    if (failure === null) return;
    if (failure.kind === "pending") {
      updateKept((state) => setRefusedFailure(state, edit.id, { kind: "unknown" }));
    }
    if (failure.kind === "conflict" && !isConstitutionDrawerOpen(registry, threadKey)) {
      // The revision that won can hold the edit. The next visit also starts from it.
      await readLatest();
      updateKept(reconcileLatest);
    }
    if (isConstitutionDrawerOpen(registry, threadKey)) return;
    if (isEditKept(registry.get(keptConstitutionAtom(threadKey)), edit.id)) {
      notifyFailedWrite("save", failure.kind === "pending");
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
    // The cache already holds the new revision, and the draft follows it.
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

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- scrolls Settle policy into view when opened from the thread menu
  useEffect(() => {
    if (!open || loading || focusSection !== "settle-policy" || !supportsSettlePolicy) return;
    settlePolicyRef.current?.scrollIntoView({ block: "start" });
  }, [open, loading, focusSection, supportsSettlePolicy]);

  const handleSettlePolicyChange = async (nextPolicy: ThreadSettlePolicy) => {
    if (!canEditSettlePolicy || savingSettlePolicy) return;
    const targetKey = threadKey;
    setSavingSettlePolicy(true);
    setSettlePolicyError(null);
    const result = await setSettlePolicy({
      environmentId,
      input: { threadId, settlePolicy: nextPolicy },
    });
    setSavingSettlePolicy(false);
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success") {
      setPendingSettlePolicy({ threadKey: targetKey, policy: nextPolicy });
      return;
    }
    setSettlePolicyError({
      threadKey: targetKey,
      message: errorMessage(
        squashAtomCommandFailure(result),
        gt`Failed to update the settle policy.`,
      ),
    });
  };

  // The drawer stays mounted after a close, so the banner would outlive the visit.
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setConflict(null);
      if (failure?.kind === "conflict") setHiddenFailureId(refused?.id ?? null);
    }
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

  const shownConflict = conflict ?? (failure?.kind === "conflict" ? failure.error : null);
  const shownSaveError = saveError ?? (failure?.kind === "error" ? failure.message : null);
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
                    {isHelper ? (
                      <T>
                        This thread helps with the Constitution of another thread. Nobody can change
                        its own Constitution.
                      </T>
                    ) : (
                      <T>
                        You do not have permission to edit this thread&apos;s role or Instructions
                        (THREAD.md).
                      </T>
                    )}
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

              {shownConflict ? (
                <ConstitutionConflictAlert
                  behind={(cachedConstitution?.revision ?? -1) < shownConflict.actualRevision}
                  dirty={isDirty}
                  reloading={reloading}
                  onReload={() => void handleReloadLatest()}
                />
              ) : null}

              <DroppedPromptEditAlerts
                edits={kept.droppedPrompts}
                settings={settings}
                onDismiss={(edit) => updateKept((state) => dismissDroppedPrompt(state, edit))}
              />

              <KeptValueAlerts
                values={keptValues}
                fieldsOff={fieldsOff}
                settings={settings}
                onDismiss={(value) => updateKept((state) => dismissKeptValue(state, value))}
              />

              {failure?.kind === "unknown" && isDirty ? <SaveUnconfirmedAlert /> : null}

              {shownSaveError ? (
                <Alert variant="error" size="compact">
                  <ShieldAlertIcon aria-hidden />
                  <AlertTitle>
                    <T>Failed to save Constitution</T>
                  </AlertTitle>
                  <AlertDescription>{shownSaveError}</AlertDescription>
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
                  <ThreadConstitutionRoleSection
                    environmentId={environmentId}
                    picker={role}
                    draft={draft}
                    canEdit={canEdit}
                    busy={!canWrite || saving}
                    tune={
                      <TuneWithAgent
                        key={threadKey}
                        {...threadRef}
                        constitutionEnvironment={constitutionEnvironment}
                        serverEnvironment={serverEnvironment}
                        onOpenHelper={(helperId) => {
                          if (shownVisitRef.current !== visit) return;
                          handleOpenChange(false);
                          onOpenThread(helperId);
                        }}
                      />
                    }
                  />
                  <Separator />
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
                          allows merges.
                        </T>
                      )}
                    </p>
                  </section>

                  {supportsSettlePolicy ? (
                    <section
                      ref={settlePolicyRef}
                      className="flex flex-col gap-2"
                      aria-label={gt`Settle policy`}
                      data-constitution-settle-policy
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Label>
                          <T>Settle policy</T>
                        </Label>
                        {canEditSettlePolicy ? (
                          <span className="text-xs text-muted-foreground">
                            <T>Saves immediately</T>
                          </span>
                        ) : null}
                      </div>
                      <div className="overflow-x-auto">
                        <ToggleGroup
                          aria-label={gt`Settle policy`}
                          variant="segmented"
                          orientation={narrow ? "vertical" : "horizontal"}
                          disabled={!canEditSettlePolicy || savingSettlePolicy}
                          value={[settlePolicy]}
                          onValueChange={([value]) => {
                            if (
                              value === "inherit" ||
                              value === "immune" ||
                              value === "explicit" ||
                              value === "auto"
                            ) {
                              if (value !== settlePolicy) void handleSettlePolicyChange(value);
                            }
                          }}
                        >
                          <Toggle value="inherit">
                            <T>Inherit from role</T>
                          </Toggle>
                          <Toggle value="immune">
                            <T context="thread settle policy">Immune</T>
                          </Toggle>
                          <Toggle value="explicit">
                            <T context="thread settle policy">Explicit only</T>
                          </Toggle>
                          <Toggle value="auto">
                            <T context="thread settle policy">Auto</T>
                          </Toggle>
                        </ToggleGroup>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {settlePolicy === "inherit" ? (
                          roleSettlePolicy === "immune" ? (
                            <T>
                              Inherits Immune from this role. Stays open after merges and
                              inactivity. Agents cannot settle it.
                            </T>
                          ) : roleSettlePolicy === "explicit" ? (
                            <T>
                              Inherits Explicit only from this role. Settles only when someone
                              settles it.
                            </T>
                          ) : (
                            <T>Inherits Auto from this role. Follows the auto-settle settings.</T>
                          )
                        ) : settlePolicy === "immune" ? (
                          <T>Stays open after merges and inactivity. Agents cannot settle it.</T>
                        ) : settlePolicy === "explicit" ? (
                          <T>Settles only when someone settles it.</T>
                        ) : (
                          <T>Follows the auto-settle settings.</T>
                        )}
                      </p>
                      {activeSettlePolicyError !== null ? (
                        <p className="text-xs text-destructive-foreground">
                          {activeSettlePolicyError}
                        </p>
                      ) : null}
                    </section>
                  ) : null}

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
                      {...(freshSavedConstitution !== null
                        ? { savedGrant: freshSavedConstitution.mainMergeGrant }
                        : shellSummary !== undefined
                          ? {
                              savedPreset: shellSummary.mainMergePreset ?? null,
                              serverPresetSupport: resolveServerPresetSupport(
                                environmentConfig?.environment,
                              ),
                            }
                          : { savedGrant: null })}
                      machinePaused={effectiveMachinePaused}
                      settingsLoading={mergeSettingsLoading}
                      customRoleDeniedMerge={savedCustomRoleStatus.customRoleDeniedMerge}
                      customRoleMissing={savedCustomRoleStatus.customRoleMissing}
                      focusOnMount={focusSection === "main-merges"}
                      onOpenMergeRules={() => {
                        handleOpenChange(false);
                        void navigate({
                          to: "/settings/threads",
                          hash: "governance",
                          search: { machine: environmentId },
                        });
                      }}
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
                    previousDefaultPrompt={
                      draft.threadRole === serverBase.threadRole &&
                      draft.customRoleId === serverBase.customRoleId
                        ? cachedConstitution?.previousDefaultPrompt
                        : undefined
                    }
                    currentDefault={currentDefault}
                    defaultChanged={defaultChanged}
                    canEdit={canWrite}
                    canSync={canSync && !isHelper && cachedConstitution !== null}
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
              {writing ? <T>Saving…</T> : <T context="verb, saves constitution changes">Save</T>}
            </Button>
          </div>
        </div>
        <RolePromptQuestion picker={role} />
      </SheetPopup>
    </Sheet>
  );
}
