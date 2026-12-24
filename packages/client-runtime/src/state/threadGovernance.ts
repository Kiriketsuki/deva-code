import {
  computePromptSourceHash,
  GOVERNANCE_ROLE_IDS,
  GOVERNANCE_ROLE_PRESETS,
  resolveEffectiveAuthority,
  resolveGovernanceRoleDefaultPrompt,
  WS_METHODS,
  type EnvironmentId,
  type GovernanceAuthority,
  type GovernanceEvent,
  type GovernanceMergeApproval,
  type GovernanceRoleId,
  type MessageEnvelope,
  type RoleDefinition,
  type RoleDenyCapability,
  type ThreadConstitution,
  type ThreadId,
} from "@deva/contracts";
import * as Stream from "effect/Stream";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { msg } from "gt-i18n";

import type { createThreadConstitutionEnvironmentAtoms } from "./threadConstitution.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribe } from "../rpc/client.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  followStreamInEnvironment,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./runtime.ts";

/** The settings fields that pick a role prompt. Web and mobile both pass their server settings. */
export interface ThreadRoleSettings {
  readonly threadRoleDefaultPrompts?: Partial<Record<GovernanceRoleId, string>> | undefined;
  readonly threadCustomRoles?: ReadonlyArray<RoleDefinition> | undefined;
}

export interface SelectableRole {
  /** The select value: a governance role id, or `custom:<id>` for a named custom role. */
  readonly key: string;
  readonly threadRole: GovernanceRoleId;
  readonly customRoleId?: string;
  /** English name: the built-in preset label, or the custom role name the user wrote. */
  readonly name: string;
  readonly deny: ReadonlyArray<RoleDenyCapability>;
  readonly authority: GovernanceAuthority;
}

// Kept alive so that a thread switch keeps the state. The owner of a key clears it with the thread.
const armedMergeThreadKeysAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("merge-override-armed-threads"),
);

export const mergeOverrideArmed = Atom.family((threadKey: string) =>
  Atom.writable(
    (get) => get(armedMergeThreadKeysAtom).has(threadKey),
    (ctx, armed: boolean) => {
      const others = [...ctx.get(armedMergeThreadKeysAtom)].filter((key) => key !== threadKey);
      ctx.set(armedMergeThreadKeysAtom, new Set(armed ? [...others, threadKey] : others));
    },
  ),
);

export function clearMergeOverridesForEnvironment(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
): void {
  const keys = registry.get(armedMergeThreadKeysAtom);
  registry.set(
    armedMergeThreadKeysAtom,
    new Set([...keys].filter((key) => !key.startsWith(`${environmentId}:`))),
  );
}

export const MERGE_OVERRIDE_COPY = {
  command: msg("Allow merge for this turn"),
  on: msg({ context: "state of the merge switch" })`On`,
  off: msg({ context: "state of the merge switch" })`Off`,
  armed: msg("Merge allowed for this turn"),
  turnOff: msg({ context: "verb, turns off the merge switch" })`Turn off`,
  turnOffLabel: msg("Turn off: Allow merge for this turn"),
} as const;

/** Whether this sent message carries the one-turn merge permission. */
export function messageAllowsMerge(
  message: { readonly envelope?: MessageEnvelope | undefined } | undefined,
): boolean {
  return message?.envelope?.origin === "human" && message.envelope.mergeOverride === "turn";
}

/** Whether the composer menu lists the merge switch. An armed switch stays listed after a role change. */
export function offersMergeOverride(input: {
  readonly canOperate: boolean;
  readonly threadRole: GovernanceRoleId | null | undefined;
  readonly armed: boolean;
  /** A queued message is saved in place, so the switch cannot apply to it. */
  readonly editingQueuedMessage: boolean;
}): boolean {
  return (
    input.canOperate &&
    !input.editingQueuedMessage &&
    (input.armed || input.threadRole === "owner" || input.threadRole === "orch")
  );
}

const CUSTOM_ROLE_KEY_PREFIX = "custom:";

export function selectableRoleKey(
  threadRole: GovernanceRoleId,
  customRoleId?: string | null,
): string {
  return customRoleId ? `${CUSTOM_ROLE_KEY_PREFIX}${customRoleId}` : threadRole;
}

