import {
  broadcastPreviewState,
  broadcastPreviewMessage,
  broadcastReasons,
  broadcastTotals,
} from "@deva/client-runtime/state/hierarchy";
import type {
  EnvironmentId,
  HierarchyBroadcastPreviewInput,
  HierarchyBroadcastRoot,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { create } from "zustand";
import { randomUUID } from "../lib/utils";
import { hierarchyEnvironment } from "../state/hierarchy";
import { useDebouncedValue } from "../state/queries";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { DialogWindow } from "./DialogWindow";
import { HierarchyPolicyEditor } from "./HierarchyPolicyEditor";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";
import { Textarea } from "./ui/textarea";
import { toastManager } from "./ui/toast";
import { Toggle, ToggleGroup } from "./ui/toggle-group";

type Request = {
  mode: "broadcast" | "policy";
  environmentId: EnvironmentId;
  root: HierarchyBroadcastRoot;
  title: string;
};
const useRequest = create<{ request: (Request & { key: string }) | null }>(() => ({
  request: null,
}));
export function openHierarchyDialog(request: Request) {
  useRequest.setState({ request: { ...request, key: randomUUID() } });
}

export function HierarchyDialogHost() {
  const gt = useGT();
  const request = useRequest((s) => s.request);
  if (!request) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      {request.mode === "broadcast" ? (
        <HierarchyBroadcastDialog {...request} broadcastId={request.key} close={close} />
      ) : (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{gt`Group policy`}</DialogTitle>
              <DialogDescription>{request.title}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <HierarchyPolicyEditor environmentId={request.environmentId} target={request.root} />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
    </DialogWindow>
  );
}

export function HierarchyBroadcastDialog({
  environmentId,
  root,
  title,
  broadcastId,
  close,
  environment = hierarchyEnvironment,
}: Omit<Request, "mode"> & {
  broadcastId: string;
  close: () => void;
  environment?: typeof hierarchyEnvironment;
}) {
  const gt = useGT();
  const m = useMessages();
  const [text, setText] = useState("");
  const [input, setInput] = useState<HierarchyBroadcastPreviewInput>({
    root,
    scope: "direct_children",
    delivery: "steer_active_only",
    includeSettled: false,
  });
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const locked = sending || failed;
  const debounced = useDebouncedValue(input, 250);
  const query = useEnvironmentQuery(environment.preview({ environmentId, input: debounced }));
  const preview = input === debounced && query.isSuccess && !query.isPending ? query.data : null;
  const permitted = useAtomValue(environment.send.permissionAtom(environmentId));
  const send = useAtomCommand(environment.send, { reportFailure: false });
  const { count, skipped, canSend } = broadcastPreviewState(
    text,
    preview,
    sending || !permitted,
    failed,
  );
  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    const result = await send({
      environmentId,
      input: { ...input, broadcastId, text: text.trim() },
    });
    setSending(false);
    if (result._tag !== "Success") {
      setFailed(true);
      return;
    }
    const totals = broadcastTotals(result.value);
    toastManager.add({
      type: totals.failed ? "error" : "success",
      title: gt`Delivered to ${{ count: totals.delivered }} threads, ${{ skipped: totals.skipped }} skipped, ${{ failed: totals.failed }} failed`,
    });
    close();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Broadcast to active children`}</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4 text-sm">
            <label className="grid gap-1.5">
              <span className="flex justify-between">
                {gt`Message`}
                <span className="text-xs text-muted-foreground tabular-nums">
                  {text.length}/4000
                </span>
              </span>
              <Textarea
                aria-label={gt`Message`}
                rows={4}
                disabled={locked}
                maxLength={4000}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <div className="grid gap-1.5">
              {gt`Scope`}
              <ToggleGroup
                aria-label={gt`Scope`}
                variant="segmented"
                disabled={locked}
                value={[input.scope]}
                onValueChange={([scope]) => {
                  if (scope === "direct_children" || scope === "all_descendants")
                    setInput({ ...input, scope });
                }}
              >
                <Toggle value="direct_children">{gt`Direct children`}</Toggle>
                <Toggle value="all_descendants">{gt`All descendants`}</Toggle>
              </ToggleGroup>
            </div>
            <div className="grid gap-1.5">
              {gt`Delivery`}
              <ToggleGroup
                aria-label={gt`Delivery`}
                variant="segmented"
                disabled={locked}
                value={[input.delivery]}
                onValueChange={([delivery]) => {
                  if (delivery === "steer_active_only" || delivery === "queue_next_turn")
                    setInput({ ...input, delivery });
                }}
              >
                <Toggle value="steer_active_only">{gt`Steer active only`}</Toggle>
                <Toggle value="queue_next_turn">{gt`Queue next turn`}</Toggle>
              </ToggleGroup>
            </div>
            <label className="flex items-center gap-2">
              <Checkbox
                disabled={locked}
                checked={input.includeSettled}
                onCheckedChange={(includeSettled) => setInput({ ...input, includeSettled })}
              />
              {gt`Include settled threads`}
            </label>
            <div aria-live="polite">
              {preview ? (
                m(broadcastPreviewMessage(count, skipped))
              ) : query.error && input === debounced ? (
                <Button
                  variant="outline"
                  onClick={query.refresh}
                >{gt`Could not load recipients. Retry`}</Button>
              ) : (
                gt`Checking recipients…`
              )}
            </div>
            {preview && (
              <ul className="max-h-40 overflow-y-auto text-xs">
                {preview.recipients.map((row) => (
                  <li className="truncate py-1" key={row.threadId}>
                    {row.title}
                  </li>
                ))}
                {preview.skipped.map((row) => (
                  <li
                    className="flex justify-between gap-2 py-1 text-muted-foreground"
                    key={row.threadId}
                  >
                    <span className="truncate">{row.title}</span>
                    <span className="shrink-0">{m(broadcastReasons[row.reason])}</span>
                  </li>
                ))}
              </ul>
            )}
            {failed && (
              <p role="alert">{gt`Could not confirm delivery. Retry to resume the same broadcast.`}</p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={sending} onClick={close}>{gt`Cancel`}</Button>
          <Button disabled={!canSend} onClick={() => void submit()}>
            {sending ? gt`Sending…` : failed ? gt`Retry` : gt`Send`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
