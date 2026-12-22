import {
  resolveStrictestOrchMergeMode,
  ThreadId,
  type GovernanceRoleId,
  type OrchMergeMode,
  type OwnerScope,
  type OwnerScopeKind,
  type StakeholderEdge,
} from "@deva/contracts";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const OWNER_SCOPE_KIND_COPY: Readonly<Record<OwnerScopeKind, string | Msg>> = {
  product: msg({ context: "owner scope kind" })`Product`,
  repo: msg({ context: "owner scope kind, a code repository" })`Repo`,
  subproduct: msg({ context: "owner scope kind" })`Sub-product`,
};

const ORCH_MERGE_MODE_COPY: Readonly<Record<OrchMergeMode, string | Msg>> = {
  autonomous: msg({ context: "integration merge mode" })`Merge directly`,
  report_to_owner: msg({ context: "integration merge mode" })`Ask an Owner`,
};

const OWNER_SCOPE_KINDS: ReadonlyArray<OwnerScopeKind> = ["product", "repo", "subproduct"];
const ORCH_MERGE_MODES: ReadonlyArray<OrchMergeMode> = ["autonomous", "report_to_owner"];

interface StakeholderDraft {
  readonly key: number;
  readonly ownerThreadId: string;
  readonly orchMergeMode: OrchMergeMode;
}

function parsePaths(text: string): ReadonlyArray<string> {
  return text
    .split(/[\n,]/)
    .map((path) => path.trim())
    .filter((path) => path.length > 0);
}

/** An Owner scope needs a target. Without one the thread has no scope. */
function toOwnerScope(kind: OwnerScopeKind, target: string, pathsText: string): OwnerScope | null {
  const trimmed = target.trim();
  if (trimmed.length === 0) return null;
  const paths = parsePaths(pathsText);
  return paths.length > 0 ? { kind, target: trimmed, paths } : { kind, target: trimmed };
}

function toStakeholders(drafts: ReadonlyArray<StakeholderDraft>): ReadonlyArray<StakeholderEdge> {
  return drafts.flatMap((draft) => {
    const id = draft.ownerThreadId.trim();
    return id.length === 0
      ? []
      : [{ ownerThreadId: ThreadId.make(id), orchMergeMode: draft.orchMergeMode }];
  });
}

export interface ThreadGovernanceFieldsProps {
  readonly threadRole: GovernanceRoleId;
  readonly ownerScope: OwnerScope | null | undefined;
  readonly stakeholders: ReadonlyArray<StakeholderEdge>;
  readonly disabled?: boolean | undefined;
  readonly onOwnerScopeChange: (next: OwnerScope | null) => void;
  readonly onStakeholdersChange: (next: ReadonlyArray<StakeholderEdge>) => void;
}

/**
 * Owner scope for an Owner, stakeholder Owners for an Orch. The parent remounts it with a new
 * `key` when the saved values change, because the inputs keep their own text while typing.
 */
export function ThreadGovernanceFields(props: ThreadGovernanceFieldsProps) {
  if (props.threadRole === "owner") return <OwnerScopeFields {...props} />;
  if (props.threadRole === "orch") return <StakeholderFields {...props} />;
  return null;
}

