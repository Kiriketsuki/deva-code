import {
  memoryActions,
  memoryNotice,
  type MemoryPreview,
  type MemoryMethod,
} from "@deva/client-runtime/state/bots";
import type {
  BotFact,
  BotFactDetail,
  BotInvocationDetail,
  BotReason,
  RunId,
} from "@deva/contracts";
import { RegistryContext, useAtomValue, useAtomSubscribe } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { use, useState } from "react";
import { BotMessage, More, operationLabels } from "./BotControls";
import { validText } from "./BotEditor";
import type { ProfileProps } from "./BotOwners";
import { commandId } from "./botState";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Dialog, DialogPopup, DialogPanel, DialogTitle } from "../ui/dialog";
function Entry({
  label,
  value,
  change,
}: {
  label: string;
  value: string;
  change: (text: string) => void;
}) {
  return (
    <label className="grid gap-1 text-sm">
      {label}
      <Textarea
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}

type Actions = ReturnType<typeof memoryActions>;
type Props = ProfileProps & { actions: Actions };
type Notice = Parameters<Actions["finish"]>[0];

function Action({
  home,
  profile,
  method,
  label,
  disabled,
  press,
  danger,
}: ProfileProps & {
  method: MemoryMethod;
  label?: string;
  disabled?: boolean;
  press: () => void;
  danger?: boolean;
}) {
  const m = useMessages();
  const allowed = useAtomValue(home.permission(method));
  const { notice } = useAtomValue(memoryNotice(home, profile));
  if (!allowed || !profile.allowedActions.includes(method)) return null;
  const caption = label ?? m(operationLabels[method]!);
  return (
    <Button
      disabled={disabled || notice?.pending === true}
      size="sm"
      variant={danger ? "destructive" : "outline"}
      onClick={press}
    >
      {caption}
    </Button>
  );
}

function Recovery({ home, notice, actions }: Props & { notice: Notice }) {
  const [query] = useState(() => home.atoms.recover(notice.method, notice.commandId));
  const result = useAtomValue(query);
  useAtomSubscribe(query, (response) => {
    const receipt = response?.value;
    if (receipt && receipt.commandId === notice.commandId && receipt.outcome !== "uncertain")
      actions.finish({ method: notice.method, commandId: notice.commandId, receipt });
  });
  return result?.value ? null : <BotMessage reason={result?.error} />;
}

function Outcome(props: Props & { notice: Notice }) {
  const gt = useGT();
  const m = useMessages();
  const [attempt, setAttempt] = useState(0);
  const { method, receipt, error, pending } = props.notice;
  const uncertain = error === "execution_uncertain" || receipt?.outcome === "uncertain";
  const reason = error ?? receipt?.reason;
  const incomplete =
    method === "bots.memory.purge" &&
    receipt?.outcome === "uncertain" &&
    reason === "memory_unavailable";
  return (
    <div className="space-y-3">
      <p role="status">
        {m(operationLabels[method]!)} ·{" "}
        {pending
          ? gt`Waiting for the server…`
          : incomplete
            ? gt`Cleanup incomplete. The server revoked access, but files or managed backups may remain.`
            : uncertain
              ? gt`Outcome unknown. Check the receipt before you try again.`
              : receipt?.outcome === "applied"
                ? gt`The server applied this request.`
                : receipt?.outcome === "accepted"
                  ? gt`The server accepted this request.`
                  : gt`The server rejected this request.`}
      </p>
      {reason && !incomplete && <BotMessage reason={reason} />}
      {method === "bots.memory.purge" && receipt && (
        <p className="text-sm text-muted-foreground">{gt`Past messages, provider copies, external exports and unmanaged backups can remain.`}</p>
      )}
      {uncertain && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setAttempt(attempt + 1)}
        >{gt`Check receipt`}</Button>
      )}
      {uncertain && attempt > 0 && <Recovery key={attempt} {...props} />}
    </div>
  );
}

