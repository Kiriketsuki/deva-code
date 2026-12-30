import {
  canFindAccountForGroup,
  createRepositoryAccountFixActions,
  groupRepositoryReadErrors,
  hasActiveAccountUndo,
  isResolvedAccountFixState,
  reconcileAccountFixStates,
  repositoryAccountFixMessage,
  repositoryReadErrorOwnerKey,
  repositoryReadErrorReason,
  repositoryReadErrorTitle,
  splitRepositoryReadErrorGroups,
  tokenStep,
  VISIBLE_REPOSITORY_READ_ERRORS,
  type RepositoryAccountFix,
  type RepositoryAccountFixState,
  type RepositoryReadError,
  type RepositoryReadErrorGroup,
  type ResolvedRepositoryAccountFixState,
} from "@deva/client-runtime/repository-read-errors";
import { Link } from "@tanstack/react-router";
import { CheckIcon, ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "./ui/button";

function useNextStep(group: RepositoryReadErrorGroup, environment: string): string | null {
  const gt = useGT();
  const resolve = useMessages();
  const { host, owner } = group;
  if (group.reason === "single-sign-on") {
    return gt`Authorize the account on the website of the organization, then refresh the list.`;
  }
  if (group.reason !== "no-access" && group.reason !== "signed-out") return null;
  if (group.usesToken) return tokenStep(environment, resolve);
  if (group.choosesAccount && owner !== null) {
    return gt`Sign in on ${{ environment }} with an account that can see them, or choose the account for ${{ owner }} in Settings.`;
  }
  return host === null
    ? gt`Sign in on ${{ environment }} with an account that can see them.`
    : gt`Sign in to ${{ host }} on ${{ environment }} with an account that can see them.`;
}

function ResolvedAccountLine({
  state,
  onUndo,
}: {
  readonly state: ResolvedRepositoryAccountFixState;
  readonly onUndo: () => void;
}) {
  const resolve = useMessages();
  const canUndo = state.status === "saved" || state.status === "undoing";
  const undoing = state.status === "undoing";
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-1.5 text-xs text-muted-foreground">
      <CheckIcon aria-hidden className="size-3.5 shrink-0 text-foreground" />
      <span className="min-w-0 flex-1 break-words text-foreground">
        {repositoryAccountFixMessage(state, resolve)}
      </span>
      {canUndo ? (
        <Button size="xs" variant="outline" disabled={undoing} onClick={onUndo}>
          {undoing ? <T>Undoing…</T> : <T>Undo</T>}
        </Button>
      ) : null}
    </li>
  );
}