/**
 * The built-in governance roles, then the named custom roles. A custom role runs as its base role, so
 * its authority is the base authority minus its deny list.
 */
export function listSelectableRoles(
  settings: ThreadRoleSettings | null | undefined,
): ReadonlyArray<SelectableRole> {
  const builtIns = GOVERNANCE_ROLE_IDS.map((roleId): SelectableRole => ({
    key: roleId,
    threadRole: roleId,
    name: GOVERNANCE_ROLE_PRESETS[roleId].label,
    deny: [],
    authority: resolveEffectiveAuthority(roleId),
  }));
  const customs = (settings?.threadCustomRoles ?? []).map((role): SelectableRole => ({
    key: selectableRoleKey(role.baseRole, role.id),
    threadRole: role.baseRole,
    customRoleId: role.id,
    name: role.name,
    deny: role.deny,
    authority: resolveEffectiveAuthority(role.baseRole, role),
  }));
  return [...builtIns, ...customs];
}

export function findCustomRoleDefinition(
  settings: ThreadRoleSettings | null | undefined,
  customRoleId: string | null | undefined,
): RoleDefinition | undefined {
  if (!customRoleId) return undefined;
  return settings?.threadCustomRoles?.find((role) => role.id === customRoleId);
}

/**
 * Mirrors the server's prompt source: a non-empty custom role prompt, then the settings
 * override, then the shipped default.
 */
export function resolveCurrentDefaultPrompt(
  constitution: Pick<ThreadConstitution, "threadRole" | "customRoleId">,
  settings: ThreadRoleSettings | null | undefined,
): string {
  const customRole = findCustomRoleDefinition(settings, constitution.customRoleId);
  if (customRole !== undefined && customRole.prompt.trim().length > 0) return customRole.prompt;
  return resolveGovernanceRoleDefaultPrompt(
    constitution.threadRole,
    settings?.threadRoleDefaultPrompts,
  );
}

/**
 * True when the role's current default differs from the default the snapshot came from. A row
 * from an older build has no source hash, so it compares the snapshot text instead.
 */
export function hasRoleDefaultPromptChanged(
  constitution: Pick<
    ThreadConstitution,
    "threadRole" | "customRoleId" | "promptSnapshot" | "promptSourceHash"
  >,
  settings: ThreadRoleSettings | null | undefined,
): boolean {
  if (constitution.threadRole === "none" && constitution.customRoleId === undefined) return false;
  const current = resolveCurrentDefaultPrompt(constitution, settings);
  if (constitution.promptSourceHash.length === 0) return constitution.promptSnapshot !== current;
  return constitution.promptSourceHash !== computePromptSourceHash(current);
}

export interface PromptDiffLine {
  readonly kind: "same" | "added" | "removed";
  readonly text: string;
}

/** Line diff by longest common subsequence. Role prompts are at most 8,000 characters. */
export function computePromptLineDiff(
  before: string,
  after: string,
): ReadonlyArray<PromptDiffLine> {
  const left = before.length === 0 ? [] : before.split("\n");
  const right = after.length === 0 ? [] : after.split("\n");
  const rows = left.length + 1;
  const columns = right.length + 1;
  const lengths = new Uint32Array(rows * columns);
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      lengths[i * columns + j] =
        left[i] === right[j]
          ? (lengths[(i + 1) * columns + j + 1] ?? 0) + 1
          : Math.max(lengths[(i + 1) * columns + j] ?? 0, lengths[i * columns + j + 1] ?? 0);
    }
  }
  const lines: Array<PromptDiffLine> = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      lines.push({ kind: "same", text: left[i] ?? "" });
      i += 1;
      j += 1;
    } else if ((lengths[(i + 1) * columns + j] ?? 0) >= (lengths[i * columns + j + 1] ?? 0)) {
      lines.push({ kind: "removed", text: left[i] ?? "" });
      i += 1;
    } else {
      lines.push({ kind: "added", text: right[j] ?? "" });
      j += 1;
    }
  }
  for (; i < left.length; i += 1) lines.push({ kind: "removed", text: left[i] ?? "" });
  for (; j < right.length; j += 1) lines.push({ kind: "added", text: right[j] ?? "" });
  return lines;
}

