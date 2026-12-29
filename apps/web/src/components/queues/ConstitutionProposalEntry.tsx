import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  constitutionProposalHeading,
  constitutionProposalResult,
  type ConstitutionProposalItem,
} from "@deva/client-runtime/state/constitution-proposal";
import type { EnvironmentId } from "@deva/contracts";
import { useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { buildThreadRouteParams } from "~/threadRoutes";

/** A proposed Constitution in a list. Only the helper thread shows its lines and its buttons. */
export function ConstitutionProposalEntry({
  environmentId,
  item,
  onNavigateAway,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: ConstitutionProposalItem;
  readonly onNavigateAway?: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const sheetLayout = useRightPanelSheetLayout();
  const heading = messages(constitutionProposalHeading(item));
  const open = () => {
    const threadRef = scopeThreadRef(environmentId, item.threadId);
    const panels = useRightPanelStore.getState();
    // A panel over the chat would cover the proposal.
    if (sheetLayout || selectThreadRightPanelState(panels.byThreadKey, threadRef).maximized) {
      panels.close(threadRef);
    }
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
    onNavigateAway?.();
  };
  return (
    <article className="flex items-center gap-2 rounded-lg border border-border/80 bg-card p-3.5 shadow-xs">
      <h3 className="min-w-0 flex-1 wrap-anywhere font-medium text-foreground text-sm leading-snug">
        {heading}
      </h3>
      {item.status === "open" ? null : (
        <Badge size="sm" variant="secondary">
          {messages(constitutionProposalResult(item).result)}
        </Badge>
      )}
      <Button size="sm" variant="outline" aria-label={gt`Open: ${{ heading }}`} onClick={open}>
        <T context="verb, opens a thread">Open</T>
        <ArrowUpRightIcon aria-hidden />
      </Button>
    </article>
  );
}