function RepositoryReadErrorLine({
  group,
  environment,
  canFind,
  fixState,
  onFind,
  onConfirmReplace,
}: {
  readonly group: RepositoryReadErrorGroup;
  readonly environment: string;
  readonly canFind: boolean;
  readonly fixState: RepositoryAccountFixState | undefined;
  readonly onFind: () => void;
  readonly onConfirmReplace: () => void;
}) {
  const resolve = useMessages();
  const [expanded, setExpanded] = useState(false);
  const step = useNextStep(group, environment);
  const inlineState = isResolvedAccountFixState(fixState) ? undefined : fixState;
  const finding = inlineState?.status === "finding";
  const showFindButton =
    canFind &&
    !hasActiveAccountUndo(fixState) &&
    (inlineState === undefined ||
      inlineState.status === "finding" ||
      inlineState.status === "failed");
  const showConfirmButton =
    inlineState?.status === "existing-rule" || inlineState?.status === "applying";
  const applying = inlineState?.status === "applying";
  const answer =
    inlineState === undefined ? null : repositoryAccountFixMessage(inlineState, resolve);

  return (
    <li>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md px-3 py-1.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">
            {repositoryReadErrorTitle(group, environment, resolve)}
          </span>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-180")}
          />
        </button>
        {showFindButton ? (
          <Button size="xs" variant="outline" disabled={finding} onClick={onFind}>
            {finding ? <T>Finding account…</T> : <T>Find the right account</T>}
          </Button>
        ) : null}
      </div>
      {answer !== null || showConfirmButton ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 ps-8.5 pe-3 pb-1.5 text-xs text-muted-foreground">
          {answer === null ? null : <p className="min-w-0 break-words">{answer}</p>}
          {showConfirmButton ? (
            <Button size="xs" variant="outline" disabled={applying} onClick={onConfirmReplace}>
              {applying ? (
                <T>Saving…</T>
              ) : (
                <T>
                  Use <Var>{inlineState.account}</Var>
                </T>
              )}
            </Button>
          ) : null}
        </div>
      ) : null}
      {expanded ? (
        <div className="flex flex-col items-start gap-2 ps-8.5 pe-3 pb-2 text-xs text-muted-foreground">
          <p>{repositoryReadErrorReason(group, resolve)}</p>
          {step === null ? null : <p>{step}</p>}
          {group.choosesAccount &&
          (group.reason === "no-access" || group.reason === "signed-out") ? (
            <Button
              size="xs"
              variant="outline"
              render={
                <Link to="/settings/source-control" search={{ machine: group.environmentId }} />
              }
            >
              <T>Choose account</T>
            </Button>
          ) : null}
          {group.names.length === 0 ? null : (
            <ul className="text-foreground">
              {group.names.map((name) => (
                <li key={name} className="break-all">
                  {name}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </li>
  );
}

/** What a list could not read, for the end of the list: it never pushes a row off the screen. */
export function RepositoryReadErrors({
  errors,
  environmentLabels,
  accountFix,
  refreshing,
}: {
  readonly errors: ReadonlyArray<RepositoryReadError>;
  readonly environmentLabels: ReadonlyMap<string, string>;
  readonly accountFix?: RepositoryAccountFix;
  readonly refreshing?: boolean;
}) {
  const gt = useGT();
  const [showsAll, setShowsAll] = useState(false);
  const [fixStates, setFixStates] = useState<ReadonlyMap<string, RepositoryAccountFixState>>(
    () => new Map(),
  );
  const groups = groupRepositoryReadErrors(errors);

  const reconciled = reconcileAccountFixStates(fixStates, groups, refreshing);
  if (reconciled !== fixStates) {
    setFixStates(reconciled);
  }

  const { activeGroups, resolvedEntries } = splitRepositoryReadErrorGroups(groups, reconciled);
  if (activeGroups.length === 0 && resolvedEntries.length === 0) return null;

  const actions = createRepositoryAccountFixActions({
    accountFix,
    getFixState: (ownerKey) => reconciled.get(ownerKey),
    setFixState: (ownerKey, next) => {
      setFixStates((current) => {
        const updated = new Map(current);
        if (next === null) updated.delete(ownerKey);
        else updated.set(ownerKey, next);
        return updated;
      });
    },
  });

  const hidden = activeGroups.length > VISIBLE_REPOSITORY_READ_ERRORS && !showsAll;
  const count = activeGroups.length;
  return (
    <div className="flex flex-col items-start py-2">
      <ul className="w-full">
        {resolvedEntries.map(([ownerKey, state]) => (
          <ResolvedAccountLine
            key={ownerKey}
            state={state}
            onUndo={() => void actions.runUndo(ownerKey)}
          />
        ))}
        {(hidden ? activeGroups.slice(0, VISIBLE_REPOSITORY_READ_ERRORS) : activeGroups).map(
          (group) => {
            const environment = environmentLabels.get(group.environmentId) || gt`Environment`;
            const ownerKey = repositoryReadErrorOwnerKey(group);
            return (
              <RepositoryReadErrorLine
                key={group.key}
                group={group}
                environment={environment}
                canFind={canFindAccountForGroup(
                  group,
                  accountFix?.canFind(group.environmentId) === true,
                )}
                fixState={ownerKey === null ? undefined : reconciled.get(ownerKey)}
                onFind={() => void actions.runFind(group, environment)}
                onConfirmReplace={() => {
                  if (ownerKey !== null) void actions.runConfirmReplace(ownerKey);
                }}
              />
            );
          },
        )}
      </ul>
      {hidden ? (
        <Button size="xs" variant="ghost-muted" onClick={() => setShowsAll(true)}>
          {gt`Show all (${{ count }})`}
        </Button>
      ) : null}
    </div>
  );
}
