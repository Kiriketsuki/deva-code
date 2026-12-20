import { thrownErrorMessage } from "@deva/client-runtime/errors";
import {
  isMemoryFactRetired,
  memoryFactLabel,
  memoryProblemLabel,
  memoryWriteScope,
} from "@deva/client-runtime/state/memoryGraph";
import { squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import {
  KiokuFactId,
  KiokuLinkEndpointId,
  type EnvironmentId,
  type KiokuFact,
  type KiokuFactLink,
  type KiokuFactEdgeType,
  type KiokuMemoryGraphSnapshot,
} from "@deva/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  Link2Icon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useState } from "react";

import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  EDGE_TYPES,
  FACT_WRITE_TYPES,
  useMemoryLabels,
  type MemoryGraphState,
} from "./memoryDisplay";

export interface MemoryFactEditorPanelProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly fact: KiokuFact | null;
  readonly defaultAccount: string;
  readonly defaultRepo: string;
  readonly canUpsertFact: boolean;
  readonly canRetireFact: boolean;
  readonly canLinkFacts: boolean;
  readonly canUnlinkFacts: boolean;
  readonly memoryState: MemoryGraphState;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onSaved: (fact: KiokuFact) => void;
}

function linkKey(link: KiokuFactLink): string {
  return `${link.fromId}->${link.toId}:${link.edgeType}`;
}

