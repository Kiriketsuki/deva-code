import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessWriteScope,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  mcpClientScopes,
} from "./auth.ts";
import { PeerLinkLinkPairingInput } from "./peerLink.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS, type BotRpcMethod } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
/** Scopes for the governance RPCs. Deciding approvals and the kill switch need settings write. */
const GOVERNANCE_RPC_SCOPES = {
  [WS_METHODS.governanceMergeAuthorize]: AuthOrchestrationOperateScope,
  [WS_METHODS.governanceMergeExecute]: AuthOrchestrationOperateScope,
  [WS_METHODS.governanceMergeRevert]: AuthOrchestrationOperateScope,
  [WS_METHODS.governanceApprovalsList]: AuthOrchestrationReadScope,
  // Deciding an approval releases a merge into a protected branch, a settings-level authority.
  [WS_METHODS.governanceApprovalsDecide]: AuthSettingsWriteScope,
  [WS_METHODS.governanceBranchProtectionCheck]: AuthOrchestrationReadScope,
  [WS_METHODS.governanceKillSwitchSet]: AuthSettingsWriteScope,
  [WS_METHODS.governanceEventsSubscribe]: AuthOrchestrationReadScope,
} as const satisfies Readonly<Record<string, AuthEnvironmentScope>>;

const botScopes = {
  [WS_METHODS.botsCounts]: AuthOrchestrationReadScope,
  [WS_METHODS.botsList]: AuthOrchestrationReadScope,
  [WS_METHODS.botsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.botsInbox]: AuthOrchestrationReadScope,
  [WS_METHODS.botsListInvocations]: AuthOrchestrationReadScope,
  [WS_METHODS.botsGet]: AuthOrchestrationReadScope,
  [WS_METHODS.botsListOwners]: AuthOrchestrationReadScope,
  [WS_METHODS.botsGetDirective]: AuthOrchestrationReadScope,
  [WS_METHODS.botsGetInvocation]: AuthOrchestrationReadScope,
  [WS_METHODS.botsGetAction]: AuthOrchestrationReadScope,
  [WS_METHODS.botsAudit]: AuthOrchestrationReadScope,
  [WS_METHODS.botsReceipt]: AuthOrchestrationReadScope,
  [WS_METHODS.botsSend]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsStop]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsResetConversation]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsRetry]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsDirectOwner]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsPreview]: AuthSettingsWriteScope,
  [WS_METHODS.botsCreate]: AuthSettingsWriteScope,
  [WS_METHODS.botsUpdate]: AuthSettingsWriteScope,
  [WS_METHODS.botsSetState]: AuthSettingsWriteScope,
  [WS_METHODS.botsPauseAll]: AuthSettingsWriteScope,
  [WS_METHODS.botsLinkOwner]: AuthSettingsWriteScope,
  [WS_METHODS.botsUnlinkOwner]: AuthSettingsWriteScope,
  [WS_METHODS.botsDecide]: AuthOrchestrationOperateScope,
  [WS_METHODS.botsMemoryList]: AuthOrchestrationReadScope,
  [WS_METHODS.botsMemoryGet]: AuthOrchestrationReadScope,
  [WS_METHODS.botsMemorySave]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemoryEdit]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemoryRetire]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemoryReactivate]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemorySetPolicy]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemoryConfirm]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemoryClear]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemoryPurge]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemoryExport]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemoryRestore]: AuthSettingsWriteScope,
  [WS_METHODS.botsMemoryProvisionEmpty]: AuthSettingsWriteScope,
} as const satisfies Record<BotRpcMethod, AuthEnvironmentScope>;

