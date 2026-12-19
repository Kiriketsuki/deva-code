import { thrownErrorMessage } from "@deva/client-runtime/errors";
import { squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import {
  KiokuAttemptId,
  KiokuFactId,
  KiokuLinkEndpointId,
  KiokuProblemId,
  type EnvironmentId,
  type KiokuAttempt,
  type KiokuAttemptVerdict,
  type KiokuFact,
  type KiokuFactLink,
  type KiokuFactLinkEdgeType,
  type KiokuFactType,
  type KiokuMemoryGraphSnapshot,
  type KiokuProblem,
  type KiokuSirkeLoop,
  type KiokuSirkeRecord,
  type KiokuSirkeRecordStatus,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CombineIcon,
  Link2Icon,
  PlusIcon,
  ScaleIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import type { memoryGraphEnvironment } from "~/state/memoryGraph";
import { useAtomCommand } from "~/state/use-atom-command";

type MemoryGraphState = typeof memoryGraphEnvironment;
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export type MemoryDrawerMode =
  | { readonly kind: "create-fact" }
  | { readonly kind: "node"; readonly nodeId: string };

const FACT_TYPE_OPTIONS: ReadonlyArray<{
  readonly value: KiokuFactType;
  readonly label: string;
}> = [
  { value: "decision", label: msg("Decision") },
  { value: "project", label: msg("Project") },
  { value: "reference", label: msg("Reference") },
  { value: "user", label: msg("User") },
];

const EDGE_TYPE_OPTIONS: ReadonlyArray<{
  readonly value: KiokuFactLinkEdgeType;
  readonly label: string;
}> = [
  { value: "relates_to", label: msg("Relates to") },
  { value: "supersedes", label: msg("Supersedes") },
  { value: "contradicts", label: msg("Contradicts") },
  { value: "belongs_to", label: msg("Belongs to") },
];

const VERDICT_OPTIONS: ReadonlyArray<{
  readonly value: KiokuAttemptVerdict;
  readonly label: string;
}> = [
  { value: "pass", label: msg("Pass") },
  { value: "fail", label: msg("Fail") },
  { value: "partial", label: msg("Partial") },
  { value: "inconclusive", label: msg("Inconclusive") },
];

function sirkeStatusBadgeVariant(
  status: KiokuSirkeRecordStatus,
): "success" | "error" | "warning" | "info" | "secondary" {
  switch (status) {
    case "winner":
    case "go":
    case "passed":
    case "merged-in":
      return "success";
    case "pruned":
    case "no-go":
    case "failed":
    case "closed":
      return "error";
    case "escalated":
    case "parked":
      return "warning";
    case "running":
    case "open":
      return "info";
  }
}

function attemptBadgeVariant(
  attempt: KiokuAttempt,
): "success" | "error" | "warning" | "info" | "secondary" {
  if (attempt.status === "pending") return "warning";
  switch (attempt.verdict) {
    case "pass":
      return "success";
    case "fail":
      return "error";
    case "partial":
      return "info";
    default:
      return "secondary";
  }
}

function formatScores(scores: Readonly<Record<string, number>> | undefined): string {
  if (scores === undefined) return "-";
  const entries = Object.entries(scores);
  if (entries.length === 0) return "-";
  return entries.map(([key, value]) => `${key}: ${value}`).join(" · ");
}

function keyedLines(
  prefix: string,
  items: ReadonlyArray<string>,
): ReadonlyArray<{ readonly key: string; readonly text: string }> {
  const counts = new Map<string, number>();
  return items.map((text) => {
    const seen = (counts.get(text) ?? 0) + 1;
    counts.set(text, seen);
    return { key: `${prefix}:${text}:${seen}`, text };
  });
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

interface HumanJudgeFormProps {
  readonly environmentId: EnvironmentId;
  readonly attempt: KiokuAttempt;
  readonly canObserve: boolean;
  readonly memoryState: MemoryGraphState;
}

function HumanJudgeForm({ environmentId, attempt, canObserve, memoryState }: HumanJudgeFormProps) {
  const gt = useGT();
  const messages = useMessages();
  const idPrefix = useId();
  const observeAttempt = useAtomCommand(memoryState.observeAttempt, {
    reportFailure: false,
  });

  const [judge, setJudge] = useState("human");
  const [verdict, setVerdict] = useState<KiokuAttemptVerdict>("pass");
  const [evidence, setEvidence] = useState("");
  const [passedInput, setPassedInput] = useState("");
  const [totalInput, setTotalInput] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const selectedVerdictOption = VERDICT_OPTIONS.find((option) => option.value === verdict);

  const handleSubmit = async () => {
    const trimmedJudge = judge.trim();
    const trimmedEvidence = evidence.trim();
    if (trimmedJudge.length === 0) {
      setErrorMessage(gt`An independent judge name is required.`);
      return;
    }
    if (trimmedJudge.toLowerCase() === attempt.author.trim().toLowerCase()) {
      setErrorMessage(gt`The judge cannot be the same as the attempt author.`);
      return;
    }
    if (trimmedEvidence.length === 0) {
      setErrorMessage(gt`Observation evidence cannot be empty.`);
      return;
    }

    const passed = parseOptionalNumber(passedInput);
    const total = parseOptionalNumber(totalInput);
    setErrorMessage(null);
    setIsSubmitting(true);

    const result = await observeAttempt({
      environmentId,
      input: {
        attempt_id: KiokuAttemptId.make(attempt.id),
        judge: trimmedJudge,
        verdict,
        evidence: trimmedEvidence,
        ...(passed === undefined ? {} : { passed }),
        ...(total === undefined ? {} : { total }),
      },
    });
    setIsSubmitting(false);

    if (result._tag === "Failure") {
      setErrorMessage(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Failed to submit attempt judgment.`,
      );
    }
  };

  return (
    <div
      data-testid={`human-judge-form-${attempt.id}`}
      className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <ScaleIcon className="size-3.5 text-muted-foreground" />
          <T>Human judge</T>
        </div>
        {!canObserve ? (
          <Badge variant="secondary" size="sm">
            <T>Read-only</T>
          </Badge>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-judge`} className="text-xs text-muted-foreground">
            <T>Judge</T>
          </label>
          <Input
            id={`${idPrefix}-judge`}
            size="sm"
            value={judge}
            disabled={!canObserve || isSubmitting}
            onChange={(event) => setJudge(event.target.value)}
            placeholder={gt`human`}
          />
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">
            <T>Verdict</T>
          </span>
          <Select
            value={verdict}
            disabled={!canObserve || isSubmitting}
            onValueChange={(value) => {
              if (value !== null) setVerdict(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Verdict`}>
              <SelectValue>
                {selectedVerdictOption ? messages(selectedVerdictOption.label) : verdict}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {VERDICT_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {messages(option.label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${idPrefix}-evidence`} className="text-xs text-muted-foreground">
          <T>Evidence</T>
        </label>
        <Textarea
          id={`${idPrefix}-evidence`}
          size="sm"
          rows={3}
          value={evidence}
          disabled={!canObserve || isSubmitting}
          onChange={(event) => setEvidence(event.target.value)}
          placeholder={gt`Record concrete verification output or observations…`}
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-passed`} className="text-xs text-muted-foreground">
            <T>Passed (optional)</T>
          </label>
          <Input
            id={`${idPrefix}-passed`}
            size="sm"
            type="number"
            value={passedInput}
            disabled={!canObserve || isSubmitting}
            onChange={(event) => setPassedInput(event.target.value)}
            placeholder="0"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-total`} className="text-xs text-muted-foreground">
            <T>Total (optional)</T>
          </label>
          <Input
            id={`${idPrefix}-total`}
            size="sm"
            type="number"
            value={totalInput}
            disabled={!canObserve || isSubmitting}
            onChange={(event) => setTotalInput(event.target.value)}
            placeholder="0"
          />
        </div>
      </div>

      {errorMessage !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button
          size="sm"
          disabled={!canObserve || isSubmitting}
          onClick={() => void handleSubmit()}
        >
          {isSubmitting ? <T>Submitting…</T> : <T>Submit judgment</T>}
        </Button>
      </div>
    </div>
  );
}

interface SirkeSpokesTableProps {
  readonly records: ReadonlyArray<KiokuSirkeRecord>;
  readonly activeRecordId?: string;
  readonly onSelectNode: (nodeId: string) => void;
}

function SirkeSpokesTable({ records, activeRecordId, onSelectNode }: SirkeSpokesTableProps) {
  if (records.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No Sirke spokes recorded yet.</T>
      </p>
    );
  }

  const ordered = [...records].sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));

  return (
    <div className="overflow-x-auto rounded-lg border border-border/70">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="border-b border-border/70 bg-muted/40 text-muted-foreground">
          <tr>
            <th className="px-2 py-1.5 font-medium">
              <T>Axis</T>
            </th>
            <th className="px-2 py-1.5 font-medium">
              <T>Depth</T>
            </th>
            <th className="px-2 py-1.5 font-medium">
              <T>Kind</T>
            </th>
            <th className="px-2 py-1.5 font-medium">
              <T>Status</T>
            </th>
            <th className="px-2 py-1.5 font-medium">
              <T>Scores</T>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {ordered.map((record) => {
            const isCurrent = activeRecordId === record.id;
            return (
              <tr key={record.id} className={cn("align-top", isCurrent && "bg-primary/5")}>
                <td className="px-2 py-2 font-mono whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => onSelectNode(record.id)}
                    className="cursor-pointer text-left font-medium text-foreground underline-offset-2 hover:underline"
                  >
                    {record.axis
                      ? record.axis_label
                        ? `${record.axis} · ${record.axis_label}`
                        : record.axis
                      : record.id}
                  </button>
                </td>
                <td className="px-2 py-2 font-mono tabular-nums text-muted-foreground">
                  {record.depth}
                </td>
                <td className="px-2 py-2 font-mono text-muted-foreground">{record.kind}</td>
                <td className="px-2 py-2">
                  <Badge variant={sirkeStatusBadgeVariant(record.status)} size="sm">
                    {record.status}
                  </Badge>
                </td>
                <td className="px-2 py-2">
                  <div className="flex flex-col gap-1">
                    <span className="font-mono text-2xs text-muted-foreground">
                      {formatScores(record.scores)}
                    </span>
                    <span className="text-foreground">{record.summary}</span>
                    {record.findings.length > 0 ? (
                      <ul className="list-disc pl-4 text-muted-foreground">
                        {keyedLines(`${record.id}:finding`, record.findings).map((entry) => (
                          <li key={entry.key}>{entry.text}</li>
                        ))}
                      </ul>
                    ) : null}
                    {record.evidence.length > 0 ? (
                      <ul className="list-disc pl-4 text-muted-foreground/80">
                        {keyedLines(`${record.id}:evidence`, record.evidence).map((entry) => (
                          <li key={entry.key}>{entry.text}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface FactEditorSectionProps {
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
}

function FactEditorSection({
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
}: FactEditorSectionProps) {
  const gt = useGT();
  const messages = useMessages();
  const idPrefix = useId();
  const upsertFact = useAtomCommand(memoryState.upsertFact, { reportFailure: false });
  const retireFact = useAtomCommand(memoryState.retireFact, { reportFailure: false });
  const linkFacts = useAtomCommand(memoryState.linkFacts, { reportFailure: false });
  const unlinkFacts = useAtomCommand(memoryState.unlinkFacts, { reportFailure: false });

  const [title, setTitle] = useState(fact?.title ?? "");
  const [body, setBody] = useState(fact?.body ?? "");
  const [bodyMode, setBodyMode] = useState<"write" | "preview">("write");
  const [factType, setFactType] = useState<KiokuFactType>(fact?.type ?? "project");
  const [account, setAccount] = useState(fact?.account ?? defaultAccount);
  const [repo, setRepo] = useState(fact?.repo ?? defaultRepo);
  const [tags, setTags] = useState<ReadonlyArray<string>>(fact?.tags ?? []);
  const [tagDraft, setTagDraft] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isRetiring, setIsRetiring] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);

  const linkTargets = [
    ...snapshot.facts
      .filter((candidate) => candidate.id !== fact?.id)
      .map((candidate) => ({ id: candidate.id, label: `${candidate.id} · ${candidate.title}` })),
    ...snapshot.problems.map((problem) => ({
      id: problem.id,
      label: `${problem.id} · ${problem.title}`,
    })),
  ];

  const [linkTargetId, setLinkTargetId] = useState<string>(linkTargets[0]?.id ?? "");
  const [linkEdgeType, setLinkEdgeType] = useState<KiokuFactLinkEdgeType>("relates_to");
  const [linkNote, setLinkNote] = useState("");
  const [isLinking, setIsLinking] = useState(false);
  const [unlinkingKey, setUnlinkingKey] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

  const effectiveLinkTargetId = linkTargets.some((target) => target.id === linkTargetId)
    ? linkTargetId
    : (linkTargets[0]?.id ?? "");

  const selectedTypeOption = FACT_TYPE_OPTIONS.find((option) => option.value === factType);
  const selectedEdgeOption = EDGE_TYPE_OPTIONS.find((option) => option.value === linkEdgeType);
  const selectedTargetOption = linkTargets.find((target) => target.id === effectiveLinkTargetId);

  const titleById = new Map<string, string>();
  for (const item of snapshot.facts) titleById.set(item.id, item.title);
  for (const item of snapshot.problems) titleById.set(item.id, item.title);

  const relatedLinks: ReadonlyArray<KiokuFactLink> =
    fact === null
      ? []
      : snapshot.factLinks.filter((link) => link.from_id === fact.id || link.to_id === fact.id);

  const addTag = () => {
    const cleaned = tagDraft.trim();
    if (cleaned.length === 0) return;
    if (!tags.includes(cleaned)) {
      setTags([...tags, cleaned]);
    }
    setTagDraft("");
  };

  const handleTagKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addTag();
    }
  };

  const removeTag = (tagToRemove: string) => {
    setTags(tags.filter((tag) => tag !== tagToRemove));
  };

  const handleSave = async () => {
    const trimmedTitle = title.trim();
    if (trimmedTitle.length === 0) {
      setSaveError(gt`Fact title is required.`);
      return;
    }
    setSaveError(null);
    setSaveStatus(null);
    setIsSaving(true);
    const result = await upsertFact({
      environmentId,
      input: {
        ...(fact === null ? {} : { id: KiokuFactId.make(fact.id) }),
        title: trimmedTitle,
        body,
        type: factType,
        account: account.trim(),
        repo: repo.trim(),
        tags: [...tags],
      },
    });
    setIsSaving(false);

    if (result._tag === "Failure") {
      setSaveError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt`Failed to save fact.`,
      );
      return;
    }
    setSaveStatus(fact === null ? gt`Fact created.` : gt`Changes saved.`);
    onSelectNode(result.value.fact.id);
  };

  const handleToggleRetire = async () => {
    if (fact === null) return;
    setSaveError(null);
    setSaveStatus(null);
    setIsRetiring(true);
    const result = await retireFact({
      environmentId,
      input: {
        id: KiokuFactId.make(fact.id),
        retired: !fact.retired,
      },
    });
    setIsRetiring(false);

    if (result._tag === "Failure") {
      setSaveError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Failed to update retirement state.`,
      );
      return;
    }
    setSaveStatus(result.value.fact.retired ? gt`Fact retired.` : gt`Fact restored.`);
  };

  const handleAddLink = async () => {
    if (fact === null || effectiveLinkTargetId.length === 0) return;
    setLinkError(null);
    setIsLinking(true);
    const trimmedNote = linkNote.trim();
    const result = await linkFacts({
      environmentId,
      input: {
        from_id: KiokuLinkEndpointId.make(fact.id),
        to_id: KiokuLinkEndpointId.make(effectiveLinkTargetId),
        edge_type: linkEdgeType,
        ...(trimmedNote.length === 0 ? {} : { note: trimmedNote }),
        account: account.trim(),
        repo: repo.trim(),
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
    const key = `${link.from_id}->${link.to_id}:${link.edge_type}`;
    setLinkError(null);
    setUnlinkingKey(key);
    const result = await unlinkFacts({
      environmentId,
      input: {
        from_id: KiokuLinkEndpointId.make(link.from_id),
        to_id: KiokuLinkEndpointId.make(link.to_id),
        edge_type: link.edge_type,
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

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor={`${idPrefix}-title`} className="text-xs font-medium text-muted-foreground">
          <T>Title</T>
        </label>
        <Input
          id={`${idPrefix}-title`}
          size="sm"
          value={title}
          disabled={!canUpsertFact || isSaving}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={gt`Short summary of the memory fact`}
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
            disabled={!canUpsertFact || isSaving}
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
            disabled={!canUpsertFact || isSaving}
            onValueChange={(value) => {
              if (value !== null) setFactType(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Fact type`}>
              <SelectValue>
                {selectedTypeOption ? messages(selectedTypeOption.label) : factType}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {FACT_TYPE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {messages(option.label)}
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
            disabled={!canUpsertFact || isSaving}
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
            disabled={!canUpsertFact || isSaving}
            onChange={(event) => setRepo(event.target.value)}
            placeholder={gt`deva-code`}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${idPrefix}-tag`} className="text-xs font-medium text-muted-foreground">
          <T>Tags</T>
        </label>
        <div className="flex flex-wrap gap-1.5">
          {tags.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              <T>No tags</T>
            </span>
          ) : (
            tags.map((tag) => (
              <span key={tag} className="inline-flex items-center gap-0.5">
                <Badge variant="secondary" size="sm">
                  {tag}
                  {canUpsertFact ? (
                    <button
                      type="button"
                      aria-label={gt`Remove tag ${{ tag }}`}
                      onClick={() => removeTag(tag)}
                      className="ml-0.5 inline-flex cursor-pointer items-center text-muted-foreground hover:text-foreground"
                    >
                      <XIcon className="size-2.5" />
                    </button>
                  ) : null}
                </Badge>
              </span>
            ))
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <Input
              id={`${idPrefix}-tag`}
              size="sm"
              value={tagDraft}
              disabled={!canUpsertFact || isSaving}
              onChange={(event) => setTagDraft(event.target.value)}
              onKeyDown={handleTagKeyDown}
              placeholder={gt`Add a tag…`}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={!canUpsertFact || isSaving || tagDraft.trim().length === 0}
            onClick={addTag}
          >
            <PlusIcon />
            <T>Add</T>
          </Button>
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

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
        {fact !== null ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!canRetireFact || isRetiring}
            onClick={() => void handleToggleRetire()}
          >
            {fact.retired ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
            {fact.retired ? <T>Unretire fact</T> : <T>Retire fact</T>}
          </Button>
        ) : (
          <span />
        )}

        <Button size="sm" disabled={!canUpsertFact || isSaving} onClick={() => void handleSave()}>
          {isSaving ? <T>Saving…</T> : fact === null ? <T>Create fact</T> : <T>Save changes</T>}
        </Button>
      </div>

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
                const outgoing = link.from_id === fact.id;
                const peerId = outgoing ? link.to_id : link.from_id;
                const peerTitle = titleById.get(peerId) ?? peerId;
                const key = `${link.from_id}->${link.to_id}:${link.edge_type}`;
                const isRemoving = unlinkingKey === key;
                return (
                  <li
                    key={key}
                    data-testid={`fact-link-row-${peerId}-${link.edge_type}`}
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
                          {link.edge_type}
                        </Badge>
                        <button
                          type="button"
                          onClick={() => onSelectNode(peerId)}
                          className="cursor-pointer truncate font-medium text-foreground underline-offset-2 hover:underline"
                        >
                          {`${peerId} · ${peerTitle}`}
                        </button>
                      </div>
                      {link.note ? <p className="mt-1 text-muted-foreground">{link.note}</p> : null}
                    </div>

                    <Button
                      size="icon-xs"
                      variant="ghost-destructive"
                      aria-label={gt`Remove link to ${{ id: peerId }}`}
                      disabled={!canUnlinkFacts || isRemoving}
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
                      <SelectValue>
                        {selectedTargetOption?.label ?? effectiveLinkTargetId}
                      </SelectValue>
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
                      if (value !== null) setLinkEdgeType(value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Link relationship`}>
                      <SelectValue>
                        {selectedEdgeOption ? messages(selectedEdgeOption.label) : linkEdgeType}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {EDGE_TYPE_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {messages(option.label)}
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

interface ProblemInspectorSectionProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly problem: KiokuProblem;
  readonly canObserveAttempt: boolean;
  readonly canMergeProblems: boolean;
  readonly memoryState: MemoryGraphState;
  readonly onSelectNode: (nodeId: string) => void;
}

function ProblemInspectorSection({
  environmentId,
  snapshot,
  problem,
  canObserveAttempt,
  canMergeProblems,
  memoryState,
  onSelectNode,
}: ProblemInspectorSectionProps) {
  const gt = useGT();
  const messages = useMessages();
  const mergeProblems = useAtomCommand(memoryState.mergeProblems, {
    reportFailure: false,
  });

  const otherProblems = snapshot.problems.filter((candidate) => candidate.id !== problem.id);
  const [targetProblemId, setTargetProblemId] = useState(otherProblems[0]?.id ?? "");
  const [mergeReason, setMergeReason] = useState("");
  const [isMerging, setIsMerging] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);

  const effectiveTargetId = otherProblems.some((candidate) => candidate.id === targetProblemId)
    ? targetProblemId
    : (otherProblems[0]?.id ?? "");
  const selectedTarget = otherProblems.find((candidate) => candidate.id === effectiveTargetId);

  const problemAttempts = snapshot.attempts.filter((attempt) => attempt.problem_id === problem.id);
  const problemLoops = snapshot.sirkeLoops.filter((loop) => loop.problem_id === problem.id);

  const handleMerge = async () => {
    if (effectiveTargetId.length === 0) return;
    setMergeError(null);
    setIsMerging(true);
    const trimmedReason = mergeReason.trim();
    const result = await mergeProblems({
      environmentId,
      input: {
        source_problem_id: KiokuProblemId.make(problem.id),
        target_problem_id: KiokuProblemId.make(effectiveTargetId),
        ...(trimmedReason.length === 0 ? {} : { reason: trimmedReason }),
      },
    });
    setIsMerging(false);

    if (result._tag === "Failure") {
      setMergeError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Failed to merge problems.`,
      );
      return;
    }
    onSelectNode(result.value.targetProblem.id);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold text-foreground">{problem.title}</h3>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge
            variant={
              problem.status === "open"
                ? "error"
                : problem.status === "resolved"
                  ? "success"
                  : "secondary"
            }
            size="sm"
          >
            {problem.status}
          </Badge>
          <span className="font-mono">{problem.slug}</span>
          {problem.repo ? <span>{`${problem.account}/${problem.repo}`}</span> : null}
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          <T>Root cause</T>
        </span>
        <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 text-xs leading-relaxed text-foreground">
          {problem.root_cause || gt`No root cause recorded.`}
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          <T>Canonical aliases</T>
        </span>
        <div className="flex flex-wrap gap-1.5">
          {problem.aliases.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              <T>None</T>
            </span>
          ) : (
            problem.aliases.map((alias) => (
              <Badge key={alias} variant="outline" size="sm">
                {alias}
              </Badge>
            ))
          )}
        </div>
      </div>

      {otherProblems.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/15 p-3">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <CombineIcon className="size-3.5 text-muted-foreground" />
            <T>Merge duplicate problem</T>
          </div>
          <Select
            value={effectiveTargetId}
            disabled={!canMergeProblems || isMerging}
            onValueChange={(value) => {
              if (value !== null) setTargetProblemId(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Canonical target problem`}>
              <SelectValue>
                {selectedTarget
                  ? `${selectedTarget.id} · ${selectedTarget.title}`
                  : effectiveTargetId}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {otherProblems.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {`${candidate.id} · ${candidate.title}`}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Input
            size="sm"
            value={mergeReason}
            disabled={!canMergeProblems || isMerging}
            onChange={(event) => setMergeReason(event.target.value)}
            placeholder={gt`Optional merge reason…`}
          />
          {mergeError !== null ? (
            <p role="alert" className="text-xs text-destructive">
              {mergeError}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={!canMergeProblems || isMerging || effectiveTargetId.length === 0}
              onClick={() => void handleMerge()}
            >
              {isMerging ? <T>Merging…</T> : <T>Merge into target</T>}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
        <span className="text-xs font-semibold text-foreground">
          <T>
            Attempts timeline (<Var>{problemAttempts.length}</Var>)
          </T>
        </span>
        {problemAttempts.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No attempts recorded for this problem.</T>
          </p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {problemAttempts.map((attempt) => (
              <div
                key={attempt.id}
                className="flex flex-col gap-2 rounded-lg border border-border/60 bg-background p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectNode(attempt.id)}
                    className="cursor-pointer font-mono font-semibold text-foreground underline-offset-2 hover:underline"
                  >
                    {attempt.id}
                  </button>
                  <div className="flex items-center gap-1">
                    <Badge variant={attemptBadgeVariant(attempt)} size="sm">
                      {attempt.verdict ? `${attempt.status} · ${attempt.verdict}` : attempt.status}
                    </Badge>
                    {attempt.passed !== undefined && attempt.total !== undefined ? (
                      <Badge variant="outline" size="sm">
                        {`${attempt.passed}/${attempt.total}`}
                      </Badge>
                    ) : null}
                  </div>
                </div>
                <p className="text-foreground">{attempt.prediction}</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                  <span>
                    <T>
                      Author: <Var>{attempt.author}</Var>
                    </T>
                  </span>
                  {attempt.judge ? (
                    <span>
                      <T>
                        Judge: <Var>{attempt.judge}</Var>
                      </T>
                    </span>
                  ) : null}
                </div>
                {attempt.evidence ? (
                  <p className="rounded-sm bg-muted/30 px-2 py-1.5 text-muted-foreground">
                    {attempt.evidence}
                  </p>
                ) : null}
                {attempt.status === "pending" ? (
                  <HumanJudgeForm
                    environmentId={environmentId}
                    attempt={attempt}
                    canObserve={canObserveAttempt}
                    memoryState={memoryState}
                  />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2.5 border-t border-border/60 pt-3">
        <span className="text-xs font-semibold text-foreground">
          <T>
            Sirke loops &amp; spokes (<Var>{problemLoops.length}</Var>)
          </T>
        </span>
        {problemLoops.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No Sirke loops attached to this problem.</T>
          </p>
        ) : (
          problemLoops.map((loop) => {
            const loopRecords = snapshot.sirkeRecords.filter(
              (record) => record.sirke_id === loop.id,
            );
            return (
              <div key={loop.id} className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectNode(loop.id)}
                    className="cursor-pointer truncate text-xs font-medium text-foreground underline-offset-2 hover:underline"
                  >
                    {`${loop.id} · ${loop.title}`}
                  </button>
                  <Badge variant="secondary" size="sm">
                    {loop.status}
                  </Badge>
                </div>
                <SirkeSpokesTable records={loopRecords} onSelectNode={onSelectNode} />
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

interface AttemptInspectorSectionProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly attempt: KiokuAttempt;
  readonly canObserveAttempt: boolean;
  readonly memoryState: MemoryGraphState;
  readonly onSelectNode: (nodeId: string) => void;
}

function AttemptInspectorSection({
  environmentId,
  snapshot,
  attempt,
  canObserveAttempt,
  memoryState,
  onSelectNode,
}: AttemptInspectorSectionProps) {
  const parentProblem = snapshot.problems.find((problem) => problem.id === attempt.problem_id);

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={attemptBadgeVariant(attempt)} size="sm">
          {attempt.verdict ? `${attempt.status} · ${attempt.verdict}` : attempt.status}
        </Badge>
        {attempt.passed !== undefined && attempt.total !== undefined ? (
          <Badge variant="outline" size="sm">
            {`${attempt.passed}/${attempt.total}`}
          </Badge>
        ) : null}
        {attempt.score !== undefined ? (
          <Badge variant="secondary" size="sm">
            {`${Math.round(attempt.score * 100)}%`}
          </Badge>
        ) : null}
      </div>

      {parentProblem !== undefined ? (
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <T>Problem:</T>
          <button
            type="button"
            onClick={() => onSelectNode(parentProblem.id)}
            className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
          >
            {`${parentProblem.id} · ${parentProblem.title}`}
          </button>
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <span className="font-medium text-muted-foreground">
          <T>Prediction</T>
        </span>
        <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 leading-relaxed text-foreground">
          {attempt.prediction}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 rounded-lg border border-border/60 bg-muted/15 p-2.5">
        <div>
          <span className="text-muted-foreground">
            <T>Author</T>
          </span>
          <p className="font-mono font-medium text-foreground">{attempt.author}</p>
        </div>
        <div>
          <span className="text-muted-foreground">
            <T>Judge</T>
          </span>
          <p className="font-mono font-medium text-foreground">{attempt.judge ?? "-"}</p>
        </div>
      </div>

      {attempt.evidence ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Recorded evidence</T>
          </span>
          <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 leading-relaxed text-foreground">
            {attempt.evidence}
          </p>
        </div>
      ) : null}

      {attempt.files && attempt.files.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Files</T>
          </span>
          <ul className="flex flex-col gap-1 font-mono text-2xs text-muted-foreground">
            {attempt.files.map((file) => (
              <li key={file} className="truncate">
                {file}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {attempt.status === "pending" ? (
        <HumanJudgeForm
          environmentId={environmentId}
          attempt={attempt}
          canObserve={canObserveAttempt}
          memoryState={memoryState}
        />
      ) : null}
    </div>
  );
}

interface SirkeLoopInspectorSectionProps {
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly loop: KiokuSirkeLoop;
  readonly onSelectNode: (nodeId: string) => void;
}

function SirkeLoopInspectorSection({
  snapshot,
  loop,
  onSelectNode,
}: SirkeLoopInspectorSectionProps) {
  const records = snapshot.sirkeRecords.filter((record) => record.sirke_id === loop.id);
  const parentProblem =
    loop.problem_id === undefined
      ? undefined
      : snapshot.problems.find((problem) => problem.id === loop.problem_id);

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold text-foreground">{loop.title}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary" size="sm">
            {loop.status}
          </Badge>
          <span className="font-mono text-muted-foreground">{loop.slug}</span>
          <Badge variant="outline" size="sm">
            <T>
              Depth <Var>{loop.max_depth_seen}</Var>/<Var>{loop.max_depth}</Var>
            </T>
          </Badge>
          <Badge variant="outline" size="sm">
            <T>
              Spokes <Var>{loop.spoke_count}</Var>/<Var>{loop.budget}</Var>
            </T>
          </Badge>
        </div>
      </div>

      {parentProblem !== undefined ? (
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <T>Problem:</T>
          <button
            type="button"
            onClick={() => onSelectNode(parentProblem.id)}
            className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
          >
            {`${parentProblem.id} · ${parentProblem.title}`}
          </button>
        </div>
      ) : null}

      {loop.summary ? (
        <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 leading-relaxed text-foreground">
          {loop.summary}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <span className="font-semibold text-foreground">
          <T>Spokes comparison</T>
        </span>
        <SirkeSpokesTable records={records} onSelectNode={onSelectNode} />
      </div>
    </div>
  );
}

interface SirkeRecordInspectorSectionProps {
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly record: KiokuSirkeRecord;
  readonly onSelectNode: (nodeId: string) => void;
}

function SirkeRecordInspectorSection({
  snapshot,
  record,
  onSelectNode,
}: SirkeRecordInspectorSectionProps) {
  const siblingRecords = snapshot.sirkeRecords.filter((item) => item.sirke_id === record.sirke_id);
  const parentLoop = snapshot.sirkeLoops.find((loop) => loop.id === record.sirke_id);

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        {record.axis ? (
          <Badge variant="outline" size="sm">
            {record.axis_label ? `${record.axis} · ${record.axis_label}` : record.axis}
          </Badge>
        ) : null}
        <Badge variant={sirkeStatusBadgeVariant(record.status)} size="sm">
          {record.status}
        </Badge>
        <Badge variant="secondary" size="sm">
          {`${record.kind} · d${record.depth}`}
        </Badge>
      </div>

      {parentLoop !== undefined ? (
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <T>Sirke loop:</T>
          <button
            type="button"
            onClick={() => onSelectNode(parentLoop.id)}
            className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
          >
            {`${parentLoop.id} · ${parentLoop.title}`}
          </button>
        </div>
      ) : null}

      <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 leading-relaxed text-foreground">
        {record.summary}
      </p>

      {record.assumption ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Assumption</T>
          </span>
          <p className="text-foreground">{record.assumption}</p>
        </div>
      ) : null}

      {record.scores ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Scores</T>
          </span>
          <p className="font-mono text-foreground">{formatScores(record.scores)}</p>
        </div>
      ) : null}

      {record.findings.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Findings</T>
          </span>
          <ul className="list-disc space-y-1 pl-4 text-foreground">
            {keyedLines(`${record.id}:detail-finding`, record.findings).map((entry) => (
              <li key={entry.key}>{entry.text}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {record.evidence.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Evidence</T>
          </span>
          <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
            {keyedLines(`${record.id}:detail-evidence`, record.evidence).map((entry) => (
              <li key={entry.key}>{entry.text}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
        <span className="font-semibold text-foreground">
          <T>Loop spokes</T>
        </span>
        <SirkeSpokesTable
          records={siblingRecords}
          activeRecordId={record.id}
          onSelectNode={onSelectNode}
        />
      </div>
    </div>
  );
}

export interface MemoryEditorDrawerProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly mode: MemoryDrawerMode;
  readonly defaultAccount: string;
  readonly defaultRepo: string;
  readonly memoryState: MemoryGraphState;
  readonly onClose: () => void;
  readonly onSelectNode: (nodeId: string) => void;
}

export function MemoryEditorDrawer({
  environmentId,
  snapshot,
  mode,
  defaultAccount,
  defaultRepo,
  memoryState,
  onClose,
  onSelectNode,
}: MemoryEditorDrawerProps) {
  const gt = useGT();
  const canUpsertFact = useAtomValue(memoryState.upsertFact.permissionAtom(environmentId));
  const canRetireFact = useAtomValue(memoryState.retireFact.permissionAtom(environmentId));
  const canLinkFacts = useAtomValue(memoryState.linkFacts.permissionAtom(environmentId));
  const canUnlinkFacts = useAtomValue(memoryState.unlinkFacts.permissionAtom(environmentId));
  const canObserveAttempt = useAtomValue(memoryState.observeAttempt.permissionAtom(environmentId));
  const canMergeProblems = useAtomValue(memoryState.mergeProblems.permissionAtom(environmentId));

  const selectedFact =
    mode.kind === "node" ? (snapshot.facts.find((fact) => fact.id === mode.nodeId) ?? null) : null;
  const selectedProblem =
    mode.kind === "node"
      ? (snapshot.problems.find((problem) => problem.id === mode.nodeId) ?? null)
      : null;
  const selectedAttempt =
    mode.kind === "node"
      ? (snapshot.attempts.find((attempt) => attempt.id === mode.nodeId) ?? null)
      : null;
  const selectedLoop =
    mode.kind === "node"
      ? (snapshot.sirkeLoops.find((loop) => loop.id === mode.nodeId) ?? null)
      : null;
  const selectedRecord =
    mode.kind === "node"
      ? (snapshot.sirkeRecords.find((record) => record.id === mode.nodeId) ?? null)
      : null;

  const headerId = mode.kind === "create-fact" ? null : mode.nodeId;
  const isReadOnly =
    mode.kind === "create-fact" || selectedFact !== null
      ? !canUpsertFact
      : selectedAttempt !== null
        ? !canObserveAttempt
        : selectedProblem !== null
          ? !canMergeProblems && !canObserveAttempt
          : false;

  return (
    <aside
      aria-label={gt`Memory inspector`}
      data-testid="memory-editor-drawer"
      className="flex h-full w-96 shrink-0 flex-col border-l border-border bg-background xl:w-[28rem]"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {headerId !== null ? (
            <Badge variant="outline" size="sm">
              {headerId}
            </Badge>
          ) : (
            <span className="text-sm font-semibold text-foreground">
              <T>New fact</T>
            </span>
          )}
          {selectedFact?.retired ? (
            <Badge variant="warning" size="sm">
              <T>Retired</T>
            </Badge>
          ) : null}
          {isReadOnly ? (
            <Badge variant="secondary" size="sm">
              <T>Read-only</T>
            </Badge>
          ) : null}
        </div>
        <Button size="icon-xs" variant="ghost" aria-label={gt`Close inspector`} onClick={onClose}>
          <XIcon />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {mode.kind === "create-fact" ? (
          <FactEditorSection
            key="create-fact"
            environmentId={environmentId}
            snapshot={snapshot}
            fact={null}
            defaultAccount={defaultAccount}
            defaultRepo={defaultRepo}
            canUpsertFact={canUpsertFact}
            canRetireFact={canRetireFact}
            canLinkFacts={canLinkFacts}
            canUnlinkFacts={canUnlinkFacts}
            memoryState={memoryState}
            onSelectNode={onSelectNode}
          />
        ) : selectedFact !== null ? (
          <FactEditorSection
            key={selectedFact.id}
            environmentId={environmentId}
            snapshot={snapshot}
            fact={selectedFact}
            defaultAccount={defaultAccount}
            defaultRepo={defaultRepo}
            canUpsertFact={canUpsertFact}
            canRetireFact={canRetireFact}
            canLinkFacts={canLinkFacts}
            canUnlinkFacts={canUnlinkFacts}
            memoryState={memoryState}
            onSelectNode={onSelectNode}
          />
        ) : selectedProblem !== null ? (
          <ProblemInspectorSection
            key={selectedProblem.id}
            environmentId={environmentId}
            snapshot={snapshot}
            problem={selectedProblem}
            canObserveAttempt={canObserveAttempt}
            canMergeProblems={canMergeProblems}
            memoryState={memoryState}
            onSelectNode={onSelectNode}
          />
        ) : selectedAttempt !== null ? (
          <AttemptInspectorSection
            key={`${selectedAttempt.id}:${selectedAttempt.status}`}
            environmentId={environmentId}
            snapshot={snapshot}
            attempt={selectedAttempt}
            canObserveAttempt={canObserveAttempt}
            memoryState={memoryState}
            onSelectNode={onSelectNode}
          />
        ) : selectedLoop !== null ? (
          <SirkeLoopInspectorSection
            key={selectedLoop.id}
            snapshot={snapshot}
            loop={selectedLoop}
            onSelectNode={onSelectNode}
          />
        ) : selectedRecord !== null ? (
          <SirkeRecordInspectorSection
            key={selectedRecord.id}
            snapshot={snapshot}
            record={selectedRecord}
            onSelectNode={onSelectNode}
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>This memory node is no longer in the current snapshot.</T>
          </p>
        )}
      </div>
    </aside>
  );
}
