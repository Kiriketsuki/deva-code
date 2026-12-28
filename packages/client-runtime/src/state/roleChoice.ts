import type {
  EnvironmentTemplate,
  ScopedThreadRef,
  ThreadConstitution,
  ThreadToolOverrides,
} from "@deva/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { msg } from "gt-i18n";

import { scopedThreadKey } from "../environment/index.ts";
import {
  constitutionRole,
  createRoleWriter,
  hasEditedPrompt,
  type ConstitutionRole,
} from "./constitutionRole.ts";
import {
  draftOf,
  editConstitutionDraft,
  keepDroppedPrompt,
  keptConstitutionAtom,
  type KeptConstitution,
} from "./keptConstitutionEdits.ts";
import { threadRuntimeCanArchive, type EnvironmentThreadShell } from "./models.ts";
import type { DroppedPromptEdit } from "./rebaseConstitutionDraft.ts";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "./runtime.ts";
import {
  constitutionDraftFrom,
  isThreadConstitutionRevisionConflictError,
  type createThreadConstitutionEnvironmentAtoms,
} from "./threadConstitution.ts";
import { resolveCurrentDefaultPrompt, type ThreadRoleSettings } from "./threadGovernance.ts";

export type RoleFailure = "constitution" | "tools" | "conflict" | "unknown";

export const ROLE_FAILURE_COPY: Readonly<Record<RoleFailure, string>> = {
  constitution: msg("Could not save the role and its prompt."),
  tools: msg("The role changed. Could not save tools and skills."),
  conflict: msg("Another change came first. Check the role before you try again."),
  unknown: msg("The server did not answer. The role may have changed."),
};

export interface RoleChoiceState {
  /** The choice that the server does not hold completely. */
  readonly choice: ConstitutionRole | null;
  readonly saving: boolean;
  readonly failure: RoleFailure | null;
  /** The hand-edited prompt that the open question names. */
  readonly edited: DroppedPromptEdit | null;
  /** The hand-edited prompt that the person already decided about. */
  readonly answered: string | null;
  /** The text that this choice removes. The drawer shows it after the write. */
  readonly removed: DroppedPromptEdit | null;
}

const NO_CHOICE: RoleChoiceState = {
  choice: null,
  saving: false,
  failure: null,
  edited: null,
  answered: null,
  removed: null,
};

/** Per scoped thread, so a choice outlives a thread switch. */
export const roleChoiceAtom = Atom.family((key: string) =>
  Atom.make(NO_CHOICE).pipe(Atom.keepAlive, Atom.withLabel(`role-choice:${key}`)),
);
const roleWriterAtom = Atom.family((key: string) =>
  Atom.make({ write: createRoleWriter() }).pipe(
    Atom.keepAlive,
    Atom.withLabel(`role-choice:writer:${key}`),
  ),
);

type ConstitutionEnvironment = ReturnType<typeof createThreadConstitutionEnvironmentAtoms>;