/** The approvals an Owner decides: the ones it caps, and the ones its own thread asked for. */
export function approvalsForOwner(
  approvals: ReadonlyArray<GovernanceMergeApproval>,
  ownerThreadId: ThreadId,
): ReadonlyArray<GovernanceMergeApproval> {
  return approvals.filter(
    (approval) =>
      approval.threadId === ownerThreadId || approval.cappingOwnerThreadIds.includes(ownerThreadId),
  );
}

/** The merge event struct. Its `type` is a union of the five merge event names. */
type GovernanceMergeEvent = Extract<GovernanceEvent, { readonly reasons: ReadonlyArray<string> }>;

export type GovernanceMainMergeEvent = GovernanceMergeEvent & {
  readonly type: "governance.merge.executed";
  readonly baseBranchClass: "main";
};

/** A merge into the default branch, the one kind that offers a one-click Revert. */
function isMainMergeEvent(event: GovernanceEvent): event is GovernanceMainMergeEvent {
  return event.type === "governance.merge.executed" && event.baseBranchClass === "main";
}

const CUSTOM_ROLE_ID_MAX_LENGTH = 48;

/** Makes an id that fits `RoleDefinitionId`: lowercase, digits and dashes, unique in the list. */
export function makeCustomRoleId(name: string, existing: ReadonlyArray<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, CUSTOM_ROLE_ID_MAX_LENGTH) || "role";
  let candidate = base;
  for (let suffix = 2; existing.includes(candidate); suffix += 1) {
    candidate = `${base}-${suffix}`;
  }
  return candidate;
}

export function createThreadGovernanceEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const byThread = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: string; input: { threadId: string } }) =>
      `${environmentId}:${input.threadId}`,
  };
  /** The latest main merge in an environment, live while a view reads it. */
  const mainMergeEvents = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom(
        followStreamInEnvironment(
          environmentId,
          subscribe(WS_METHODS.governanceEventsSubscribe, {}).pipe(Stream.filter(isMainMergeEvent)),
        ),
      )
      .pipe(
        Atom.setIdleTTL(0),
        Atom.withLabel(`environment-data:governance:main-merge-events:${environmentId}`),
      ),
  );
  return {
    mainMergeEvents,
    approvalEvents: Atom.family((environmentId: EnvironmentId) =>
      runtime
        .atom(
          followStreamInEnvironment(
            environmentId,
            subscribe(WS_METHODS.governanceEventsSubscribe, {}).pipe(
              Stream.filter(
                (event) =>
                  event.type === "governance.merge.approval_requested" ||
                  event.type === "governance.merge.approval_decided" ||
                  event.type === "governance.merge.executed" ||
                  event.type === "governance.grant.updated",
              ),
            ),
          ),
        )
        .pipe(Atom.setIdleTTL(0)),
    ),
    authorizeMerge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:governance:merge-authorize",
      tag: WS_METHODS.governanceMergeAuthorize,
      scheduler,
      concurrency: byThread,
    }),
    executeMerge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:governance:merge-execute",
      tag: WS_METHODS.governanceMergeExecute,
      scheduler,
      concurrency: byThread,
    }),
    revertMerge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:governance:merge-revert",
      tag: WS_METHODS.governanceMergeRevert,
      scheduler,
      concurrency: byThread,
    }),
    listApprovals: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:governance:approvals-list",
      tag: WS_METHODS.governanceApprovalsList,
      scheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) =>
          `${environmentId}:${input.threadId ?? "*"}:${input.status ?? "*"}`,
      },
    }),
    decideApproval: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:governance:approvals-decide",
      tag: WS_METHODS.governanceApprovalsDecide,
      scheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => `${environmentId}:${input.approvalId}`,
      },
    }),
    checkBranchProtection: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:governance:branch-protection-check",
      tag: WS_METHODS.governanceBranchProtectionCheck,
      scheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => `${environmentId}:${input.threadId}:${input.baseRef}`,
      },
    }),
    setKillSwitch: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:governance:kill-switch-set",
      tag: WS_METHODS.governanceKillSwitchSet,
      scheduler,
      concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
    }),
  };
}

