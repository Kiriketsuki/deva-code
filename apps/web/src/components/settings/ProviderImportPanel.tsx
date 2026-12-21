import {
  type ProviderImportApplyResult,
  type ProviderImportCandidate,
  type ProviderImportCandidateKind,
  type ProviderImportCandidateStatus,
  type ProviderImportFailureReason,
  type ProviderImportOutcome,
  type ProviderImportPreview,
  type ProviderImportResult,
  isImportableProviderImportStatus,
} from "@deva/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useId, useState } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

/** The server reads this directory when the input is empty. */
export const DEFAULT_T3_CODE_DIRECTORY = "~/.t3/userdata";

export interface ProviderImportSelection {
  readonly providerInstanceIds: ReadonlyArray<string>;
  readonly usageLimitSourceIds: ReadonlyArray<string>;
}

export interface ProviderImportPanelProps {
  readonly directory: string;
  readonly onDirectoryChange: (directory: string) => void;
  readonly preview: ProviderImportPreview | null;
  readonly result: ProviderImportApplyResult | null;
  readonly error: string | null;
  readonly pending: "scan" | "apply" | null;
  readonly canManage: boolean;
  readonly onScan: () => void;
  readonly onApply: (selection: ProviderImportSelection) => void;
}

type BadgeVariant = "success" | "warning" | "secondary" | "outline" | "error";

const STATUS_BADGES: Record<ProviderImportCandidateStatus, BadgeVariant> = {
  new: "success",
  secretMissing: "warning",
  exists: "secondary",
  driverNotKept: "outline",
  invalid: "error",
};

const OUTCOME_BADGES: Record<ProviderImportOutcome, BadgeVariant> = {
  imported: "success",
  skipped: "secondary",
  failed: "error",
};

const KINDS: ReadonlyArray<ProviderImportCandidateKind> = ["providerInstance", "usageLimitSource"];

// Ids are unique per kind only, so a selection key carries both.
const candidateKey = (candidate: Pick<ProviderImportCandidate, "kind" | "id">) =>
  `${candidate.kind}:${candidate.id}`;

function statusLabel(status: ProviderImportCandidateStatus, resolve: MessageResolver): string {
  switch (status) {
    case "new":
      return resolve(msg({ context: "import status" })`New`);
    case "secretMissing":
      return resolve(msg("Secret missing"));
    case "exists":
      return resolve(msg({ context: "import status" })`Exists`);
    case "driverNotKept":
      return resolve(msg("Driver not kept"));
    case "invalid":
      return resolve(msg({ context: "import status" })`Invalid`);
  }
}

function outcomeLabel(outcome: ProviderImportOutcome, resolve: MessageResolver): string {
  switch (outcome) {
    case "imported":
      return resolve(msg({ context: "import outcome" })`Imported`);
    case "skipped":
      return resolve(msg({ context: "import outcome" })`Skipped`);
    case "failed":
      return resolve(msg({ context: "import outcome" })`Failed`);
  }
}

function failureLabel(reason: ProviderImportFailureReason, resolve: MessageResolver): string {
  switch (reason) {
    case "policy":
      return resolve(msg("Blocked by a managed policy"));
    case "write":
      return resolve(msg("Could not write the settings"));
  }
}

function kindHeading(kind: ProviderImportCandidateKind, resolve: MessageResolver): string {
  return kind === "providerInstance"
    ? resolve(msg("Provider instances"))
    : resolve(msg("Usage limit sources"));
}

function SecretNames({
  found,
  missing,
}: {
  readonly found: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<string>;
}) {
  const gt = useGT();
  if (found.length === 0 && missing.length === 0) return null;
  return (
    <div className="grid gap-0.5 text-xs text-muted-foreground">
      {found.length > 0 ? <span>{gt`Secrets found: ${{ names: found.join(", ") }}`}</span> : null}
      {missing.length > 0 ? (
        <span className="text-warning-foreground">
          {gt`Secrets missing: ${{ names: missing.join(", ") }}`}
        </span>
      ) : null}
    </div>
  );
}

function CandidateRow({
  candidate,
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly candidate: ProviderImportCandidate;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <li className="flex items-start gap-3 px-3 py-2.5">
      <Checkbox
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        aria-label={gt`Import ${{ label: candidate.label }}`}
        onCheckedChange={onCheckedChange}
      />
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium" dir="auto">
            {candidate.label}
          </span>
          <Badge variant={STATUS_BADGES[candidate.status]} size="sm">
            {statusLabel(candidate.status, m)}
          </Badge>
        </div>
        <span className="truncate font-mono text-xs text-muted-foreground">
          {candidate.id} · {candidate.driver}
        </span>
        <SecretNames found={candidate.secretsFound} missing={candidate.secretsMissing} />
      </div>
    </li>
  );
}

