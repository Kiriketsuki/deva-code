import {
  groupRepositoryReadErrors,
  repositoryReadErrorReason,
  repositoryReadErrorTitle,
  tokenStep,
  VISIBLE_REPOSITORY_READ_ERRORS,
  type RepositoryReadError,
  type RepositoryReadErrorGroup,
} from "@deva/client-runtime/repository-read-errors";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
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

function RepositoryReadErrorLine({
  group,
  environment,
}: {
  group: RepositoryReadErrorGroup;
  environment: string;
}) {
  const resolve = useMessages();
  const [expanded, setExpanded] = useState(false);
  const step = useNextStep(group, environment);
  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1">
          {repositoryReadErrorTitle(group, environment, resolve)}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-180")}
        />
      </button>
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
}: {
  errors: ReadonlyArray<RepositoryReadError>;
  environmentLabels: ReadonlyMap<string, string>;
}) {
  const gt = useGT();
  const [showsAll, setShowsAll] = useState(false);
  const groups = groupRepositoryReadErrors(errors);
  if (groups.length === 0) return null;
  const hidden = groups.length > VISIBLE_REPOSITORY_READ_ERRORS && !showsAll;
  const count = groups.length;
  return (
    <div className="flex flex-col items-start py-2">
      <ul className="w-full">
        {(hidden ? groups.slice(0, VISIBLE_REPOSITORY_READ_ERRORS) : groups).map((group) => (
          <RepositoryReadErrorLine
            key={group.key}
            group={group}
            environment={environmentLabels.get(group.environmentId) || gt`Environment`}
          />
        ))}
      </ul>
      {hidden ? (
        <Button size="xs" variant="ghost-muted" onClick={() => setShowsAll(true)}>
          {gt`Show all (${{ count }})`}
        </Button>
      ) : null}
    </div>
  );
}
