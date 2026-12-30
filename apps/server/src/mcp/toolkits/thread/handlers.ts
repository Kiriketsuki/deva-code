import { graphemeSegmenter } from "../../../utils/graphemePrefix.ts";

import {
  type CommandId,
  type GovernanceError,
  effectiveThreadSettlePolicy,
  NonNegativeInt,
  threadGroupAncestors,
  type ThreadGroup,
  isDelegatedAppThread,
  type ProviderUserInputAnswers,
  renderThreadConstitutionPrompt,
  resolveConstitutionAuthority,
  type RuntimeRequestId,
  type ThreadConstitution,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadProjection,
  type RunId,
  OrchestratorMcpFailure,
  type OrchestrationV2Command,
  ThreadMetadataMcpUpdateInput,
} from "@deva/contracts";
import { INDEFINITE_SNOOZE_UNTIL } from "@deva/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { modelSelectionCommandType } from "@deva/shared/model";
import { topOfPinnedRunOrderKey } from "@deva/shared/pinOrderKey";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as GroupPlan from "../../threadGroupPlan.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ThreadMetadataMcpService from "../../ThreadMetadataMcpService.ts";
import {
  assertTargetWithinLimits,
  dispatchFailure,
  newCommandId,
  readCaller,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import { assertNotLinked, assertSameLink } from "../../linkOrigin.ts";
import { descent, refuseAuthority } from "../../threadDescent.ts";
import { providerOptionDescriptors, refuseAgentModePick } from "../../delegatedTaskModes.ts";
import { firstLineTitle } from "../../firstLineTitle.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import type * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import {
  type ConstitutionChangeCaller,
  decideConstitutionChange,
} from "../../../orchestration-v2/constitutionChangeDecision.ts";
import {
  buildConstitutionProposal,
  type ConstitutionProposalInput,
} from "../../../orchestration-v2/constitutionProposal.ts";
import * as CoordinatorQueueService from "../../../orchestration-v2/CoordinatorQueueService.ts";
import * as PriorityQuotaService from "../../../orchestration-v2/PriorityQuotaService.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ThreadConstitutionService from "../../../orchestration-v2/ThreadConstitutionService.ts";
import * as ThreadGovernanceService from "../../../orchestration-v2/ThreadGovernanceService.ts";
import { sanitizeGovernanceDetail } from "../../../orchestration-v2/governanceDetail.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { queuedRunsInDeliveryOrder } from "../../../orchestration-v2/QueuedRunOrder.ts";
import { rejectionText } from "../../../orchestration-v2/runOutput.ts";
import { ThreadToolkit } from "./tools.ts";

const MARK = /^\p{M}/u;
const decodeMetadataUpdate = Schema.decodeUnknownEffect(ThreadMetadataMcpUpdateInput);

// Keep whole grapheme clusters within the code point limit so a flag or joined emoji is never cut.
function cutQueuedText(text: string, limit: number) {
  const starts: number[] = [];
  let count = 0;
  for (const { index, segment } of graphemeSegmenter().segment(text)) {
    count += Array.from(segment).length;
    if (count > limit) {
      // Segmenter splits some dependent vowel signs (Myanmar ါ) off their letter; drop the letter too.
      let end = index;
      while (end > 0 && MARK.test(text.slice(end, end + 2))) end = starts.pop() ?? 0;
      return { text: text.slice(0, end), truncated: true };
    }
    starts.push(index);
  }
  return { text, truncated: false };
}

export function queueEntry(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  runId: RunId,
  limit: number,
) {
  const run = projection.runs.find((run) => run.id === runId && run.status === "queued");
  const message = projection.messages.find((message) => message.id === run?.userMessageId);
  if (run === undefined || message === undefined) return undefined;
  return { queuedRunId: run.id, ...cutQueuedText(message.text, limit) };
}
const dispatch = Effect.fn("mcp.dispatchThreadCommand")(function* (
  threadId: ThreadId | undefined,
  command: (common: { commandId: CommandId; threadId: ThreadId }) => OrchestrationV2Command,
) {
  const { threads, projection } = yield* readThread(threadId);
  const result = yield* threads
    .dispatch(command({ commandId: yield* newCommandId(), threadId: projection.thread.id }))
    .pipe(Effect.mapError(dispatchFailure));
  return { sequence: result.sequence };
});

