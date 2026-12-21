import {
  WS_METHODS,
  type HierarchyBroadcastSkipReason,
  type HierarchyBroadcastPreviewResult,
  type HierarchyBroadcastSendResult,
} from "@deva/contracts";
import { msg } from "gt-i18n";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createAtomCommandScheduler,
} from "./runtime.ts";

export const broadcastReasons = {
  settled: msg("Settled"),
  archived: msg("Archived"),
  idle: msg("Idle"),
  human_turn: msg("Waiting for a person"),
  recipient_cap: msg("Recipient limit reached"),
  depth_cap: msg("Depth limit reached"),
  blocked_by_question: msg("Waiting for an answer"),
  moved: msg("Moved"),
  rejected: msg("Rejected"),
} satisfies Record<HierarchyBroadcastSkipReason, string>;

export function broadcastPreviewMessage(count: number, skipped: number) {
  return msg`Will deliver to ${{ count }} active threads; ${{ skipped }} skipped`;
}

export function broadcastPreviewState(
  text: string,
  preview: HierarchyBroadcastPreviewResult | null,
  busy: boolean,
  retry = false,
) {
  const count = preview?.recipientCount ?? 0;
  return {
    count,
    skipped: preview?.skippedTotal ?? 0,
    canSend: !busy && (retry || count > 0) && text.trim().length > 0 && text.length <= 4000,
  };
}

export function broadcastTotals({ counts, skippedTotal }: HierarchyBroadcastSendResult) {
  return {
    delivered: counts.queued + counts.started + counts.steered,
    skipped: skippedTotal,
    failed: counts.failed,
  };
}

export function createHierarchyEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  return {
    preview: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:hierarchy:preview",
      tag: WS_METHODS.hierarchyBroadcastPreview,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    send: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:hierarchy:send",
      tag: WS_METHODS.hierarchyBroadcastSend,
      scheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.broadcastId]),
      },
    }),
    read: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:hierarchy:read",
      tag: WS_METHODS.hierarchyPolicyRead,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    inherited: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:hierarchy:inherited",
      tag: WS_METHODS.hierarchyPolicyInherited,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    set: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:hierarchy:set",
      tag: WS_METHODS.hierarchyPolicySet,
    }),
    clear: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:hierarchy:clear",
      tag: WS_METHODS.hierarchyPolicyClear,
    }),
  };
}
