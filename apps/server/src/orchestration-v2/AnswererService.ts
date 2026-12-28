import {
  CommandId,
  resolveProjectProviderInstanceEnabled,
  MessageId,
  ThreadId,
  ThreadConstitutionValidationError,
  ThreadConstitutionOperationError,
  type GovernanceActor,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2AppThread,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { buildInterThreadEnvelope } from "../mcp/threadAccess.ts";
import { instanceDefaultModel } from "../provider/instanceDefaultModel.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { tuneOpening } from "./constitutionTune.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";

const isValidationError = Schema.is(ThreadConstitutionValidationError);
const NO_MODEL = "Enable a Claude or Codex instance with a model for this project to use Ask.";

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
  const registry = yield* ProviderRegistry;
  const serverSettings = yield* ServerSettingsService;
  const constitutions = yield* ThreadConstitutionService;
  const random = yield* SecureRandom.SecureRandom;
  const modelForAnswerer = Effect.fn("AnswererService.modelForAnswerer")(function* (
    owner: Pick<OrchestrationV2AppThread, "projectId" | "modelSelection">,
  ) {
    const providers = yield* registry.getProviders;
    const current = providers.find(
      (provider) => provider.instanceId === owner.modelSelection.instanceId,
    );
    if (current && ["claudeAgent", "codex", "opencode"].includes(current.driver)) {
      return owner.modelSelection;
    }
    const settings = yield* serverSettings.getSettings;
    for (const driver of ["claudeAgent", "codex"]) {
      for (const provider of providers) {
        if (
          provider.driver !== driver ||
          !provider.enabled ||
          !resolveProjectProviderInstanceEnabled(settings, owner.projectId, provider.instanceId)
        )
          continue;
        const model = instanceDefaultModel(provider, settings);
        if (model) return { instanceId: provider.instanceId, model };
      }
    }
    return undefined;
  });

  const execute = Effect.fn("AnswererService.execute")(function* (
    { threadId, action }: { threadId: ThreadId; action: "ask" | "handoff" | "tune" },
    actor: GovernanceActor,
  ) {
    const invalid = (reason: string) => new ThreadConstitutionValidationError({ threadId, reason });
    if (actor.kind !== "user") return yield* invalid("Only the user can use this shortcut.");
    const source = yield* constitutions.get(threadId);
    if (action === "tune") {
      const { thread: target } = yield* threads.getThreadRecords(threadId, []);
      if (source.tunesThreadId !== undefined) return yield* invalid("This thread is a helper.");
      if (target.deletedAt || target.archivedAt || target.settledOverride === "settled") {
        return yield* invalid("This thread is closed. Open it again first.");
      }
      const modelSelection = yield* modelForAnswerer(target);
      if (!modelSelection) return yield* invalid(NO_MODEL);
      const candidateId = ThreadId.make(yield* random.uuidV4().pipe(Effect.orDie));
      const helperId = yield* constitutions.openTune(threadId, candidateId);
      // Fixed command ids: a second start repeats only a step that a crash left out.
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`tune:${helperId}:create`),
        threadId: helperId,
        createdBy: "user",
        creationSource: "server",
        title: `Tune: ${target.title}`,
        projectId: target.projectId,
        worktreePath: null,
        branch: null,
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        constitution: { threadRole: "answerer" },
      });
      const undo = CommandId.make(`tune:${helperId}:undo`);
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`tune:${helperId}:start`),
          threadId: helperId,
          messageId: MessageId.make(`tune:${helperId}:start`),
          text: tuneOpening(threadId, target.title),
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(
          // A refused command stays refused, so the next start must get a new helper.
          Effect.tapError(() =>
            threads
              .dispatch({ type: "thread.archive", commandId: undo, threadId: helperId })
              .pipe(Effect.ignore({ log: true })),
          ),
        );
      return { threadId: helperId };
    }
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
      const modelSelection = yield* modelForAnswerer(owner);
      if (!modelSelection) return yield* invalid(NO_MODEL);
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
        modelSelection,
        runtimeMode: "approval-required",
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