function FactEditor({ fact, ...props }: Props & { fact?: BotFactDetail }) {
  const gt = useGT();
  const [text, setText] = useState(fact?.text ?? "");
  const { run, start } = props.actions;
  const label = fact ? gt`Correct fact` : gt`New fact`;
  return (
    <div className="space-y-3">
      <Entry label={label} value={text} change={setText} />
      <Action
        {...props}
        method={fact ? "bots.memory.edit" : "bots.memory.save"}
        disabled={!validText(text, 2048) || text === fact?.text}
        press={() =>
          void (fact
            ? run("bots.memory.edit", {
                ...start(),
                factId: fact.factId,
                factRevision: fact.revision,
                text,
              })
            : run("bots.memory.save", { ...start(), text }))
        }
      />
    </div>
  );
}
function Detail({ fact, editable, ...props }: Props & { fact: BotFact; editable: boolean }) {
  const { views, actions } = props;
  const [query] = useState(() =>
    views.query("bots.memory.get", { ...actions.resource, factId: fact.factId }),
  );
  const result = useAtomValue(query);
  const item = result?.value;
  if (!item) return <BotMessage reason={result?.error} />;
  if (
    item.factId !== fact.factId ||
    item.audienceId !== fact.audienceId ||
    item.generation !== fact.generation ||
    item.revision !== fact.revision ||
    item.status !== "active"
  )
    return <BotMessage reason="revision_conflict" />;
  return (
    <div className="space-y-3">
      <p className="whitespace-pre-wrap rounded-lg bg-muted p-3">{item.text}</p>
      {editable && props.profile.allowedActions.includes("bots.memory.edit") && (
        <FactEditor {...props} fact={item} />
      )}
    </div>
  );
}

function Fact({ fact, editable, ...props }: Props & { fact: BotFact; editable: boolean }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { start, run } = props.actions;
  const retired = fact.status === "retired";
  const status = retired ? gt`Retired` : fact.status === "expired" ? gt`Expired` : gt`Active`;
  const method = retired ? "bots.memory.reactivate" : "bots.memory.retire";
  return (
    <article className="space-y-2 rounded-lg border p-3">
      <h3 className="font-medium">
        {fact.sourceKind === "private_auto" ? gt`Learned automatically` : gt`Saved manually`} ·{" "}
        {status}
      </h3>
      <p className="text-sm text-muted-foreground">{gt`Fact ${{ id: fact.factId }} · Revision ${{ revision: String(fact.revision) }}`}</p>
      <p className="text-sm text-muted-foreground">
        {fact.projectId ? gt`Project ${{ project: fact.projectId }}` : gt`All allowed projects`} ·{" "}
        {fact.sensitivity === "private" ? gt`Private` : gt`Sensitive`}
      </p>
      {fact.sourceRunId && (
        <p className="text-sm text-muted-foreground">{gt`Source run ${{ run: fact.sourceRunId }}`}</p>
      )}
      {fact.sourceRevision && (
        <p className="text-sm text-muted-foreground">{gt`Source message revision ${{ revision: String(fact.sourceRevision) }}`}</p>
      )}
      <p className="text-sm text-muted-foreground">
        {fact.expiresAt
          ? gt`Expires ${{ date: DateTime.toDateUtc(fact.expiresAt).toLocaleString() }}`
          : gt`No expiry`}
      </p>
      {fact.status === "active" && props.profile.allowedActions.includes("bots.memory.get") && (
        <>
          <Button size="sm" variant="outline" onClick={() => setOpen(!open)}>
            {open ? gt`Hide fact` : gt`Inspect fact`}
          </Button>
          {open && <Detail {...props} fact={fact} editable={editable} />}
        </>
      )}
      {editable && fact.status !== "expired" && (
        <Action
          {...props}
          method={method}
          press={() =>
            void run(method, { ...start(), factId: fact.factId, factRevision: fact.revision })
          }
        />
      )}
    </article>
  );
}