function ResultRow({ result }: { readonly result: ProviderImportResult }) {
  const m = useMessages();
  return (
    <li className="grid gap-1 px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-sm font-medium" dir="auto">
          {result.label}
        </span>
        <Badge variant={OUTCOME_BADGES[result.outcome]} size="sm">
          {outcomeLabel(result.outcome, m)}
        </Badge>
        {result.outcome === "skipped" ? (
          <Badge variant={STATUS_BADGES[result.status]} size="sm">
            {statusLabel(result.status, m)}
          </Badge>
        ) : null}
      </div>
      <span className="truncate font-mono text-xs text-muted-foreground">{result.id}</span>
      {result.failure ? (
        <span className="text-xs text-destructive-foreground">
          {failureLabel(result.failure, m)}
        </span>
      ) : null}
      <SecretNames found={[]} missing={result.secretsMissing} />
    </li>
  );
}

function GroupList<Item extends { readonly kind: ProviderImportCandidateKind }>({
  items,
  render,
}: {
  readonly items: ReadonlyArray<Item>;
  readonly render: (item: Item) => React.ReactNode;
}) {
  const m = useMessages();
  return KINDS.map((kind) => {
    const group = items.filter((item) => item.kind === kind);
    if (group.length === 0) return null;
    return (
      <section key={kind} className="grid gap-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">{kindHeading(kind, m)}</h3>
        <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
          {group.map(render)}
        </ul>
      </section>
    );
  });
}

/**
 * The body of the import dialog. It holds only the selection, so a test renders it without a
 * server. Remount it with a new key after each scan to reset the selection.
 */
export function ProviderImportPanel(props: ProviderImportPanelProps) {
  const gt = useGT();
  const inputId = useId();
  // Only exclusions are kept, so every importable row of a scan starts checked.
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set());
  const busy = props.pending !== null;
  const importable = (props.preview?.candidates ?? []).filter((candidate) =>
    isImportableProviderImportStatus(candidate.status),
  );
  const selected = importable.filter((candidate) => !excluded.has(candidateKey(candidate)));
  const count = selected.length;

  const toggle = (candidate: ProviderImportCandidate, checked: boolean) => {
    const key = candidateKey(candidate);
    setExcluded((current) => {
      const next = new Set(current);
      if (checked) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const apply = () =>
    props.onApply({
      providerInstanceIds: selected.filter((c) => c.kind === "providerInstance").map((c) => c.id),
      usageLimitSourceIds: selected.filter((c) => c.kind === "usageLimitSource").map((c) => c.id),
    });

  return (
    <div className="grid gap-4">
      <form
        className="grid gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          props.onScan();
        }}
      >
        <Label htmlFor={inputId}>
          <T>T3 Code data directory</T>
        </Label>
        <div className="flex gap-2">
          <Input
            id={inputId}
            placeholder={DEFAULT_T3_CODE_DIRECTORY}
            value={props.directory}
            disabled={busy}
            onChange={(event) => props.onDirectoryChange(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={busy || !props.canManage}>
            {props.pending === "scan" ? <T>Scanning…</T> : <T>Scan</T>}
          </Button>
        </div>
        <span className="text-xs text-muted-foreground">
          <T>Leave it empty to read the default directory.</T>
        </span>
      </form>

      {props.error ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {props.error}
        </p>
      ) : null}

      {props.result ? (
        <div className="grid gap-3">
          <GroupList
            items={props.result.results}
            render={(r) => <ResultRow key={candidateKey(r)} result={r} />}
          />
        </div>
      ) : props.preview ? (
        props.preview.candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>
              No provider instances or usage limit sources in <Var>{props.preview.directory}</Var>.
            </T>
          </p>
        ) : (
          <div className="grid gap-3">
            <GroupList
              items={props.preview.candidates}
              render={(candidate) => {
                const canSelect = isImportableProviderImportStatus(candidate.status);
                return (
                  <CandidateRow
                    key={candidateKey(candidate)}
                    candidate={candidate}
                    checked={canSelect && !excluded.has(candidateKey(candidate))}
                    disabled={!canSelect || busy || !props.canManage}
                    onCheckedChange={(checked) => toggle(candidate, checked)}
                  />
                );
              }}
            />
            <div className="flex justify-end">
              <Button disabled={count === 0 || busy || !props.canManage} onClick={apply}>
                {props.pending === "apply" ? gt`Importing…` : gt`Import ${{ count }}`}
              </Button>
            </div>
          </div>
        )
      ) : null}
    </div>
  );
}
