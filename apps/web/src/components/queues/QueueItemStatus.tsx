import {
  QUEUE_ACTION_BUSY_LABELS,
  type QueueItemAction,
} from "@deva/client-runtime/state/queue-item-command";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useContext, useEffect, useId, type ReactNode } from "react";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import type { QueueItemSign } from "./useQueueItemSign";

interface ShownStatus {
  /** Joined by line breaks. */
  readonly itemKeys: string;
  /** A delivery row says how a retry failed. A form says how an answer or a dismissal failed. */
  readonly retry: boolean;
}
/** Each status on screen. The newest one is last. */
const shownStatusesAtom = Atom.make<ReadonlyMap<string, ShownStatus>>(new Map()).pipe(
  Atom.keepAlive,
);

interface Notice {
  readonly text: string;
  readonly retry: boolean;
  /** Every item of the command that failed. */
  readonly itemKeys: readonly string[];
}
const noticesAtom = Atom.make<ReadonlyMap<string, Notice>>(new Map()).pipe(Atom.keepAlive);

const holdsOneOf = (status: ShownStatus, itemKeys: readonly string[]) =>
  status.itemKeys.split("\n").some((key) => itemKeys.includes(key));

/** True when a card on screen can say the failure of this action. */
export const isQueueItemShown = (
  registry: AtomRegistry.AtomRegistry,
  itemKeys: readonly string[],
  action: QueueItemAction,
): boolean =>
  [...registry.get(shownStatusesAtom).values()].some(
    (status) => status.retry === (action === "retry") && holdsOneOf(status, itemKeys),
  );

/** Puts a failure text on each card that shows this action of the items, or takes it away. */
export function setQueueItemNotice(
  registry: AtomRegistry.AtomRegistry,
  itemKeys: readonly string[],
  action: QueueItemAction,
  text: string | null,
) {
  const retry = action === "retry";
  registry.update(
    noticesAtom,
    (all) =>
      new Map([
        ...[...all].filter(([key]) => !itemKeys.includes(key)),
        ...(text === null ? [] : itemKeys.map((key) => [key, { text, retry, itemKeys }] as const)),
      ]),
  );
}

/** The text below or above the controls of an item. It speaks each change one time. */
export function QueueItemStatus({
  itemKeys,
  sign,
  retry = false,
  className,
}: {
  itemKeys: readonly string[];
  sign: QueueItemSign | null;
  retry?: boolean;
  className?: string;
}) {
  const messages = useMessages();
  const registry = useContext(RegistryContext);
  const self = useId();
  const ownKeys = itemKeys.join("\n");
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- registers the mounted live region, so a result without one goes to a toast
  useEffect(() => {
    registry.update(
      shownStatusesAtom,
      (all) => new Map([...all, [self, { itemKeys: ownKeys, retry }]]),
    );
    return () =>
      registry.update(shownStatusesAtom, (all) => new Map([...all].filter(([id]) => id !== self)));
  }, [registry, self, ownKeys, retry]);
  const notice = useAtomValue(noticesAtom, (all) =>
    itemKeys.map((key) => all.get(key)).find((entry) => entry?.retry === retry),
  );
  // Two cards can show one command. Only the newest card of its items speaks. A list can hold
  // hundreds of cards, so a card with nothing to say does not search the others.
  const spokenKeys = sign?.itemKeys ?? notice?.itemKeys;
  const speaks = useAtomValue(
    shownStatusesAtom,
    (all) =>
      spokenKeys === undefined ||
      [...all].findLast(([, status]) => holdsOneOf(status, spokenKeys))?.[0] === self,
  );
  const busyText = sign?.busy ? messages(QUEUE_ACTION_BUSY_LABELS[sign.action]) : null;
  return (
    <div aria-live={speaks ? "polite" : "off"} className="text-xs">
      {notice && <p className={cn("text-destructive-foreground", className)}>{notice.text}</p>}
      {sign?.line ? (
        <p className={cn("text-muted-foreground", className)}>{sign.line}</p>
      ) : (
        <span className="sr-only">{busyText}</span>
      )}
    </div>
  );
}

/** Keeps room for both texts, so a button does not change its width when it gets busy. */
export function BusyLabel({
  action,
  busy,
  children,
}: {
  action: QueueItemAction;
  busy: boolean;
  children: ReactNode;
}) {
  const messages = useMessages();
  const layer = "relative col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5";
  // "Dismiss" shares a row with "Send answers" on a phone, so it can take almost no room more. It
  // has no fill, so its spinner can stand in the free space beside it.
  const narrow = action === "dismiss";
  return (
    <span className="inline-grid">
      <span className={cn(layer, busy && "invisible")}>{children}</span>
      <span className={cn(layer, narrow && "text-xs", !busy && "invisible")}>
        <span
          className={cn("inline-flex w-3.5 justify-center", narrow && "absolute end-full me-1")}
        >
          {busy && <Spinner size="sm" aria-hidden />}
        </span>
        {messages(QUEUE_ACTION_BUSY_LABELS[action])}
      </span>
    </span>
  );
}