function Policy({ editable, ...props }: Props & { editable: boolean }) {
  const gt = useGT();
  const { revision, generation, learning, recall } = props.profile.resources.memory;
  const { start, run } = props.actions;
  const auto = learning === "private_auto";
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{gt`Generation ${{ generation: String(generation) }} · Memory revision ${{ revision: String(revision) }}`}</p>
      <p className="text-sm text-muted-foreground">
        {auto ? gt`Automatic learning on` : gt`Automatic learning off`} ·{" "}
        {recall ? gt`Recall on` : gt`Recall off`}
      </p>
      {editable && (
        <div className="flex flex-wrap gap-2">
          <Action
            {...props}
            method="bots.memory.setPolicy"
            label={auto ? gt`Stop learning` : gt`Start learning`}
            press={() =>
              void run("bots.memory.setPolicy", {
                ...start(),
                recall,
                learning: auto ? "off" : "private_auto",
              })
            }
          />
          <Action
            {...props}
            method="bots.memory.setPolicy"
            label={recall ? gt`Pause recall` : gt`Resume recall`}
            press={() =>
              void run("bots.memory.setPolicy", { ...start(), learning, recall: !recall })
            }
          />
        </div>
      )}
    </div>
  );
}
function Confirmation({
  preview,
  close,
  ...props
}: Props & { preview: MemoryPreview; close: () => void }) {
  const gt = useGT();
  const { method, input, scope } = preview;
  const title =
    method === "bots.memory.clear"
      ? gt`Confirm clear`
      : method === "bots.memory.purge"
        ? gt`Confirm purge`
        : gt`Confirm restore`;
  const copies = scope.backups.join(", ") || gt`None`;
  const confirm = () => {
    close();
    void props.actions.commit(preview);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup showCloseButton={false}>
        <DialogPanel>
          <div className="space-y-3 wrap-anywhere">
            <DialogTitle>{title}</DialogTitle>
            <p className="text-sm text-muted-foreground">
              {props.profile.name} ·{" "}
              {gt`Memory revision ${{ revision: String(input.expectedRevision) }}`}
            </p>
            <p className="text-sm text-muted-foreground">{gt`Generations: ${{ numbers: scope.generations.join(", ") }}`}</p>
            {method === "bots.memory.clear" ? (
              <p className="text-sm text-muted-foreground">{gt`Clear blocks the old generation and publishes a verified empty generation. The computer keeps disk files and previous chat transcripts.`}</p>
            ) : method === "bots.memory.purge" ? (
              <>
                <p className="text-sm text-muted-foreground">{gt`Purge revokes access first, then deletes the listed generations and their managed backups. You cannot undo this action.`}</p>
                <p className="text-sm text-muted-foreground">{gt`Managed backups: ${{ copies }}`}</p>
                <p className="text-sm text-muted-foreground">{gt`Past messages, provider copies, external exports and unmanaged backups can remain.`}</p>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">{gt`Source copy: ${{ copy: scope.backups.join(", ") }}`}</p>
                <p className="text-sm text-muted-foreground">{gt`Restore replaces the current memory with a new generation from this encrypted copy. Current revocations still apply.`}</p>
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                data-slot="dialog-action"
                variant="outline"
                onClick={close}
              >{gt`Cancel`}</Button>
              <Action {...props} method={method} danger press={confirm} />
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function Storage({ unavailable, ...props }: Props & { unavailable: boolean }) {
  const gt = useGT();
  const { home, profile, actions } = props;
  const { archiveId: storedId } = useAtomValue(memoryNotice(home, profile));
  const archiveId =
    profile.allowedActions.includes("bots.memory.restore") ||
    profile.allowedActions.includes("bots.memory.export")
      ? storedId
      : undefined;
  const [copy, setCopy] = useState(archiveId ?? "");
  const { generation } = actions.resource;
  const [end, setEnd] = useState(String(generation));
  const lastGeneration = Number(end);
  const invalidBatch =
    !Number.isSafeInteger(lastGeneration) || lastGeneration < 1 || lastGeneration > generation;
  const [preview, setPreview] = useState<MemoryPreview | BotReason | null>(null);
  const [waiting, setWaiting] = useState(false);
  const canConfirm =
    useAtomValue(home.permission("bots.memory.confirm")) &&
    profile.allowedActions.includes("bots.memory.confirm");
  const prepare = async (method: MemoryPreview["method"]) => {
    setWaiting(true);
    setPreview(await actions.preview(method, copy.trim(), lastGeneration));
    setWaiting(false);
  };
  return (
    <div className="space-y-3">
      <h3 className="font-medium">{gt`Storage and recovery`}</h3>
      {unavailable ? (
        <>
          <p className="text-sm text-muted-foreground">{gt`After purge, create an empty generation before you use memory again.`}</p>
          <Action
            {...props}
            method="bots.memory.provisionEmpty"
            press={() => void actions.run("bots.memory.provisionEmpty", actions.start())}
          />
        </>
      ) : (
        <>
          <Action
            {...props}
            method="bots.memory.export"
            press={() => void actions.run("bots.memory.export", actions.start())}
          />
          {archiveId && <p role="status">{gt`Encrypted copy: ${{ copy: archiveId }}`}</p>}
          {canConfirm && profile.allowedActions.includes("bots.memory.restore") && (
            <>
              <Entry label={gt`Archive ID`} value={copy} change={setCopy} />
              <Action
                {...props}
                label={gt`Preview restore`}
                method="bots.memory.restore"
                disabled={waiting || !copy.trim() || copy.trim().length > 256}
                press={() => void prepare("bots.memory.restore")}
              />
            </>
          )}
        </>
      )}
      {canConfirm && profile.allowedActions.includes("bots.memory.purge") && generation > 64 && (
        <>
          <p>{gt`Purge covers up to 64 generations at a time. Choose the last generation in each group.`}</p>
          <Entry label={gt`Last generation to purge`} value={end} change={setEnd} />
        </>
      )}
      {canConfirm && (
        <div className="flex flex-wrap gap-2">
          {!unavailable && (
            <Action
              {...props}
              label={gt`Preview clear`}
              method="bots.memory.clear"
              disabled={waiting}
              press={() => void prepare("bots.memory.clear")}
            />
          )}
          <Action
            {...props}
            danger
            label={gt`Preview purge`}
            method="bots.memory.purge"
            disabled={waiting || invalidBatch}
            press={() => void prepare("bots.memory.purge")}
          />
        </div>
      )}
      {waiting && <BotMessage />}
      {typeof preview === "string" ? (
        <BotMessage reason={preview} />
      ) : (
        preview &&
        canConfirm && <Confirmation {...props} preview={preview} close={() => setPreview(null)} />
      )}
    </div>
  );
}

function Facts({ sourceRunId, ...props }: Props & { sourceRunId?: RunId }) {
  const gt = useGT();
  const { actions, home, profile, views } = props;
  const { notice, archiveId } = useAtomValue(memoryNotice(home, profile));
  const registry = use(RegistryContext);
  const editable = !sourceRunId;
  const [page] = useState(() =>
    views.pages("bots.memory.list", {
      ...actions.resource,
      ...(sourceRunId ? { sourceRunId } : {}),
      ...(profile.allowedActions.includes("bots.memory.reactivate")
        ? { includeRetired: true }
        : {}),
    }),
  );
  const result = useAtomValue(page.atom);
  if (!result?.value)
    return (
      <div className="space-y-3">
        <BotMessage reason={result?.error} />
        {editable && result?.error === "memory_unavailable" && <Storage {...props} unavailable />}
        {editable && notice && <Outcome {...props} key={notice.commandId} notice={notice} />}
        {result?.error && (
          <Button
            variant="outline"
            onClick={() => home.atoms.invalidate(registry)}
          >{gt`Refresh memory`}</Button>
        )}
      </div>
    );
  const items = result.value.items.filter(
    (f) =>
      f.generation === actions.resource.generation &&
      f.audienceId === profile.audienceId &&
      (!sourceRunId || f.sourceRunId === sourceRunId),
  );
  return (
    <div className="space-y-3">
      <Policy {...props} editable={editable} />
      {result.value.saveFailed && (
        <p role="status">{gt`The server could not save a fact. Check memory before you rely on it.`}</p>
      )}
      {editable && notice && <Outcome {...props} key={notice.commandId} notice={notice} />}
      {editable && profile.allowedActions.includes("bots.memory.save") && <FactEditor {...props} />}
      <h3 className="font-medium">{sourceRunId ? gt`Facts from this run` : gt`Saved facts`}</h3>
      {editable && (
        <p className="text-sm text-muted-foreground">{gt`Retirement stops recall immediately and blocks automatic revival. The history keeps the original text.`}</p>
      )}
      {!items.length && <p className="text-sm text-muted-foreground">{gt`No visible facts`}</p>}
      {items.map((fact) => (
        <Fact
          {...props}
          key={JSON.stringify([fact.factId, fact.revision])}
          fact={fact}
          editable={editable}
        />
      ))}
      <More page={page} cursor={result.value.nextCursor} />
      {editable && <Storage {...props} key={archiveId} unavailable={false} />}
    </div>
  );
}

export function BotMemory(props: ProfileProps) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const { home, profile } = props;
  const actions = memoryActions(home, profile, registry, commandId);
  return (
    <div className="space-y-3">
      <h3 className="font-medium">{gt`Private memory`}</h3>
      <Facts
        {...props}
        actions={actions}
        key={JSON.stringify([actions.resource, profile.allowedActions])}
      />
    </div>
  );
}
export function RunMemory({ detail, ...props }: ProfileProps & { detail: BotInvocationDetail }) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const { home, profile } = props;
  const actions = memoryActions(home, profile, registry, commandId);
  const sourceRunId = detail.execution?.runId;
  return (
    <div className="space-y-3">
      <h3 className="font-medium">{gt`Private memory`}</h3>
      {detail.reason === "memory_unavailable" && (
        <p role="status">{gt`The server could not access memory for this run.`}</p>
      )}
      {sourceRunId ? (
        <Facts
          {...props}
          actions={actions}
          key={JSON.stringify([actions.resource, profile.allowedActions, sourceRunId])}
          sourceRunId={sourceRunId}
        />
      ) : (
        <Policy {...props} actions={actions} editable={false} />
      )}
    </div>
  );
}