export interface RoleChoiceContext {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threadRef: ScopedThreadRef;
  readonly settings: ThreadRoleSettings | null;
  readonly constitutionEnvironment: Pick<ConstitutionEnvironment, "cachedAtom" | "get" | "update">;
  readonly shellAtom: Atom.Atom<Pick<EnvironmentThreadShell, "runtime" | "toolOverrides"> | null>;
  readonly setToolOverrides: (
    toolOverrides: ThreadToolOverrides,
    signal: AbortSignal,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  /** Changes the store of the unsaved and removed text of the thread. */
  readonly updateKept: (change: (kept: KeptConstitution) => KeptConstitution) => void;
  /** Tells the person about a failure, or ends that message with null. */
  readonly notify: (failure: RoleFailure | null) => void;
}

const READ_TIMEOUT_MS = 5_000;
const WRITE_TIMEOUT_MS = 15_000;

const isBlocked = (ctx: RoleChoiceContext) =>
  !ctx.registry.get(
    ctx.constitutionEnvironment.update.permissionAtom(ctx.threadRef.environmentId),
  ) || !threadRuntimeCanArchive(ctx.registry.get(ctx.shellAtom)?.runtime);

type RolePrompt = Pick<ThreadConstitution, "threadRole" | "customRoleId" | "promptSnapshot">;

const sameRole = (left: RolePrompt, right: RolePrompt) =>
  left.threadRole === right.threadRole && left.customRoleId === right.customRoleId;
const sameRolePrompt = (left: RolePrompt, right: RolePrompt) =>
  sameRole(left, right) && left.promptSnapshot === right.promptSnapshot;

async function readConstitution({
  registry,
  threadRef,
  constitutionEnvironment,
}: RoleChoiceContext) {
  const { environmentId, threadId } = threadRef;
  const result = await runAtomCommand(
    registry,
    constitutionEnvironment.get,
    { environmentId, input: { threadId } },
    { reportFailure: false, signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
  );
  // The cache keeps the newest revision, also when this read overlaps a write.
  return result._tag === "Success"
    ? (registry.get(constitutionEnvironment.cachedAtom(threadRef)) ?? result.value.constitution)
    : null;
}

function writeFailure(result: AtomCommandResult<unknown, unknown> & { readonly _tag: "Failure" }) {
  if (isAtomCommandOutcomeUnknown(result) || isAtomCommandInterrupted(result)) return "unknown";
  return isThreadConstitutionRevisionConflictError(squashAtomCommandFailure(result))
    ? "conflict"
    : "constitution";
}

/** The hand-edited prompt that the choice replaces, or null. Unsaved text of the drawer comes first. */
function editedPrompt(
  { registry, threadRef, settings }: RoleChoiceContext,
  current: ThreadConstitution,
  choice: ConstitutionRole,
): DroppedPromptEdit | null {
  const { draft } = registry.get(keptConstitutionAtom(scopedThreadKey(threadRef)));
  const text =
    draft !== null && draft.value.promptSnapshot !== draft.base.promptSnapshot
      ? draft.value.promptSnapshot
      : current.promptSnapshot;
  const { threadRole, customRoleId } = current;
  return hasEditedPrompt(text, choice.promptSnapshot) &&
    hasEditedPrompt(text, resolveCurrentDefaultPrompt(current, settings))
    ? { threadRole, customRoleId, text }
    : null;
}

/** Sends the role, and one more time when a conflict left the role and the prompt alone. */
async function writeRole(
  ctx: RoleChoiceContext,
  current: ThreadConstitution,
  choice: ConstitutionRole,
  patch: Parameters<Parameters<ReturnType<typeof createRoleWriter>>[0]["update"]>[0],
  onFailure: (failure: RoleFailure) => void,
) {
  const { registry, threadRef, constitutionEnvironment, settings } = ctx;
  const { environmentId, threadId } = threadRef;
  const { promptSnapshot, ...role } = patch;
  // A server that gets no text takes the default of the new role and its hash. With the text it
  // keeps the old hash, and the drawer then reports a changed default.
  const takesDefault =
    !sameRole(current, choice) && promptSnapshot === resolveCurrentDefaultPrompt(choice, settings);
  let expectedRevision = patch.expectedRevision;
  for (let again = false; ; again = true) {
    const result = await runAtomCommand(
      registry,
      constitutionEnvironment.update,
      {
        environmentId,
        input: { threadId, ...(takesDefault ? role : patch), expectedRevision },
      },
      { reportFailure: false, signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) },
    );
    if (result._tag === "Success") return result.value.constitution.revision;
    const failure = writeFailure(result);
    const latest = failure === "constitution" ? null : await readConstitution(ctx);
    if (latest !== null && sameRolePrompt(latest, choice)) return latest.revision;
    if (again || failure !== "conflict" || latest === null || !sameRolePrompt(latest, current)) {
      onFailure(failure);
      throw squashAtomCommandFailure(result);
    }
    expectedRevision = latest.revision;
  }
}

async function submit(ctx: RoleChoiceContext, state: RoleChoiceState): Promise<void> {
  const { registry, threadRef } = ctx;
  const key = scopedThreadKey(threadRef);
  const atom = roleChoiceAtom(key);
  const { choice } = state;
  if (choice === null || registry.get(atom).saving || isBlocked(ctx)) return;
  registry.set(atom, { ...state, saving: true, edited: null });
  ctx.notify(null);

  let failure: RoleFailure = "constitution";
  const retriesTools = state.failure === "tools";
  const current = retriesTools ? null : await readConstitution(ctx);
  if (current === null && !retriesTools) return fail(ctx, state, failure);
  const edited = current && editedPrompt(ctx, current, choice);
  if (edited && edited.text !== state.answered) {
    registry.set(atom, { ...state, saving: false, edited });
    return;
  }
  const result = await registry.get(roleWriterAtom(key)).write({
    choice,
    revision: current?.revision ?? 0,
    overrides: registry.get(ctx.shellAtom)?.toolOverrides,
    toolsOnly: current === null || sameRolePrompt(current, choice),
    update: (patch) =>
      writeRole(ctx, current!, choice, patch, (next) => {
        failure = next;
      }),
    tools: async (toolOverrides) => {
      const reply = await ctx.setToolOverrides(
        toolOverrides,
        AbortSignal.timeout(WRITE_TIMEOUT_MS),
      );
      if (reply._tag !== "Success") throw squashAtomCommandFailure(reply);
    },
  });
  if (result.failed === "constitution") return fail(ctx, state, failure);
  const { removed } = state;
  if (removed !== null) {
    const saved = registry.get(ctx.constitutionEnvironment.cachedAtom(threadRef));
    ctx.updateKept((kept) => {
      const server = constitutionDraftFrom(saved);
      const { promptSnapshot } = server;
      return keepDroppedPrompt(
        saved !== null && draftOf(kept, server).promptSnapshot === removed.text
          ? editConstitutionDraft(kept, server, { promptSnapshot })
          : kept,
        removed,
      );
    });
  }
  if (result.failed === "tools") return fail(ctx, { ...state, removed: null }, "tools");
  registry.set(atom, NO_CHOICE);
}

/** Keeps the choice on the screen. Without an open drawer, a notice names the thread too. */
function fail(ctx: RoleChoiceContext, state: RoleChoiceState, failure: RoleFailure) {
  const { registry, threadRef } = ctx;
  const atom = roleChoiceAtom(scopedThreadKey(threadRef));
  const failed = { ...state, saving: false, edited: null, failure };
  registry.set(atom, failed);
  ctx.notify(failure);
  if (failure !== "tools") return;
  // The reply can be lost although the server took the tools. The shell then brings them.
  const settle = () => {
    const isOpen = registry.get(atom) === failed;
    const holds =
      registry.get(ctx.shellAtom)?.toolOverrides?.templateId === state.choice?.templateId;
    if (isOpen && !holds) return;
    stop();
    if (isOpen) dismissRole(ctx);
  };
  const stop = registry.subscribe(ctx.shellAtom, settle);
  settle();
}

/** True when the choice waits for the answer about an edited prompt, which the thread page asks. */
export async function chooseRole(ctx: RoleChoiceContext, template: EnvironmentTemplate) {
  await submit(ctx, { ...NO_CHOICE, choice: constitutionRole(template, ctx.settings) });
  return ctx.registry.get(roleChoiceAtom(scopedThreadKey(ctx.threadRef))).edited !== null;
}

export function retryRole(ctx: RoleChoiceContext) {
  return submit(ctx, ctx.registry.get(roleChoiceAtom(scopedThreadKey(ctx.threadRef))));
}

/** Forgets the choice. The screen then shows what the server holds. */
export function dismissRole({ registry, threadRef, notify }: RoleChoiceContext) {
  registry.set(roleChoiceAtom(scopedThreadKey(threadRef)), NO_CHOICE);
  notify(null);
}

export function answerPromptQuestion(
  ctx: RoleChoiceContext,
  answer: "keep" | "replace" | "cancel",
): Promise<void> | void {
  const { registry, threadRef, settings } = ctx;
  const atom = roleChoiceAtom(scopedThreadKey(threadRef));
  const state = registry.get(atom);
  const { choice, edited } = state;
  if (choice === null || edited === null) return;
  if (answer === "cancel") {
    registry.set(atom, state.failure === null ? NO_CHOICE : { ...state, edited: null });
    return;
  }
  const answered = edited.text;
  if (answer === "replace") return submit(ctx, { ...state, answered, removed: edited });
  const { threadRole, customRoleId, promptSnapshot: text } = choice;
  const losesOwnText = hasEditedPrompt(text, resolveCurrentDefaultPrompt(choice, settings));
  return submit(ctx, {
    ...state,
    choice: { ...choice, promptSnapshot: answered },
    answered,
    removed: losesOwnText ? { threadRole, customRoleId, text } : state.removed,
  });
}
