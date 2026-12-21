import {
  CommandId,
  MessageId,
  ThreadId,
  ThreadConstitutionValidationError,
  ThreadConstitutionOperationError,
  type GovernanceActor,
  type OrchestrationV2ConversationMessage,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { buildInterThreadEnvelope } from "../mcp/threadAccess.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";

const isValidationError = Schema.is(ThreadConstitutionValidationError);

function answererBrief(messages: ReadonlyArray<OrchestrationV2ConversationMessage>) {
  const request = messages.findLast(
    (message) => message.role === "user" && message.createdBy === "user",
  );
  if (!request?.text.trim()) return undefined;
  const findings = messages.findLast(
    (message) =>
      message.role === "assistant" && message.runId === request.runId && !message.streaming,
  );
  return [
    "Change request from the paired Answerer:",
    request.text.trim().slice(0, 3000),
    ...(findings?.text.trim() ? ["Answerer findings:", findings.text.trim().slice(0, 2000)] : []),
  ].join("\n");
}

export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const constitutions = yield* ThreadConstitutionService;
  const random = yield* SecureRandom.SecureRandom;
  const execute = Effect.fn("AnswererService.execute")(function* (
    { threadId, action }: { threadId: ThreadId; action: "ask" | "handoff" },
    actor: GovernanceActor,
  ) {
    const invalid = (reason: string) => new ThreadConstitutionValidationError({ threadId, reason });
    if (actor.kind !== "user") return yield* invalid("Only the user can use this shortcut.");
    const source = yield* constitutions.get(threadId);
    const ownerId = action === "ask" ? threadId : source.pairedOwnerThreadId;
    if (!ownerId) return yield* invalid("No paired Owner.");
    const role =
      action === "ask" ? source.threadRole : (yield* constitutions.get(ownerId)).threadRole;
    if (role !== "owner" && role !== "orch") return yield* invalid("Select an Owner or Orch.");
    const { thread: owner } = yield* threads.getThreadRecords(ownerId, []);
    if (owner.archivedAt || owner.deletedAt) return yield* invalid("The Owner is unavailable.");
    const id = yield* random.uuidV4().pipe(Effect.orDie);
    const commandId = CommandId.make(`answerer:${id}`);
    if (action === "ask") {
      const existing = yield* constitutions.findAnswerer(ownerId);
      if (existing) {
        const { thread } = yield* threads.getThreadRecords(existing, []);
        if (thread.archivedAt)
          yield* threads.dispatch({ type: "thread.unarchive", threadId: existing, commandId });
        return { threadId: existing };
      }
      const answererId = ThreadId.make(id);
      yield* threads.dispatch({
        type: "thread.create",
        commandId,
        threadId: answererId,
        createdBy: "user",
        creationSource: "web",
        title: `Answerer: ${owner.title.replace(/^(Owner|Orch):\s*/i, "")}`,
        projectId: owner.projectId,
        worktreePath: owner.worktreePath,
        branch: owner.branch,
        modelSelection: owner.modelSelection,
        runtimeMode: owner.runtimeMode,
        interactionMode: owner.interactionMode,
        hierarchyRole: "answerer",
        hierarchyParentThreadId: ownerId,
        toolOverrides: { templateId: "answerer" },
        constitution: { threadRole: "answerer", pairedOwnerThreadId: ownerId },
      });
      return { threadId: answererId };
    }
    const { thread, messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
      recentMessageLimit: 32,
    });
    if (
      source.threadRole !== "answerer" ||
      thread.hierarchyParentThreadId !== ownerId ||
      thread.projectId !== owner.projectId ||
      thread.worktreePath !== owner.worktreePath ||
      thread.deletedAt ||
      thread.archivedAt
    )
      return yield* invalid("The pairing is no longer active.");
    const text = answererBrief(messages);
    if (!text) return yield* invalid("Send a change request first.");
    yield* threads.sendToThread({
      threadId: ownerId,
      projectId: owner.projectId,
      commandId,
      messageId: MessageId.make(id),
      text,
      attachments: [],
      mode: "queue",
      senderThreadId: thread.id,
      envelope: buildInterThreadEnvelope({ sender: thread, target: owner }),
      createdBy: "agent",
      creationSource: "server",
    });
    return { threadId: ownerId };
  });
  return {
    execute: (input: Parameters<typeof execute>[0], actor: GovernanceActor) =>
      execute(input, actor).pipe(
        Effect.mapError((cause) =>
          isValidationError(cause)
            ? cause
            : new ThreadConstitutionOperationError({
                threadId: input.threadId,
                operation: "update",
                cause,
              }),
        ),
      ),
  };
});
