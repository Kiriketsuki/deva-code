import {
  formatTurnMessageWithEnvelopeDetails,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
  resolveMessageEnvelope,
} from "@deva/contracts";
import type { ProviderAdapterSessionRuntime } from "@deva/provider-core/server/ProviderAdapter";
import { projectComposerContextForProvider } from "@deva/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isSlashCommandMessage } from "./ContextHandoffDelivery.ts";
import { withMessageReferences } from "./NotificationMailbox.ts";
import * as HumanPresenceService from "./HumanPresenceService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type { HierarchyPolicyService } from "./HierarchyPolicyService.ts";
import { isProviderCommand } from "./runOutput.ts";

export const restartSteerPrompt = Effect.fn("ProviderTurnStartService.restartSteerPrompt")(
  function* (input: {
    readonly hierarchyPolicy?: HierarchyPolicyService["Service"] | undefined;
    readonly attempt: OrchestrationV2RunAttempt;
    readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
    readonly providerMessage: OrchestrationV2ConversationMessage;
    readonly manualResume: boolean;
    readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly deliveredAttemptIds?: ReadonlySet<OrchestrationV2RunAttempt["id"] | null>;
    readonly session: ProviderAdapterSessionRuntime;
  }) {
    const { attempt, providerMessage } = input;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const humanPresenceOption = yield* Effect.serviceOption(HumanPresenceService.HumanPresence);
    const presence = Option.isSome(humanPresenceOption)
      ? yield* humanPresenceOption.value.getThreadPresence(providerMessage.threadId)
      : null;
    const carriesMessages =
      attempt.reason === "steering_restart" &&
      !input.manualResume &&
      !isSlashCommandMessage(providerMessage) &&
      !isProviderCommand(providerMessage);
    const earlierAttempts = input.attempts.filter(
      (other) => other.runId === attempt.runId && other.attemptOrdinal < attempt.attemptOrdinal,
    );
    // The provider has the messages up to here, or the handoff to another provider thread has them.
    const lastKept = earlierAttempts.findLast(
      (other) =>
        input.deliveredAttemptIds?.has(other.id) === true ||
        other.providerThreadId !== attempt.providerThreadId,
    );
    const droppedNodes = earlierAttempts
      .filter((other) => other.attemptOrdinal > (lastKept?.attemptOrdinal ?? 0))
      .map((other) => other.rootNodeId);
    const droppedIds = (input.turnItems ?? []).flatMap((item) =>
      carriesMessages &&
      item.type === "user_message" &&
      droppedNodes.some((id) => id === item.nodeId) &&
      item.status === "completed" &&
      // A steer names its turn. Its own effect delivers it.
      item.providerTurnId === null &&
      !isSlashCommandMessage({ role: "user", text: item.text })
        ? [item.messageId]
        : [],
    );
    const messages = yield* store.getMessagesById(providerMessage.threadId, droppedIds);
    const dropped = droppedIds.flatMap((id) => {
      const message = messages.get(id);
      return message === undefined ? [] : [withMessageReferences(message, input.session, false)];
    });
    // Read after the interrupt settles so late receipts from the previous turn are visible.
    const carriedSteers =
      carriesMessages &&
      input.session.supportsRestartSteerReceipts?.() === true &&
      earlierAttempts.some(
        (previous) =>
          previous.attemptOrdinal === attempt.attemptOrdinal - 1 &&
          previous.providerInstanceId === attempt.providerInstanceId &&
          previous.providerThreadId === attempt.providerThreadId,
      )
        ? (yield* store.getThreadRecords(providerMessage.threadId, ["turnItems"], {
            turnItemTypes: ["user_message"],
            turnItemStatuses: ["pending"],
            turnItemRunIds: [attempt.runId],
          })).turnItems
            .flatMap((item) =>
              item.type === "user_message" &&
              item.providerThreadId === attempt.providerThreadId &&
              item.messageId !== providerMessage.id &&
              !item.textOmitted &&
              !isSlashCommandMessage({ role: "user", text: item.text }) &&
              (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
                ? [withMessageReferences(item, input.session, false)]
                : [],
            )
            .toSorted((a, b) => a.ordinal - b.ordinal)
        : [];
    const promptMessages = [...dropped, ...carriedSteers, providerMessage];
    const providerMessageEnvelope = resolveMessageEnvelope(providerMessage);
    // Provider control commands (/compact, /logout, /goal) are parsed verbatim by adapters only for
    // human turns or server-initiated idle compaction so non-human text cannot bypass envelope escaping.
    if (
      promptMessages.length === 1 &&
      isProviderCommand(providerMessage) &&
      (providerMessageEnvelope.origin === "human" || providerMessage.idleCompaction !== undefined)
    ) {
      return {
        promptText: projectComposerContextForProvider({
          text: providerMessage.text,
          records: providerMessage.context?.records ?? [],
        }),
        envelopePrefixLength: 0,
        promptAttachments: providerMessage.attachments,
        carriedSteerMessageIds: [],
        policyAccepted: undefined,
      };
    }
    const policy =
      input.hierarchyPolicy === undefined
        ? undefined
        : yield* input.hierarchyPolicy.forProvider(providerMessage.threadId).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("Could not read inherited policy.", error),
            ),
            Effect.orElseSucceed(() => undefined),
          );
    let envelopePrefixLength = 0;
    const parts: Array<string> = [];
    let offset = 0;
    for (let index = 0; index < promptMessages.length; index += 1) {
      const part = promptMessages[index]!;
      const body = projectComposerContextForProvider({
        text: part.text,
        records: part.context?.records ?? [],
      });
      const messageId = "messageId" in part ? part.messageId : part.id;
      const formatted = formatTurnMessageWithEnvelopeDetails({
        text: body,
        inheritedPolicy: index === promptMessages.length - 1 ? policy?.inheritedPolicy : undefined,
        envelope: resolveMessageEnvelope(part),
        presence,
        messageId,
      });
      const label =
        part.createdBy === "user" && promptMessages[index - 1]?.createdBy === "agent"
          ? "User message:\n"
          : "";
      const rendered = `${label}${formatted.promptText}`;
      if (index === promptMessages.length - 1) {
        envelopePrefixLength = offset + label.length + formatted.prefixLength;
      }
      parts.push(rendered);
      offset += rendered.length + 2;
    }
    const promptText = parts.join("\n\n");
    const promptAttachments = promptMessages.flatMap((part) => part.attachments);
    return {
      promptText,
      envelopePrefixLength,
      promptAttachments,
      policyAccepted: policy?.accepted,
      carriedSteerMessageIds: carriedSteers.map((steer) => steer.messageId),
    };
  },
);