/**
 * Places an agent pin at the top of the Pinned section, as a client pin is placed.
 * Without a key the sidebar sorts the pin below every keyed pin. Ordering is
 * best effort: if the index cannot be read, the pin still lands, keyless.
 */
const topOfPinnedRunKey = Effect.fn("mcp.topOfPinnedRunKey")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "listActiveShellIndex">,
) {
  const index = yield* threads.listActiveShellIndex().pipe(Effect.orElseSucceed(() => null));
  if (index === null) return undefined;
  const pinnedKeys = index.flatMap((entry) => (entry.pinnedAt == null ? [] : [entry.pinOrderKey]));
  return topOfPinnedRunOrderKey(pinnedKeys) ?? undefined;
});

const decodeQuotedQuestionId = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

function unwrapQuotedQuestionId(key: string, questionIds: ReadonlySet<string>): string | undefined {
  if (key.length < 2 || !key.startsWith('"') || !key.endsWith('"')) return undefined;
  const parsed = decodeQuotedQuestionId(key);
  if (Option.isSome(parsed) && questionIds.has(parsed.value)) {
    return parsed.value;
  }
  const stripped = key.slice(1, -1);
  return questionIds.has(stripped) ? stripped : undefined;
}

/**
 * Some MCP tool-call harnesses (such as Antigravity/Gemini) wrap non-identifier object keys
 * like `"0"` or full-sentence question IDs in literal double quotes (`"\"0\""`).
 * When a key does not match a pending question ID directly, unwrap one pair of quotes if doing so
 * unambiguously matches a question ID not already answered directly.
 */
export function normalizeAnswerKeys(
  answers: ProviderUserInputAnswers,
  questionIds: ReadonlySet<string>,
): ProviderUserInputAnswers {
  const remapped = new Map<string, string>();
  const targetCounts = new Map<string, number>();

  for (const key of Object.keys(answers)) {
    if (questionIds.has(key)) continue;
    const unwrapped = unwrapQuotedQuestionId(key, questionIds);
    if (unwrapped === undefined || Object.hasOwn(answers, unwrapped)) continue;
    remapped.set(key, unwrapped);
    targetCounts.set(unwrapped, (targetCounts.get(unwrapped) ?? 0) + 1);
  }

  if (remapped.size === 0) return answers;

  let changed = false;
  const normalized = Object.fromEntries(
    Object.entries(answers).map(([key, value]) => {
      const target = remapped.get(key);
      if (target !== undefined && targetCounts.get(target) === 1) {
        changed = true;
        return [target, value] as const;
      }
      return [key, value] as const;
    }),
  );
  return changed ? normalized : answers;
}

const readQuestion = Effect.fn("mcp.readQuestion")(function* (input: {
  threadId?: ThreadId | undefined;
  requestId: RuntimeRequestId;
}) {
  const context = yield* readThread(input.threadId, ["runtimeRequests", "turnItems"]);
  const request = context.projection.runtimeRequests.find(
    (request) => request.id === input.requestId && request.kind === "user_input",
  );
  const item = context.projection.turnItems.find(
    (item) => item.type === "user_input_request" && item.requestId === input.requestId,
  );
  if (request === undefined || item?.type !== "user_input_request")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The pending user-input request was not found.",
    });
  if (request.status !== "pending")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        request.status === "resolved"
          ? "The user-input request was already answered."
          : `The user-input request is no longer pending (${request.status}).`,
    });
  return { ...context, request, item };
});
/** A field the chosen action needs. `null` counts as given, as in `beforeRunId: null`. */
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This action needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);
const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);

