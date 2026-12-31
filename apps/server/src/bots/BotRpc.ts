import { BotRpcGroup, WS_METHODS } from "@deva/contracts";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import type { BotViews } from "./BotViews.ts";

export function handlers(
  session: AuthenticatedSession,
  source: "web" | "mobile",
  views: BotViews["Service"],
) {
  const { service, chat, memory, decisions } = views;
  return BotRpcGroup.of({
    [WS_METHODS.botsCounts]: (input) => views.counts(session, input),
    [WS_METHODS.botsList]: (input) => views.list(session, input),
    [WS_METHODS.botsSubscribe]: (input) => views.subscribe(session, input),
    [WS_METHODS.botsGet]: (input) => views.profile(session, input),
    [WS_METHODS.botsListInvocations]: (input) => views.activity(session, input),
    [WS_METHODS.botsListOwners]: (input) => service.listOwners(session, input),
    [WS_METHODS.botsGetInvocation]: (input) => chat.getInvocation(session, input),
    [WS_METHODS.botsGetDirective]: (input) =>
      chat.getDirective(session, input.botId, input.invocationId),
    [WS_METHODS.botsGetAction]: (input) => decisions.getAction(session, input),
    [WS_METHODS.botsInbox]: (input) => decisions.inbox(session, input),
    [WS_METHODS.botsAudit]: (input) => service.audit(session, input),
    [WS_METHODS.botsReceipt]: (input) => service.receipt(session, input),
    [WS_METHODS.botsSend]: (input) => chat.send(session, source, input),
    [WS_METHODS.botsStop]: (input) => chat.stop(session, input),
    [WS_METHODS.botsResetConversation]: (input) => chat.resetConversation(session, source, input),
    [WS_METHODS.botsRetry]: (input) => chat.retry(session, source, input),
    [WS_METHODS.botsDirectOwner]: (input) => chat.directOwner(session, input),
    [WS_METHODS.botsPreview]: (input) => service.preview(session, input),
    [WS_METHODS.botsCreate]: (input) => service.create(session, input),
    [WS_METHODS.botsUpdate]: (input) => service.update(session, input),
    [WS_METHODS.botsSetState]: (input) =>
      input.state === "paused" ? chat.pause(session, input) : service.setState(session, input),
    [WS_METHODS.botsPauseAll]: (input) => service.pauseAll(session, input),
    [WS_METHODS.botsLinkOwner]: (input) => service.linkOwner(session, input),
    [WS_METHODS.botsUnlinkOwner]: (input) => chat.unlinkOwner(session, input),
    [WS_METHODS.botsDecide]: (input) => decisions.decide(session, input),
    [WS_METHODS.botsMemoryList]: (input) => memory.list(session, input),
    [WS_METHODS.botsMemoryGet]: (input) => memory.get(session, input),
    [WS_METHODS.botsMemorySave]: (input) => memory.save(session, input),
    [WS_METHODS.botsMemoryEdit]: (input) => memory.edit(session, input),
    [WS_METHODS.botsMemoryRetire]: (input) => memory.retire(session, input),
    [WS_METHODS.botsMemoryReactivate]: (input) => memory.reactivate(session, input),
    [WS_METHODS.botsMemorySetPolicy]: (input) => memory.setPolicy(session, input),
    [WS_METHODS.botsMemoryConfirm]: (input) => memory.confirm(session, input),
    [WS_METHODS.botsMemoryClear]: (input) => memory.clear(session, input),
    [WS_METHODS.botsMemoryPurge]: (input) => memory.purge(session, input),
    [WS_METHODS.botsMemoryExport]: (input) => memory.export(session, input),
    [WS_METHODS.botsMemoryRestore]: (input) => memory.restore(session, input),
    [WS_METHODS.botsMemoryProvisionEmpty]: (input) => memory.provisionEmpty(session, input),
  });
}