export type MainMergeAction = "approve" | "decline" | "autonomous";
export async function actOnMainMerge(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  approval: GovernanceMergeApproval,
  action: MainMergeAction,
  governance: ReturnType<typeof createThreadGovernanceEnvironmentAtoms>,
  constitution: ReturnType<typeof createThreadConstitutionEnvironmentAtoms>,
  callbacks?: { readonly onApproved?: (approved: GovernanceMergeApproval) => void },
) {
  const { threadId, prUrl, headSha, id: approvalId } = approval;
  const options = { reportFailure: false };
  if (action === "autonomous") {
    const loaded = await runAtomCommand(
      registry,
      constitution.get,
      { environmentId, input: { threadId } },
      options,
    );
    if (loaded._tag !== "Success") throw squashAtomCommandFailure(loaded);
    const owner = loaded.value.constitution;
    if (owner.threadRole !== "owner") {
      throw new Error("This thread is no longer an Owner. Only an Owner can switch to Autonomous.");
    }
    if (owner.mainMergeGrant?.preset !== "autonomous") {
      const updated = await runAtomCommand(
        registry,
        constitution.update,
        {
          environmentId,
          input: {
            threadId,
            expectedRevision: owner.revision,
            mainMergeGrant: { preset: "autonomous" },
          },
        },
        options,
      );
      if (updated._tag !== "Success") throw squashAtomCommandFailure(updated);
    }
  } else if (action === "decline" || approval.status !== "approved") {
    const decision = await runAtomCommand(
      registry,
      governance.decideApproval,
      {
        environmentId,
        input: { approvalId, decision: action === "approve" ? "approved" : "rejected" },
      },
      options,
    );
    if (decision._tag !== "Success") throw squashAtomCommandFailure(decision);
    if (action === "decline") return;
    callbacks?.onApproved?.({
      ...approval,
      ...decision.value.approval,
      status: "approved",
    });
  }
  const result = await runAtomCommand(
    registry,
    governance.executeMerge,
    {
      environmentId,
      input: {
        threadId,
        prUrl,
        headSha,
        ...(action === "autonomous" ? { enforceOwnerPolicy: true } : { approvalId }),
      },
    },
    options,
  );
  if (result._tag !== "Success") throw squashAtomCommandFailure(result);
}

export function mainMergeRequestsAtom(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  governance: ReturnType<typeof createThreadGovernanceEnvironmentAtoms>,
  constitution: ReturnType<typeof createThreadConstitutionEnvironmentAtoms>,
) {
  let latest: ReadonlyArray<GovernanceMergeApproval> = [];
  return Atom.make<ReadonlyArray<GovernanceMergeApproval>>((get) => {
    if (!get(governance.listApprovals.permissionAtom(environmentId))) {
      latest = [];
      return [];
    }
    const registry = get.registry;

    let active = true;
    const reload = () => {
      void runAtomCommand(
        registry,
        governance.listApprovals,
        { environmentId, input: { threadId, status: "pending" } },
        { reportFailure: false },
      ).then((result) => {
        if (!active || result._tag !== "Success") return;
        const pendingRequests = result.value.approvals.filter(
          (item) => item.mainRequest !== undefined && item.status === "pending",
        );
        latest = pendingRequests;
        get.setSelf(pendingRequests);
        if (pendingRequests.length)
          void runAtomCommand(
            registry,
            constitution.get,
            { environmentId, input: { threadId } },
            { reportFailure: false },
          );
      });
    };
    const unsubscribe = registry.subscribe(governance.approvalEvents(environmentId), (event) => {
      if (
        event._tag === "Success" &&
        (("threadId" in event.value && event.value.threadId === threadId) ||
          event.value.type === "governance.merge.executed")
      )
        reload();
    });
    reload();
    get.addFinalizer(() => {
      active = false;
      unsubscribe();
    });
    return latest;
  }).pipe(Atom.setIdleTTL(0));
}