// The tool is hidden while the setting is off. A call that still arrives is refused here too.
const threadGroupsOn = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap(GroupPlan.requireGroups),
);

/** `groupId` and every group nested under it, from the live topology. */
const groupSubtree = Effect.fn("mcp.groupSubtree")(function* (
  threads: ThreadManagement.ThreadManagementServiceShape,
  group: ThreadGroup,
  root: boolean,
) {
  const topology = yield* threads.listLiveThreadGroupTopology().pipe(Effect.mapError(unavailable));
  const scopeId = root ? (threadGroupAncestors(group.id, topology).at(-1) ?? group.id) : group.id;
  const ids = [
    scopeId,
    ...[...topology.keys()].filter((id) => threadGroupAncestors(id, topology).includes(scopeId)),
  ];
  const members = yield* Effect.forEach(ids, (groupId) =>
    threads.getShellSnapshot({ groupId }).pipe(
      Effect.map((snapshot) => [...snapshot.threads, ...snapshot.archivedThreads]),
      Effect.mapError(unavailable),
    ),
  );
  return { scopeId, members: members.flat() };
});

/** The calling agent's own thread. Governance never takes the acting thread from the input. */
const governanceCaller = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return yield* unavailable();
  const threadId = scope.thread.threadId;
  return { threadId, actor: { kind: "agent", threadId } as const };
});

export function governanceFailure(error: GovernanceError) {
  if (error._tag === "GovernanceOperationError") {
    const message = sanitizeGovernanceDetail(error.detail ?? "");
    return message
      ? new OrchestratorMcpFailure({ code: "orchestration_error", message })
      : unavailable();
  }
  const code =
    error._tag === "GovernanceApprovalRequiredError"
      ? "invalid_request"
      : error._tag === "GovernanceMergeNotReadyError"
        ? "not_ready"
        : "capability_denied";
  return new OrchestratorMcpFailure({ code, message: error.message });
}

/** The settings custom role a constitution names, so MCP output matches the provider header. */
const customRoleFor = Effect.fn("mcp.customRoleFor")(function* (constitution: ThreadConstitution) {
  if (constitution.customRoleId === undefined) return null;
  // Missing settings leave the role unresolved, so the authority fails closed.
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  if (Option.isNone(settings)) return null;
  const current = yield* settings.value.getSettings.pipe(Effect.mapError(unavailable));
  return current.threadCustomRoles.find((role) => role.id === constitution.customRoleId) ?? null;
});

const constitutionOf = (threadId: ThreadId) =>
  ThreadConstitutionService.ThreadConstitutionService.pipe(
    Effect.flatMap((constitutions) => constitutions.get(threadId)),
    Effect.mapError(unavailable),
  );

/**
 * Collects the facts for `decideConstitutionChange`. In a corrupt parent cycle each member counts as
 * the other's ancestor. A walk that hits a cycle or the depth cap proves nothing, so only a clean
 * one-way descent counts.
 */
