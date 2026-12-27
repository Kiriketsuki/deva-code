import type { IssueTrackerAccountId } from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type { IssueTrackerApi, IssueTrackerError } from "./IssueTracker.ts";

/**
 * The account a standalone tracker call is made as, set by the server around each call; null is
 * the tracker's first account.
 */
export const IssueTrackerAccount = Context.Reference<IssueTrackerAccountId | null>(
  "@deva/source-control-core/server/IssueTrackerHost/IssueTrackerAccount",
  { defaultValue: () => null },
);

/** The tracker with every call made as one account, so no call site can forget to name it. */
export function asIssueTrackerAccount(
  api: IssueTrackerApi,
  accountId: IssueTrackerAccountId | null,
): IssueTrackerApi {
  if (accountId === null) return api;
  return wrapIssueTracker(api, (_input, effect) =>
    Effect.provideService(effect, IssueTrackerAccount, accountId),
  );
}

/** The tracker with `as` around every call. `as` gets the host and the scope that the call names. */
export function wrapIssueTracker<Api extends IssueTrackerApi>(
  api: Api,
  as: <A>(
    input: { readonly host: string; readonly scope?: string },
    effect: Effect.Effect<A, IssueTrackerError>,
  ) => Effect.Effect<A, IssueTrackerError>,
): Api {
  const {
    getIssueSummaries,
    getIssueLink,
    create,
    comment,
    update,
    setState,
    setReaction,
    listTemplates,
    listCandidates,
  } = api;
  // Every key is required here, so a method added to IssueTrackerApi fails to compile until it
  // is wrapped instead of silently running as another account.
  const wrapped: { readonly [K in keyof IssueTrackerApi]-?: IssueTrackerApi[K] | undefined } = {
    kind: api.kind,
    capabilities: api.capabilities,
    withCredential: api.withCredential,
    getViewer: (input) => as(input, api.getViewer(input)),
    listIssues: (input) => as(input, api.listIssues(input)),
    getIssueSummaries: getIssueSummaries && ((input) => as(input, getIssueSummaries(input))),
    getIssue: (input) => as(input, api.getIssue(input)),
    getComments: (input) => as(input, api.getComments(input)),
    getIssueLink: getIssueLink && ((input) => as(input, getIssueLink(input))),
    create: create && ((input) => as(input, create(input))),
    comment: comment && ((input) => as(input, comment(input))),
    update: update && ((input) => as(input, update(input))),
    setState: setState && ((input) => as(input, setState(input))),
    setReaction: setReaction && ((input) => as(input, setReaction(input))),
    listTemplates: listTemplates && ((input) => as(input, listTemplates(input))),
    listCandidates: listCandidates && ((input) => as(input, listCandidates(input))),
  };
  return {
    ...api,
    ...Object.fromEntries(Object.entries(wrapped).filter(([, value]) => value !== undefined)),
  };
}