export function MemoryFactEditorPanel({
  environmentId,
  snapshot,
  fact,
  defaultAccount,
  defaultRepo,
  canUpsertFact,
  canRetireFact,
  canLinkFacts,
  canUnlinkFacts,
  memoryState,
  onSelectNode,
  onSaved,
}: MemoryFactEditorPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const labels = useMemoryLabels();
  const idPrefix = useId();
  const upsertFact = useAtomCommand(memoryState.upsertFact, { reportFailure: false });
  const retireFact = useAtomCommand(memoryState.retireFact, { reportFailure: false });
  const linkFacts = useAtomCommand(memoryState.linkFacts, { reportFailure: false });
  const unlinkFacts = useAtomCommand(memoryState.unlinkFacts, { reportFailure: false });

  const [name, setName] = useState(fact === null ? "" : memoryFactLabel(fact));
  const [description, setDescription] = useState(fact?.description ?? "");
  const [body, setBody] = useState(fact?.body ?? "");
  const [bodyMode, setBodyMode] = useState<"write" | "preview">("write");
  const [factType, setFactType] = useState<string>(fact?.type ?? "project");
  const [account, setAccount] = useState(fact?.account ?? defaultAccount);
  const [repo, setRepo] = useState(fact?.repo ?? defaultRepo);
  const [retireReason, setRetireReason] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isRetiring, setIsRetiring] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);

  const retired = fact !== null && isMemoryFactRetired(fact);

  const linkTargets = [
    ...snapshot.facts
      .filter((candidate) => candidate.id !== fact?.id)
      .map((candidate) => ({
        id: candidate.id,
        label: `${candidate.id} · ${memoryFactLabel(candidate)}`,
      })),
    ...snapshot.problems.map((problem) => ({
      id: problem.id,
      label: `${problem.id} · ${memoryProblemLabel(problem)}`,
    })),
  ];

  const [linkTargetId, setLinkTargetId] = useState<string>(linkTargets[0]?.id ?? "");
  const [linkEdgeType, setLinkEdgeType] = useState<KiokuFactEdgeType>("relates_to");
  const [linkNote, setLinkNote] = useState("");
  const [isLinking, setIsLinking] = useState(false);
  const [unlinkingKey, setUnlinkingKey] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

  const effectiveLinkTargetId = linkTargets.some((target) => target.id === linkTargetId)
    ? linkTargetId
    : (linkTargets[0]?.id ?? "");
  const selectedTarget = linkTargets.find((target) => target.id === effectiveLinkTargetId);

  const nameById = new Map<string, string>();
  for (const item of snapshot.facts) nameById.set(item.id, memoryFactLabel(item));
  for (const item of snapshot.problems) nameById.set(item.id, memoryProblemLabel(item));

  const relatedLinks: ReadonlyArray<KiokuFactLink> =
    fact === null
      ? []
      : snapshot.factLinks.filter((link) => link.fromId === fact.id || link.toId === fact.id);

  const typeOptions = FACT_WRITE_TYPES.some((option) => option === factType)
    ? FACT_WRITE_TYPES.map((option) => String(option))
    : [factType, ...FACT_WRITE_TYPES.map((option) => String(option))];

  const writeSaveFailure = (
    error: Parameters<typeof squashAtomCommandFailure>[0],
    fallback: string,
  ) => {
    setSaveError(thrownErrorMessage(squashAtomCommandFailure(error), messages) ?? fallback);
  };

  const upsert = async (
    target: {
      readonly id?: string | undefined;
      readonly reactivate?: boolean;
      readonly name: string;
      readonly description: string;
      readonly type: string;
      readonly account: string;
      readonly repo: string;
    },
    nextBody: string,
  ) => {
    const writeType = FACT_WRITE_TYPES.find((option) => option === target.type);
    if (writeType === undefined) {
      setSaveError(
        gt`This fact type cannot be written. Pick user, project, reference or decision.`,
      );
      return null;
    }
    const trimmedDescription = target.description.trim();
    const result = await upsertFact({
      environmentId,
      input: {
        ...(target.id === undefined ? {} : { id: KiokuFactId.make(target.id) }),
        ...(target.reactivate ? { reactivate: true } : {}),
        type: writeType,
        name: target.name.trim(),
        ...(trimmedDescription.length === 0 ? {} : { description: trimmedDescription }),
        body: nextBody,
        ...memoryWriteScope(target.account, target.repo),
      },
    });
    if (result._tag === "Failure") {
      writeSaveFailure(result, gt`Failed to save fact.`);
      return null;
    }
    return result.value.fact;
  };

  const handleSave = async () => {
    if (name.trim().length === 0) {
      setSaveError(gt`Fact name is required.`);
      return;
    }
    setSaveError(null);
    setSaveStatus(null);
    setIsSaving(true);
    const saved = await upsert(
      { id: fact?.id, name, description, type: factType, account, repo },
      body,
    );
    setIsSaving(false);
    if (saved === null) return;
    setSaveStatus(fact === null ? gt`Fact created.` : gt`Changes saved.`);
    onSaved(saved);
    onSelectNode(saved.id);
  };

  const handleRetire = async () => {
    if (fact === null) return;
    if (retireReason.trim().length === 0) {
      setSaveError(gt`A reason is required to retire a fact.`);
      return;
    }
    setSaveError(null);
    setSaveStatus(null);
    setIsRetiring(true);
    const result = await retireFact({
      environmentId,
      input: { id: KiokuFactId.make(fact.id), reason: retireReason.trim() },
    });
    setIsRetiring(false);
    if (result._tag === "Failure") {
      writeSaveFailure(result, gt`Failed to retire fact.`);
      return;
    }
    setRetireReason("");
    setSaveStatus(gt`Fact retired.`);
    onSaved(result.value.fact);
  };

  const handleUnretire = async () => {
    if (fact === null) return;
    setSaveError(null);
    setSaveStatus(null);
    setIsRetiring(true);
    const restored = await upsert(
      {
        id: fact.id,
        reactivate: true,
        name: memoryFactLabel(fact),
        description: fact.description ?? "",
        type: fact.type,
        account: fact.account,
        repo: fact.repo,
      },
      fact.body,
    );
    setIsRetiring(false);
    if (restored === null) return;
    setSaveStatus(gt`Fact restored.`);
    onSaved(restored);
  };

  const handleAddLink = async () => {
    if (fact === null || effectiveLinkTargetId.length === 0) return;
    setLinkError(null);
    setIsLinking(true);
    const trimmedNote = linkNote.trim();
    const result = await linkFacts({
      environmentId,
      input: {
        fromId: KiokuLinkEndpointId.make(fact.id),
        toId: KiokuLinkEndpointId.make(effectiveLinkTargetId),
        edgeType: linkEdgeType,
        ...(trimmedNote.length === 0 ? {} : { note: trimmedNote }),
        ...memoryWriteScope(account, repo),
      },
    });
    setIsLinking(false);
    if (result._tag === "Failure") {
      setLinkError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt`Failed to add link.`,
      );
      return;
    }
    setLinkNote("");
  };

  const handleRemoveLink = async (link: KiokuFactLink) => {
    setLinkError(null);
    setUnlinkingKey(linkKey(link));
    const result = await unlinkFacts({
      environmentId,
      input: {
        fromId: KiokuLinkEndpointId.make(link.fromId),
        toId: KiokuLinkEndpointId.make(link.toId),
        edgeType: link.edgeType,
      },
    });
    setUnlinkingKey(null);
    if (result._tag === "Failure") {
      setLinkError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Failed to remove link.`,
      );
    }
  };

  const fieldsDisabled = !canUpsertFact || isSaving || isRetiring || retired;

  return (
    <div className="flex flex-col gap-4">
      {retired && fact?.retired ? (
        <p className="rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs text-foreground">
          <T>Retired:</T> {fact.retired}
        </p>
      ) : null}

      <div className="flex flex-col gap-1">
        <label htmlFor={`${idPrefix}-name`} className="text-xs font-medium text-muted-foreground">
          <T>Name</T>
        </label>
        <Input
          id={`${idPrefix}-name`}
          size="sm"
          value={name}
          disabled={fieldsDisabled}
          onChange={(event) => setName(event.target.value)}
          placeholder={gt`Short name of the memory fact`}
        />
      </div>

      <div className="flex flex-col gap-1">
        <label
          htmlFor={`${idPrefix}-description`}
          className="text-xs font-medium text-muted-foreground"
        >
          <T>Description</T>
        </label>
        <Input
          id={`${idPrefix}-description`}
          size="sm"
          value={description}
          disabled={fieldsDisabled}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={gt`One-line summary (optional)`}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`${idPrefix}-body`} className="text-xs font-medium text-muted-foreground">
            <T>Body (Markdown)</T>
          </label>
          <ToggleGroup
            variant="segmented"
            size="sm"
            aria-label={gt`Markdown editor mode`}
            value={[bodyMode]}
            onValueChange={(next) => {
              if (next[0] === "write" || next[0] === "preview") setBodyMode(next[0]);
            }}
          >
            <Toggle value="write">
              <T>Write</T>
            </Toggle>
            <Toggle value="preview">
              <T>Preview</T>
            </Toggle>
          </ToggleGroup>
        </div>

        {bodyMode === "write" ? (
          <Textarea
            id={`${idPrefix}-body`}
            size="sm"
            rows={6}
            value={body}
            disabled={fieldsDisabled}
            onChange={(event) => setBody(event.target.value)}
            placeholder={gt`Write details, rationale, or links in Markdown…`}
          />
        ) : (
          <div className="min-h-28 rounded-lg border border-border/70 bg-muted/20 p-3">
            {body.trim().length > 0 ? (
              <ChatMarkdown text={body} cwd={undefined} environmentId={environmentId} />
            ) : (
              <p className="text-xs text-muted-foreground">
                <T>Nothing to preview yet.</T>
              </p>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">
            <T>Type</T>
          </span>
          <Select
            value={factType}
            disabled={fieldsDisabled}
            onValueChange={(value) => {
              if (value !== null) setFactType(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Fact type`}>
              <SelectValue>{labels.factType(factType)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {typeOptions.map((option) => (
                <SelectItem key={option} value={option}>
                  {labels.factType(option)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor={`${idPrefix}-account`}
            className="text-xs font-medium text-muted-foreground"
          >
            <T>Account</T>
          </label>
          <Input
            id={`${idPrefix}-account`}
            size="sm"
            value={account}
            disabled={fieldsDisabled}
            onChange={(event) => setAccount(event.target.value)}
            placeholder={gt`personal`}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-repo`} className="text-xs font-medium text-muted-foreground">
            <T>Repo</T>
          </label>
          <Input
            id={`${idPrefix}-repo`}
            size="sm"
            value={repo}
            disabled={fieldsDisabled}
            onChange={(event) => setRepo(event.target.value)}
            placeholder={gt`deva-code`}
          />
        </div>
      </div>

      {saveError !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {saveError}
        </p>
      ) : null}
      {saveStatus !== null ? (
        <p role="status" className="text-xs text-success-foreground">
          {saveStatus}
        </p>
      ) : null}

      <div className="flex justify-end border-t border-border/60 pt-3">
        <Button size="sm" disabled={fieldsDisabled} onClick={() => void handleSave()}>
          {isSaving ? <T>Saving…</T> : fact === null ? <T>Create fact</T> : <T>Save changes</T>}
        </Button>
      </div>

      {fact !== null ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/15 p-2.5">
          {retired ? (
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="outline"
                disabled={!canUpsertFact || isRetiring}
                onClick={() => void handleUnretire()}
              >
                <ArchiveRestoreIcon />
                <T>Unretire fact</T>
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  value={retireReason}
                  disabled={!canRetireFact || isRetiring}
                  onChange={(event) => setRetireReason(event.target.value)}
                  aria-label={gt`Retire reason`}
                  placeholder={gt`Reason for retiring this fact…`}
                />
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={!canRetireFact || isRetiring || retireReason.trim().length === 0}
                onClick={() => void handleRetire()}
              >
                <ArchiveIcon />
                <T>Retire fact</T>
              </Button>
            </div>
          )}
        </div>
      ) : null}

      {fact !== null ? (
        <div className="flex flex-col gap-3 border-t border-border/60 pt-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Link2Icon className="size-3.5 text-muted-foreground" />
            <T>Links</T>
            <span className="font-mono text-muted-foreground">{`(${relatedLinks.length})`}</span>
          </div>

          {relatedLinks.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No explicit links yet.</T>
            </p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {relatedLinks.map((link) => {
                const outgoing = link.fromId === fact.id;
                const peerId = outgoing ? link.toId : link.fromId;
                const peerName = nameById.get(peerId) ?? peerId;
                const key = linkKey(link);
                return (
                  <li
                    key={key}
                    data-testid={`fact-link-row-${peerId}-${link.edgeType}`}
                    className="flex items-start justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {outgoing ? (
                          <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" />
                        ) : (
                          <ArrowLeftIcon className="size-3 shrink-0 text-muted-foreground" />
                        )}
                        <Badge variant="outline" size="sm">
                          {labels.edgeType(link.edgeType)}
                        </Badge>
                        <button
                          type="button"
                          onClick={() => onSelectNode(peerId)}
                          className="cursor-pointer truncate font-medium text-foreground underline-offset-2 hover:underline"
                        >
                          {`${peerId} · ${peerName}`}
                        </button>
                      </div>
                      {link.note ? <p className="mt-1 text-muted-foreground">{link.note}</p> : null}
                    </div>

                    <Button
                      size="icon-xs"
                      variant="ghost-destructive"
                      aria-label={gt`Remove link to ${{ id: peerId }}`}
                      disabled={!canUnlinkFacts || unlinkingKey === key}
                      onClick={() => void handleRemoveLink(link)}
                    >
                      <Trash2Icon />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}

          {linkTargets.length > 0 ? (
            <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/15 p-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    <T>Target node</T>
                  </span>
                  <Select
                    value={effectiveLinkTargetId}
                    disabled={!canLinkFacts || isLinking}
                    onValueChange={(value) => {
                      if (value !== null) setLinkTargetId(value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Link target`}>
                      <SelectValue>{selectedTarget?.label ?? effectiveLinkTargetId}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {linkTargets.map((target) => (
                        <SelectItem key={target.id} value={target.id}>
                          {target.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    <T>Relationship</T>
                  </span>
                  <Select
                    value={linkEdgeType}
                    disabled={!canLinkFacts || isLinking}
                    onValueChange={(value) => {
                      const next = EDGE_TYPES.find((option) => option === value);
                      if (next !== undefined) setLinkEdgeType(next);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Link relationship`}>
                      <SelectValue>{labels.edgeType(linkEdgeType)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {EDGE_TYPES.map((option) => (
                        <SelectItem key={option} value={option}>
                          {labels.edgeType(option)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <Input
                    size="sm"
                    value={linkNote}
                    disabled={!canLinkFacts || isLinking}
                    onChange={(event) => setLinkNote(event.target.value)}
                    placeholder={gt`Optional note explaining the link…`}
                  />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canLinkFacts || isLinking || effectiveLinkTargetId.length === 0}
                  onClick={() => void handleAddLink()}
                >
                  <PlusIcon />
                  <T>Add link</T>
                </Button>
              </div>
            </div>
          ) : null}

          {linkError !== null ? (
            <p role="alert" className="text-xs text-destructive">
              {linkError}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
