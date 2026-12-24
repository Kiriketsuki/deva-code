import type { RunId } from "@deva/contracts";
import * as IdAllocator from "@deva/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import {
  CLAUDE_PROVIDER,
  CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL,
} from "./Adapters/ClaudeAdapterSupport.ts";

const isProviderAdapterProtocolError = Schema.is(ProviderAdapter.ProviderAdapterProtocolError);
const isProviderAdapterTurnStartError = Schema.is(ProviderAdapter.ProviderAdapterTurnStartError);

/**
 * Claude refuses these before it reads the prompt: replacing a process running background work,
 * launch arguments whose appended system prompt or settings cannot be read, or MCP registration
 * that never answers while the query opens. A query that ends before the turn attaches (such as a
 * rejected resume point) never received the prompt either.
 */
const PROMPT_REFUSAL_TAGS = [
  "ClaudeBackgroundWorkBlocksQueryReplacementError",
  "ClaudeAppendSystemPromptFileError",
  "ClaudeAppendSystemPromptMissingValueError",
  "ClaudeSettingsLaunchArgError",
  "ClaudeMcpRegistrationTimeoutError",
] as const;

export const refusedBeforePrompt = (error: unknown): boolean =>
  PROMPT_REFUSAL_TAGS.some((tag) => Predicate.isTagged(error, tag)) ||
  (isProviderAdapterTurnStartError(error) && error.refusedBeforePrompt === true) ||
  (isProviderAdapterProtocolError(error) &&
    error.driver === CLAUDE_PROVIDER &&
    error.detail === CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL) ||
  (Predicate.hasProperty(error, "cause") && refusedBeforePrompt(error.cause));

/** The provider refused the prompt only because its live process still runs background work. */
export const refusedForBackgroundWork = (error: unknown): boolean =>
  Predicate.isTagged(error, "ClaudeBackgroundWorkBlocksQueryReplacementError") ||
  (Predicate.hasProperty(error, "cause") && refusedForBackgroundWork(error.cause));

export const promptRefusalItemId = (runId: RunId) =>
  IdAllocator.derive.runSignalTurnItem({ runId, signal: "prompt-refused" });

export const startFailureItem = (runId: RunId, error: unknown) =>
  refusedBeforePrompt(error) ? { failureItemId: promptRefusalItemId(runId) } : {};
