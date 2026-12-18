import { makeSourceControlDefinitionRegistry } from "@deva/source-control-core/shared/definition";
import * as GitHub from "@deva/source-control-github/shared/definition";

export const canonicalizeGitCafePullRequestUrl = (value: string): string => value;

export const builtInSourceControlDefinitions = makeSourceControlDefinitionRegistry(
  [GitHub.definition],
  {
    claimChangeRequestUrlsFirst: [],
    recognizeRemotesIn: [GitHub.definition.kind],
  },
);
