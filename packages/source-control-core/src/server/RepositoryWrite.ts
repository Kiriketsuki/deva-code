import * as Context from "effect/Context";

/**
 * Set around an operation that changes something on a host, for the checks before it too. A
 * provider that looks for another login after a refused read does not do so in here: a write runs
 * as the login chosen or found before it, or it fails.
 */
export const InRepositoryWrite = Context.Reference<boolean>(
  "@deva/source-control-core/server/RepositoryWrite/InRepositoryWrite",
  { defaultValue: () => false },
);