function OwnerScopeFields({
  ownerScope,
  disabled,
  onOwnerScopeChange,
}: ThreadGovernanceFieldsProps) {
  const gt = useGT();
  const m = useMessages();
  const [kind, setKind] = useState<OwnerScopeKind>(ownerScope?.kind ?? "repo");
  const [target, setTarget] = useState(ownerScope?.target ?? "");
  const [pathsText, setPathsText] = useState((ownerScope?.paths ?? []).join(", "));
  const emit = (nextKind: OwnerScopeKind, nextTarget: string, nextPaths: string) =>
    onOwnerScopeChange(toOwnerScope(nextKind, nextTarget, nextPaths));

  return (
    <div className="flex flex-col gap-2" data-owner-scope-fields>
      <Label>
        <T>Owner scope</T>
      </Label>
      <div className="flex items-center gap-2">
        <Select
          value={kind}
          disabled={disabled}
          onValueChange={(next) => {
            if (next === null) return;
            setKind(next);
            emit(next, target, pathsText);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Owner scope kind`} className="w-36">
            <SelectValue>{m(OWNER_SCOPE_KIND_COPY[kind])}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {OWNER_SCOPE_KINDS.map((option) => (
              <SelectItem key={option} value={option}>
                {m(OWNER_SCOPE_KIND_COPY[option])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Input
          size="sm"
          className="flex-1"
          value={target}
          disabled={disabled}
          aria-label={gt`Owner scope target`}
          placeholder={gt`acme/web`}
          onChange={(event) => {
            setTarget(event.target.value);
            emit(kind, event.target.value, pathsText);
          }}
        />
      </div>
      <Input
        size="sm"
        value={pathsText}
        disabled={disabled}
        aria-label={gt`Owner scope paths`}
        placeholder={gt`Optional paths, comma separated`}
        onChange={(event) => {
          setPathsText(event.target.value);
          emit(kind, target, event.target.value);
        }}
      />
    </div>
  );
}

function StakeholderFields({
  stakeholders,
  disabled,
  onStakeholdersChange,
}: ThreadGovernanceFieldsProps) {
  const gt = useGT();
  const m = useMessages();
  const [drafts, setDrafts] = useState<ReadonlyArray<StakeholderDraft>>(() =>
    stakeholders.map((edge, index) => ({ key: index, ...edge })),
  );
  const [nextKey, setNextKey] = useState(stakeholders.length);
  const commit = (next: ReadonlyArray<StakeholderDraft>) => {
    setDrafts(next);
    onStakeholdersChange(toStakeholders(next));
  };
  const strictest = resolveStrictestOrchMergeMode(toStakeholders(drafts));

  return (
    <div className="flex flex-col gap-2" data-stakeholder-fields>
      <div className="flex items-center justify-between gap-2">
        <Label>
          <T>Stakeholder Owners</T>
        </Label>
        <Badge
          size="sm"
          variant={strictest === "autonomous" ? "success" : "warning"}
          data-strictest-merge-mode={strictest}
        >
          {gt`Integration merges: ${{ mode: m(ORCH_MERGE_MODE_COPY[strictest]) }}`}
        </Badge>
      </div>
      {drafts.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No Stakeholder Owner. The Orch cannot merge directly into an integration branch.</T>
        </p>
      ) : null}
      {drafts.map((draft) => (
        <div key={draft.key} className="flex items-center gap-2">
          <Input
            size="sm"
            className="flex-1"
            value={draft.ownerThreadId}
            disabled={disabled}
            aria-label={gt`Owner thread id`}
            placeholder={gt`Owner thread id`}
            onChange={(event) =>
              commit(
                drafts.map((entry) =>
                  entry.key === draft.key ? { ...entry, ownerThreadId: event.target.value } : entry,
                ),
              )
            }
          />
          <Select
            value={draft.orchMergeMode}
            disabled={disabled}
            onValueChange={(mode) => {
              if (mode === null) return;
              commit(
                drafts.map((entry) =>
                  entry.key === draft.key ? { ...entry, orchMergeMode: mode } : entry,
                ),
              );
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Integration merges`} className="w-40">
              <SelectValue>{m(ORCH_MERGE_MODE_COPY[draft.orchMergeMode])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {ORCH_MERGE_MODES.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {m(ORCH_MERGE_MODE_COPY[mode])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            disabled={disabled}
            aria-label={gt`Remove Stakeholder Owner`}
            onClick={() => commit(drafts.filter((entry) => entry.key !== draft.key))}
          >
            <Trash2Icon aria-hidden />
          </Button>
        </div>
      ))}
      <div>
        <Button
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            setNextKey(nextKey + 1);
            commit([
              ...drafts,
              { key: nextKey, ownerThreadId: "", orchMergeMode: "report_to_owner" },
            ]);
          }}
        >
          <PlusIcon aria-hidden />
          <T>Add Stakeholder Owner</T>
        </Button>
      </div>
    </div>
  );
}