export const ACTIVE_CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.serverMoneySummary]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverMoneyUpdate]: AuthSettingsWriteScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // The agent's commands can read the stored key, as they can read what a sent message names.
  [WS_METHODS.secretsStorePasted]: AuthOrchestrationOperateScope,
  [WS_METHODS.secretsClassifyPasted]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionEngineEvaluate]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionEngineRecordFeedback]: AuthOrchestrationOperateScope,
  [WS_METHODS.decisionEngineTestConnection]: AuthProvidersManageScope,
  [WS_METHODS.decisionEngineStatus]: AuthOrchestrationReadScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.skillsRegistryList]: AuthOrchestrationReadScope,
  [WS_METHODS.skillsRootsUpdate]: AuthSettingsWriteScope,
  [WS_METHODS.skillsRead]: AuthFilesystemReadScope,
  [WS_METHODS.serverSetHumanPresence]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsRefreshWatch]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  [WS_METHODS.hierarchyBroadcastSend]: AuthOrchestrationOperateScope,
  [WS_METHODS.hierarchyPolicySet]: AuthOrchestrationOperateScope,
  [WS_METHODS.hierarchyPolicyClear]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadConstitutionGet]: AuthOrchestrationReadScope,
  [WS_METHODS.threadConstitutionUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadAnswerer]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadConstitutionSyncDefault]: AuthOrchestrationOperateScope,
  ...GOVERNANCE_RPC_SCOPES,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  // Finding or restoring an owner account rule writes to serverSettings.sourceControlHosts.
  [WS_METHODS.sourceControlFindAccount]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlRestoreAccountRule]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsApplyEdits]: AuthOrchestrationOperateScope,
  [WS_METHODS.priorityQuotaSetGroupPriority]: AuthOrchestrationOperateScope,
  [WS_METHODS.priorityQuotaApplyReroute]: AuthOrchestrationOperateScope,
  [WS_METHODS.priorityQuotaDismissReroute]: AuthOrchestrationOperateScope,
  [WS_METHODS.coordinatorQueuesAnswerNeedsYouBatch]: AuthOrchestrationOperateScope,
  [WS_METHODS.awayAlertsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.awayDigestSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.awayDigestGet]: AuthOrchestrationReadScope,
  [WS_METHODS.awayDigestAck]: AuthOrchestrationOperateScope,
  [WS_METHODS.coordinatorQueuesResolveNeedsYou]: AuthOrchestrationOperateScope,
  [WS_METHODS.coordinatorQueuesDismissNeedsYou]: AuthOrchestrationOperateScope,
  [WS_METHODS.coordinatorQueuesOverrideDecision]: AuthOrchestrationOperateScope,
  [WS_METHODS.coordinatorQueuesResolveWait]: AuthOrchestrationOperateScope,
  [WS_METHODS.coordinatorQueuesRetrySteer]: AuthOrchestrationOperateScope,
  [WS_METHODS.handheldCompactionStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.handheldCompactionRetryExtract]: AuthOrchestrationOperateScope,
  [WS_METHODS.handheldCompactionMutate]: AuthOrchestrationOperateScope,
  [WS_METHODS.handheldCompactionConfirmReseed]: AuthOrchestrationOperateScope,
  [WS_METHODS.handheldCompactionCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.swarmBoardGet]: AuthOrchestrationReadScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.sendQueuedMessages]: AuthOrchestrationOperateScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  // Moving a thread ends its work here and starts it on the linked environment.
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  [WS_METHODS.externalImportLocalT3Import]: AuthOrchestrationOperateScope,
  [WS_METHODS.externalImportPeerImport]: AuthOrchestrationOperateScope,
  [WS_METHODS.memoryFactUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.memoryFactRetire]: AuthOrchestrationOperateScope,
  [WS_METHODS.memoryFactLink]: AuthOrchestrationOperateScope,
  [WS_METHODS.memoryFactUnlink]: AuthOrchestrationOperateScope,
  [WS_METHODS.memorySimCite]: AuthOrchestrationOperateScope,
  [WS_METHODS.memorySimPredict]: AuthOrchestrationOperateScope,
  [WS_METHODS.memorySimObserve]: AuthOrchestrationOperateScope,
  [WS_METHODS.memoryProblemMerge]: AuthOrchestrationOperateScope,
  [WS_METHODS.memorySirkeOpen]: AuthOrchestrationOperateScope,
  [WS_METHODS.memorySirkeVerdict]: AuthOrchestrationOperateScope,
  [WS_METHODS.memorySirkeSpoke]: AuthOrchestrationOperateScope,
  [WS_METHODS.memorySirkeCompare]: AuthOrchestrationOperateScope,
  [WS_METHODS.memorySirkeDecide]: AuthOrchestrationOperateScope,
  [WS_METHODS.memorySirkeEscalate]: AuthOrchestrationOperateScope,
  [WS_METHODS.memoryGitSync]: AuthSourceControlWriteScope,
} as const;

export const CLIENT_GUARDED_RPC_SCOPES = {
  ...ACTIVE_CLIENT_GUARDED_RPC_SCOPES,
  ...botScopes,
} as const;

export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodeLinkPairing = Schema.decodeUnknownSync(PeerLinkLinkPairingInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (Object.hasOwn(botScopes, method)) {
    const scope = botScopes[method as BotRpcMethod];
    if (scope === AuthSettingsWriteScope) return [AuthOrchestrationOperateScope, scope];
    switch (method) {
      case WS_METHODS.botsGet:
      case WS_METHODS.botsListOwners:
      case WS_METHODS.botsGetDirective:
      case WS_METHODS.botsGetInvocation:
      case WS_METHODS.botsGetAction:
      case WS_METHODS.botsAudit:
      case WS_METHODS.botsReceipt:
      case WS_METHODS.botsMemoryList:
      case WS_METHODS.botsMemoryGet:
        return [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];
      // The service resolves the decision target and checks its additional rights at commit.
      default:
        return [scope];
    }
  }
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  // Handing out access takes holding it: the caller gets back a credential it can spend itself.
  if (method === WS_METHODS.peerLinksPairLink && input !== undefined) {
    const held = mcpClientScopes(decodeLinkPairing(input).access);
    return [AuthAccessWriteScope, ...held];
  }
  // Checking a secret source resolves a caller-named reference and applies it to providers.
  if (method === WS_METHODS.serverCheckSecretSource) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