const authorizeConstitutionChange = Effect.fn("mcp.authorizeConstitutionChange")(function* (
  targetId: ThreadId,
) {
  const { scope, threads } = yield* readCaller();
  const callerId = scope.thread?.threadId;
  let caller: ConstitutionChangeCaller = {
    kind: scope.client?.linked === true ? "foreign" : "client",
  };
  if (callerId !== undefined) {
    const constitution = yield* constitutionOf(callerId);
    const { canSpawn } = resolveConstitutionAuthority(
      constitution.threadRole,
      constitution.customRoleId,
      yield* customRoleFor(constitution),
    );
    const targetDescends =
      callerId !== targetId &&
      (yield* descent(threads, targetId, callerId)) === "descends" &&
      (yield* descent(threads, callerId, targetId)) === "unrelated";
    caller = { kind: "thread", constitution, canSpawn, targetDescends };
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  const decision = decideConstitutionChange(caller, targetId, now);
  return "refuse" in decision ? yield* refuseAuthority(decision.refuse) : decision.allow;
});

/** Makes the card that a person applies. It saves nothing in the target thread. */
const proposeConstitution = Effect.fn("mcp.proposeConstitution")(function* (
  helperId: ThreadId,
  target: Pick<OrchestrationV2AppThread, "id" | "title">,
  input: ConstitutionProposalInput,
) {
  const constitution = yield* constitutionOf(target.id);
  const customRole = yield* customRoleFor(constitution);
  const built = buildConstitutionProposal(target, constitution, input, customRole);
  if ("refuse" in built) {
    return yield* new OrchestratorMcpFailure({ code: "invalid_request", message: built.refuse });
  }
  const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
  yield* queues
    .addNeedsYou({
      threadId: helperId,
      title: `New Constitution for ${target.title}`,
      summary: "Nothing changes until you apply it. Update the app if you do not see the change.",
      category: "other",
      dedupeKey: "constitution-proposal",
      constitutionProposal: built.proposal,
    })
    .pipe(Effect.mapError(unavailable));
  return {
    constitution,
    byteLength: NonNegativeInt.make(built.rendered.byteLength),
    truncated: false,
    overSoftLimit: built.rendered.overSoftLimit,
    proposal:
      "Nothing is saved yet. The person sees the change on a card and decides. End your turn.",
  };
});

/** A helper is read-only, so the mode of its target does not limit a proposal. */
const constitutionTargets = (threadId: ThreadId | undefined) =>
  McpInvocationContext.McpInvocationContext.pipe(
    Effect.flatMap(({ thread }) =>
      thread === undefined ? Effect.undefined : constitutionOf(thread.threadId),
    ),
    Effect.map((caller) => (caller?.tunesThreadId === undefined ? [threadId] : [])),
  );

/**
 * Parents come from launch or from the user, never from an agent command. A thread caller or a
 * linked client may not change the parent of an existing thread, so no agent can build the
 * hierarchy edge that grants constitution authority. A role-only change and an outside client keep
 * the current rules.
 */
const assertNoAgentReparent = Effect.fn("mcp.assertNoAgentReparent")(function* (
  nextParent: ThreadId | null | undefined,
) {
  const { scope } = yield* readCaller();
  if (nextParent === undefined) return;
  if (scope.thread !== undefined || scope.client?.linked === true) {
    return yield* refuseAuthority(
      "An agent does not change the parent of an existing thread. Launch the thread under its parent, or ask the user to move it.",
    );
  }
});

export const layer = McpToolAccess.toLayer(ThreadToolkit, {
  deva_thread_search: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const { caller } = yield* readCaller();
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadSearch = yield* ThreadSearch.ThreadSearch;
      const { matches } = yield* threadSearch
        .searchThreads({ ...input, projectId: input.projectId ?? caller?.projectId })
        .pipe(Effect.mapError(unavailable));
      return {
        currentThreadId: scope.thread?.threadId ?? null,
        matches: matches.map((match) => ({
          ...match,
          link: McpInvocationContext.threadLinkFor(scope, match.threadId, match.title),
        })),
      };
    }),
  ),
  deva_thread_transfer: McpToolAccess.either(
    (input) => input.action === "status",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { projection } = yield* readThread(input.threadId, ["contextTransfers"]);
        return {
          transfers: projection.contextTransfers.map(
            ({ id, sourceThreadId, targetThreadId, status }) => ({
              id,
              sourceThreadId,
              targetThreadId,
              status,
            }),
          ),
        };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) => [input.threadId, input.targetThreadId],
      (input) =>
        Effect.gen(function* () {
          const sourcePoint = input.sourcePoint ?? { type: "latest_stable" as const };
          const { threads, projection } = yield* readThread(input.threadId);
          const commandId = yield* newCommandId();
          if (input.action === "merge_back") {
            const targetThreadId = yield* required(input.targetThreadId, "targetThreadId");
            yield* readThread(targetThreadId);
            const result = yield* threads
              .dispatch({
                type: "thread.merge_back",
                commandId,
                sourceThreadId: projection.thread.id,
                targetThreadId,
                sourcePoint,
                createdBy: "agent",
                creationSource: "mcp",
              })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence, targetThreadId };
          }
          const targetThreadId = ThreadId.make(`${commandId}:fork`);
          const title = firstLineTitle(input.title);
          const result = yield* threads
            .dispatch({
              type: "thread.fork",
              commandId,
              sourceThreadId: projection.thread.id,
              targetThreadId,
              sourcePoint,
              ...(title === undefined ? {} : { title }),
              createdBy: "agent",
              creationSource: "mcp",
            })
            .pipe(Effect.mapError(dispatchFailure));
          return { sequence: result.sequence, targetThreadId };
        }),
    ),
  ),
  deva_thread_configure: McpToolAccess.either(
    (input) => input.modelSelection === undefined,
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        return {
          threadId: thread.id,
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        };
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const modelSelection = yield* required(input.modelSelection, "modelSelection");
        const {
          threads,
          projection: { thread },
        } = yield* readThread(input.threadId);
        const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
        yield* refuseAgentModePick({
          callerRuntimeMode: (yield* readCaller()).limits.runtimeMode,
          picked: modelSelection.options,
          descriptors: providerOptionDescriptors(
            providers.find((provider) => provider.instanceId === modelSelection.instanceId),
          ),
          held:
            thread.modelSelection.instanceId === modelSelection.instanceId
              ? thread.modelSelection.options
              : undefined,
        });
        const type = modelSelectionCommandType(thread.providerInstanceId, modelSelection);
        const result = yield* threads
          .dispatch({ type, threadId: thread.id, commandId: yield* newCommandId(), modelSelection })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
  deva_pending_request: McpToolAccess.either(
    (input) => input.action !== "respond",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        if (input.action === "list") {
          const { projection } = yield* readThread(input.threadId, ["runtimeRequests"]);
          return {
            requestIds: projection.runtimeRequests
              .filter((request) => request.kind === "user_input" && request.status === "pending")
              .map((request) => request.id),
          };
        }
        const requestId = yield* required(input.requestId, "requestId");
        const { item } = yield* readQuestion({ threadId: input.threadId, requestId });
        return { requestId, questions: item.questions };
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const requestId = yield* required(input.requestId, "requestId");
        const answers = yield* required(input.answers, "answers");
        const { threads, projection, item } = yield* readQuestion({
          threadId: input.threadId,
          requestId,
        });
        const questionIds = new Set(item.questions.map((question) => question.id));
        const result = yield* threads
          .dispatch({
            type: "runtime-request.respond",
            threadId: projection.thread.id,
            commandId: yield* newCommandId(),
            requestId,
            answers: normalizeAnswerKeys(answers, questionIds),
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
  deva_submit_output: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads } = yield* readCaller();
      if (scope.thread === undefined) return yield* unavailable();
      return yield* threads
        .submitRunOutput({
          threadId: scope.thread.threadId,
          commandId: yield* newCommandId(),
          json: input.json,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadManagementRunOutputRejectedError"
              ? new OrchestratorMcpFailure({
                  code: "invalid_request",
                  // The agent wrote the value, so it is told what in it did not fit.
                  message: rejectionText(error),
                })
              : unavailable(),
          ),
        );
    }),
  ),
  deva_queue: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "read",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { threads, projection: queued } = yield* readThread(input.threadId, ["runs"], {
          runStatuses: ["queued"],
        });
        const messages = yield* threads
          .getMessagesById(
            queued.thread.id,
            queued.runs.map((run) => run.userMessageId),
          )
          .pipe(Effect.mapError(unavailable));
        const projection = { runs: queued.runs, messages: [...messages.values()] };
        if (input.action === "list") {
          const runs = queuedRunsInDeliveryOrder(projection);
          const cursor = input.cursor ?? 0;
          const end = cursor + (input.limit ?? 20);
          return {
            items: runs.slice(cursor, end).flatMap((run) => {
              const entry = queueEntry(projection, run.id, 1000);
              return entry === undefined ? [] : [entry];
            }),
            nextCursor: end < runs.length ? end : null,
          };
        }
        const queuedRunId = yield* required(input.queuedRunId, "queuedRunId");
        return (
          queueEntry(projection, queuedRunId, 16000) ??
          (yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The queued message was not found.",
          }))
        );
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const runId = yield* required(input.queuedRunId, "queuedRunId");
        switch (input.action) {
          case "edit": {
            const text = yield* required(input.text, "text");
            const { threads, projection } = yield* readThread(input.threadId);
            // An agent must not turn a person's queued message into a provider sign-out.
            const command = yield* ThreadMessageIntake.withQueuedAttachmentsOnSignOutText({
              type: "queued-run.edit",
              commandId: yield* newCommandId(),
              threadId: projection.thread.id,
              runId,
              text,
              createdBy: "agent",
              creationSource: "mcp",
            }).pipe(
              Effect.mapError((error) =>
                error._tag === "EnvironmentAuthorizationError"
                  ? new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: "A queued message cannot be edited into a provider sign-out.",
                    })
                  : dispatchFailure(error),
              ),
            );
            const result = yield* threads.dispatch(command).pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence };
          }
          case "reorder": {
            const beforeRunId = yield* required(input.beforeRunId, "beforeRunId");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.reorder",
              runId,
              beforeRunId,
            }));
          }
          case "promote_to_steer": {
            const targetRunId = yield* required(input.targetRunId, "targetRunId");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-message.promote-to-steer",
              queuedRunId: runId,
              targetRunId,
            }));
          }
          default:
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.cancel",
              runId,
            }));
        }
      }),
    ),
  ),
  deva_thread_organize: writesThread((input) =>
    Effect.gen(function* () {
      if (input.action === "rename" || input.action === "regenerate_title") {
        const { environmentId: _, snoozedUntil: __, ...update } = input;
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const metadata = yield* ThreadMetadataMcpService.ThreadMetadataMcpService;
        const valid = yield* decodeMetadataUpdate(update).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
          ),
        );
        return yield* metadata.update(scope, valid);
      }
      if (input.title !== undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`title` goes with rename only.",
        });
      }
      const context = yield* readThread(input.threadId);
      const { threads, projection, caller } = context;
      const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
      if (input.action === "settle") {
        if (effectiveThreadSettlePolicy(projection.thread) === "immune") {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "This thread is immune to agent settlement (Owner threads are immune by default). Snooze it instead, or ask the user to settle it.",
          });
        }
        return yield* threads
          .settleThread({
            ...common,
            byOwnAgent: caller?.id === projection.thread.id,
            ...(caller === undefined ? {} : { settledByThreadId: caller.id }),
          })
          .pipe(Effect.mapError(dispatchFailure));
      }
      let command: OrchestrationV2Command;
      switch (input.action) {
        case "priority":
          command = {
            ...common,
            type: "thread.metadata.update",
            priority: yield* required(input.priority, "priority"),
          };
          break;
        case "group_priority":
        case "subgroup_priority": {
          yield* threadGroupsOn;
          yield* assertNotLinked(context, "change group priority");
          if (caller && isDelegatedAppThread(caller)) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Delegated threads cannot change group priority.",
            });
          }
          const group = projection.thread.group;
          const subgroup = input.action === "subgroup_priority";
          if (!group || (subgroup && !group.parentGroupId)) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "This thread is outside the requested group or subgroup.",
            });
          }
          const { scopeId, members } = yield* groupSubtree(threads, group, !subgroup);
          for (const member of members) {
            yield* assertTargetWithinLimits(context.limits, member, context.scope.client);
            yield* assertSameLink(context, member);
          }
          const quota = yield* PriorityQuotaService.PriorityQuotaService;
          yield* quota
            .setGroupPriority({
              scopeKind: subgroup ? "subgroup" : "group",
              scopeId,
              parentGroupId: subgroup ? (group.parentGroupId ?? null) : null,
              priority: yield* required(input.priority, "priority"),
            })
            .pipe(
              Effect.tapError((cause) => Effect.logWarning("mcp.group-priority.failed", { cause })),
              Effect.mapError(
                () =>
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: "Could not set group priority.",
                  }),
              ),
            );
          return { updated: true as const };
        }
        case "snooze":
          command = {
            ...common,
            type: "thread.snooze",
            snoozedUntil: input.snoozedUntil ?? INDEFINITE_SNOOZE_UNTIL,
          };
          break;
        case "unsnooze":
        case "unsettle":
          command = { ...common, type: `thread.${input.action}`, reason: "user" };
          break;
        case "mark_unread":
          command = { ...common, type: "thread.mark-unread" };
          break;
        case "pin": {
          // Always send a key, as the client does: the reducer ignores it for a
          // thread that is already pinned, and a projection read before this
          // command can be stale if an unpin commits in between.
          const orderKey = yield* topOfPinnedRunKey(threads);
          command = { ...common, type: "thread.pin", ...(orderKey ? { orderKey } : {}) };
          break;
        }
        case "pin_in_group": {
          yield* threadGroupsOn;
          command = { ...common, type: "thread.group-pin.set", pinned: true };
          break;
        }
        case "unpin_in_group": {
          command = { ...common, type: "thread.group-pin.set", pinned: false };
          break;
        }
        case "set_hierarchy": {
          if (input.parentThreadId === undefined && input.hierarchyRole === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "set_hierarchy requires `parentThreadId` or `hierarchyRole`.",
            });
          }
          yield* assertNoAgentReparent(input.parentThreadId);
          command = {
            ...common,
            type: "thread.hierarchy.set",
            ...(input.parentThreadId === undefined ? {} : { parentThreadId: input.parentThreadId }),
            ...(input.hierarchyRole === undefined ? {} : { role: input.hierarchyRole }),
          };
          break;
        }
        case "set_settle_policy": {
          const settlePolicy = yield* required(input.settlePolicy, "settlePolicy");
          // An agent must not lift immunity and then settle the thread.
          if (
            effectiveThreadSettlePolicy(projection.thread) === "immune" &&
            settlePolicy !== "immune"
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "This thread is immune to agent settlement. Only the user can change its settle policy.",
            });
          }
          command = { ...common, type: "thread.settle-policy.set", settlePolicy };
          break;
        }
        default:
          command = { ...common, type: `thread.${input.action}` };
      }
      const result = yield* threads.dispatch(command).pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
  deva_thread_group: McpToolAccess.writesThreads(
    (input) => input.threadIds ?? [input.threadId],
    (input) =>
      Effect.gen(function* () {
        yield* threadGroupsOn;
        if (input.threadId !== undefined && input.threadIds !== undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Choose threadId or threadIds.",
          });
        }
        const requested = input.action === "group" ? input.group : undefined;
        if (input.action === "group" && !requested) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Specify group with a name.",
          });
        }
        const ids = input.threadIds ? [...new Set(input.threadIds)] : [input.threadId];
        const targets = yield* Effect.forEach(ids, (id) => readThread(id));
        const { scope, threads, caller } = targets[0]!;
        if (requested) yield* GroupPlan.checkInput(scope, requested, caller);
        const members = targets.map(({ projection }) => projection.thread);
        const { groups, root, moves, finalGroup } = yield* GroupPlan.plan(
          threads,
          caller,
          [requested],
          members,
        );
        const group = groups[0] ?? null;
        const move = Effect.forEach(
          moves,
          (member, index) =>
            Effect.gen(function* () {
              return yield* threads
                .dispatch({
                  type: "thread.group.set",
                  threadId: member.id,
                  commandId: yield* newCommandId(),
                  expectedGroup: member.group ?? null,
                  group,
                })
                .pipe(
                  Effect.mapError((error) => {
                    const failure = dispatchFailure(error);
                    if (index === 0) return failure;
                    const moved = moves.slice(0, index).map(({ id }) => id);
                    return new OrchestratorMcpFailure({
                      code: failure.code,
                      message: `${failure.message} Already moved thread IDs: ${moved.join(", ")}.`,
                    });
                  }),
                );
            }),
          { concurrency: 1 },
        );
        const results = yield* GroupPlan.withCallerRoot(threads, root, move);
        const sequence = results.at(-1)!.sequence;
        return input.threadIds || (requested && !requested.id)
          ? { sequence, updatedThreadIds: members.map((member) => member.id), group: finalGroup }
          : { sequence };
      }),
  ),
  deva_thread_constitution_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId);
      const constitutions = yield* ThreadConstitutionService.ThreadConstitutionService;
      const constitution = yield* constitutions
        .get(projection.thread.id)
        .pipe(Effect.mapError(unavailable));
      const rendered = renderThreadConstitutionPrompt(constitution, {
        customRole: yield* customRoleFor(constitution),
      });
      return {
        constitution,
        renderedText: rendered.text,
        byteLength: NonNegativeInt.make(rendered.byteLength),
        truncated: rendered.truncated,
        overSoftLimit: rendered.overSoftLimit,
      };
    }),
  ),
  deva_governance_merge_authorize: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, actor } = yield* governanceCaller;
      const governance = yield* ThreadGovernanceService.ThreadGovernanceService;
      return yield* governance
        .authorizeMerge(actor, {
          threadId,
          prUrl: input.prUrl,
          headSha: input.headSha,
          baseRef: "unknown",
        })
        .pipe(Effect.mapError(governanceFailure));
    }),
  ),
  deva_governance_merge_execute: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, actor } = yield* governanceCaller;
      const governance = yield* ThreadGovernanceService.ThreadGovernanceService;
      return yield* governance
        .executeMerge(actor, {
          threadId,
          prUrl: input.prUrl,
          headSha: input.headSha,
          ...(input.approvalId === undefined ? {} : { approvalId: input.approvalId }),
          ...(input.requestApprovalReason === undefined
            ? {}
            : { requestApprovalReason: input.requestApprovalReason }),
        })
        .pipe(Effect.mapError(governanceFailure));
    }),
  ),
  deva_thread_constitution_update: McpToolAccess.writesThreads(
    (input) => ({ resolve: constitutionTargets(input.threadId) }),
    (input) =>
      Effect.gen(function* () {
        const { threads, projection } = yield* readThread(input.threadId);
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const allowed = yield* authorizeConstitutionChange(projection.thread.id);
        if (allowed === "propose" && scope.thread !== undefined) {
          return yield* proposeConstitution(scope.thread.threadId, projection.thread, input);
        }
        const { environmentId: _, ...fields } = input;
        const constitutions = yield* ThreadConstitutionService.ThreadConstitutionService;
        const actor = {
          kind: "agent",
          ...(scope.thread === undefined ? {} : { threadId: scope.thread.threadId }),
        } as const;
        const constitution = yield* constitutions
          .update({ ...fields, threadId: projection.thread.id }, actor)
          .pipe(
            Effect.mapError((error) =>
              error._tag === "ThreadConstitutionEscalationForbiddenError"
                ? new OrchestratorMcpFailure({ code: "capability_denied", message: error.message })
                : error._tag === "ThreadConstitutionRevisionConflictError" ||
                    error._tag === "ThreadConstitutionValidationError"
                  ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.message })
                  : unavailable(),
            ),
          );
        yield* ThreadConstitutionService.publishThreadConstitutionSummary({
          dispatch: threads.dispatch,
          commandId: yield* newCommandId(),
          constitution,
        });
        const rendered = renderThreadConstitutionPrompt(constitution, {
          customRole: yield* customRoleFor(constitution),
        });
        return {
          constitution,
          byteLength: NonNegativeInt.make(rendered.byteLength),
          truncated: rendered.truncated,
          overSoftLimit: rendered.overSoftLimit,
        };
      }),
  ),
});
