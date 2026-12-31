import { BotDecisionId, type EnvironmentId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { BotIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { SidebarUtilityItem } from "../sidebar/SidebarUtilityItem";
import { Button } from "../ui/button";
import { botHomeAtom, type Home, useBotActions } from "./botState";

const BotWorkspace = lazy(() => import("./BotWorkspace"));
function OpenWorkspace({ home }: { home: Home }) {
  const page = useAtomValue(home.page);
  return page ? (
    <Suspense fallback={null}>
      <BotWorkspace home={home} />
    </Suspense>
  ) : null;
}
export function BotHost() {
  const home = useAtomValue(botHomeAtom);
  return home ? (
    <OpenWorkspace key={JSON.stringify([home.homeEnvironmentId, home.principal])} home={home} />
  ) : null;
}
function BotBadge({ home, onClick }: { home: Home; onClick: () => void }) {
  const gt = useGT();
  const counts = useAtomValue(home.atoms.counts);
  const count = counts?.kind === "counts" ? counts.pendingDecisions : 0;
  return (
    <SidebarUtilityItem
      label={count ? gt`Bots, ${{ count: String(count) }} pending` : gt`Bots`}
      onClick={onClick}
      icon={
        <>
          <BotIcon />
          {count > 0 && (
            <span className="absolute end-0 top-0 rounded-full bg-primary px-1 text-3xs text-primary-foreground">
              {count}
            </span>
          )}
        </>
      }
    />
  );
}
export function BotSidebar({ close }: { close: () => void }) {
  const { home, open } = useBotActions();
  return home ? (
    <BotBadge
      home={home}
      onClick={() => {
        close();
        open({ kind: "directory" });
      }}
    />
  ) : null;
}
export function BotRequest({
  id,
  environmentId,
  close,
}: {
  id: string;
  environmentId: EnvironmentId;
  close?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { home, open } = useBotActions();
  if (!home?.capabilities?.nativeDecisions || environmentId !== home.homeEnvironmentId)
    return <p>{gt`Review this request on the Bot home.`}</p>;
  return (
    <Button
      variant="outline"
      onClick={() => {
        close?.();
        open({ kind: "inbox", decisionId: BotDecisionId.make(id) });
      }}
    >{gt`Review Bot request`}</Button>
  );
}
