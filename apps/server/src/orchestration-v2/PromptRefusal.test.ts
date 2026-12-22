import { assert, it } from "@effect/vitest";
import { ProviderThreadId, RunId, ThreadId } from "@deva/contracts";
import * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import {
  CLAUDE_PROVIDER,
  CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL,
} from "./Adapters/ClaudeAdapterSupport.ts";
import { promptRefusalItemId, startFailureItem } from "./PromptRefusal.ts";

const runId = RunId.make("refused-run");

it.each([
  "ClaudeBackgroundWorkBlocksQueryReplacementError",
  "ClaudeAppendSystemPromptFileError",
  "ClaudeAppendSystemPromptMissingValueError",
  "ClaudeSettingsLaunchArgError",
  "ClaudeMcpRegistrationTimeoutError",
])("marks a nested %s on the failure item", (_tag) => {
  assert.deepEqual(startFailureItem(runId, { cause: { _tag } }), {
    failureItemId: promptRefusalItemId(runId),
  });
});

it("marks explicit refusals and a Claude query that ends before attachment", () => {
  const expected = { failureItemId: promptRefusalItemId(runId) };
  assert.deepEqual(
    startFailureItem(
      runId,
      new ProviderAdapter.ProviderAdapterTurnStartError({
        driver: CLAUDE_PROVIDER,
        runId,
        threadId: ThreadId.make("thread"),
        providerThreadId: ProviderThreadId.make("provider"),
        refusedBeforePrompt: true,
      }),
    ),
    expected,
  );
  assert.deepEqual(
    startFailureItem(
      runId,
      new ProviderAdapter.ProviderAdapterProtocolError({
        driver: CLAUDE_PROVIDER,
        detail: CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL,
      }),
    ),
    expected,
  );
});

it("keeps the default error ID after the provider accepts a prompt", () => {
  assert.deepEqual(
    startFailureItem(
      runId,
      new ProviderAdapter.ProviderAdapterProtocolError({
        driver: CLAUDE_PROVIDER,
        detail: "Stream failed after acceptance",
      }),
    ),
    {},
  );
});
