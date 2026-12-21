import {
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  renderThreadConstitutionPrompt,
  type ModelSelection,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  type GovernanceRoleId,
} from "@deva/contracts";
import { AcpProviderCapabilities, makeAcpAdapter } from "@deva/provider-acp/server/adapter";
import {
  defaultAcpInitializeResult,
  makeFakeAcpRuntime,
  type FakeAcpRuntimeController,
} from "@deva/provider-acp/testing";
import * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as AdapterHarness from "@deva/provider-testing/adapterHarness";
import { resolveSelfInvocation } from "@deva/shared/nodeRuntime";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as EffectAcpSchema from "effect-acp/compat";

import { buildCodexTurnStartParams } from "./CodexAdapter.ts";
import { runtimePolicyForTurn } from "../ThreadConstitutionService.ts";
import { resolveEffectiveAuthority } from "@deva/contracts";
import { BUNDLED_CLAUDE_MODEL_CATALOG } from "../../provider/ClaudeModelCatalog.ts";
import {
  buildCodexAdditionalContext,
  buildCodexConstitutionContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "../../provider/CodexDeveloperInstructions.ts";
import {
  claudeRuntimeQueryPolicyForRuntimePolicy,
  makeClaudeQueryOptions,
  resolveClaudeConstitutionTurnAction,
  withClaudeThreadConstitution,
} from "./ClaudeAdapter.ts";

function makeConstitutionInput(
  revision: number,
  threadRole: GovernanceRoleId,
  threadDoc: string,
  cleared = false,
): ProviderAdapter.ProviderThreadConstitutionInput {
  if (cleared) {
    return {
      threadRole: "none",
      revision,
      renderedText: "",
      authorityHeader: "",
      sections: [],
      truncated: false,
      cleared: true,
    };
  }
  const rendered = renderThreadConstitutionPrompt({
    threadRole,
    stakeholders: [],
    mainMergeGrant: null,
    promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS[threadRole],
    threadDoc,
  });
  return {
    threadRole,
    revision,
    renderedText: rendered.text,
    authorityHeader: rendered.authorityHeader,
    sections: rendered.sections,
    truncated: rendered.truncated,
  };
}

const END_TURN: EffectAcpSchema.PromptResponse = { stopReason: "end_turn" };
const promptText = (payload: Omit<EffectAcpSchema.PromptRequest, "sessionId"> | undefined) =>
  (payload?.prompt ?? [])
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");

const policyFor = (threadRole: "answerer" | "reviewer") =>
  runtimePolicyForTurn(
    {
      authorityFor: () => Effect.succeed({ threadRole, ...resolveEffectiveAuthority(threadRole) }),
    },
    ThreadId.make(threadRole),
    ProviderAdapter.ProviderAdapterRuntimePolicy.make({
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: null,
    }),
  );

describe("Thread Constitution across all 6 kept provider adapters", () => {
  it.effect(
    "enforces an Answerer turn with Claude read tools and a non-escalating Codex sandbox",
    () =>
      Effect.gen(function* () {
        const reviewer = claudeRuntimeQueryPolicyForRuntimePolicy(yield* policyFor("reviewer"));
        assert.equal(reviewer.permissionMode, "plan");
        assert.isUndefined(reviewer.tools);
        const policy = yield* policyFor("answerer");
        const claude = claudeRuntimeQueryPolicyForRuntimePolicy(policy);
        assert.equal(claude.permissionMode, "plan");
        assert.deepEqual(claude.tools, ["Read", "Glob", "Grep", "WebSearch", "WebFetch", "Bash"]);
        const codex = yield* buildCodexTurnStartParams({
          nativeThreadId: "answerer",
          codexInput: [{ type: "text", text: "inspect" }],
          runtimePolicy: policy,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        });
        assert.equal(codex.collaborationMode?.mode, "plan");
        assert.equal(codex.sandboxPolicy?.type, "readOnly");
        assert.equal(codex.approvalPolicy, "never");
      }),
  );
  it("claudeAgent: includes constitution in systemPrompt.append and injects revision/post-compaction deltas while skipping leading / slash commands", () => {
    const rev1 = makeConstitutionInput(1, "worker", "Stay strictly on feature/26.");
    const cleared = makeConstitutionInput(2, "none", "", true);

    const startOptions = makeClaudeQueryOptions({
      modelSelection: {
        instanceId: ProviderInstanceId.make("claude-default"),
        model: "claude-sonnet-4-6",
      },
      modelCatalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      nativeThreadId: "claude-session-1",
      title: "Build: constitution",
      resume: false,
      cwd: "/work/deva-code",
      threadConstitution: rev1,
    });
    const appendText =
      typeof startOptions.systemPrompt === "object" && "append" in startOptions.systemPrompt
        ? (startOptions.systemPrompt.append ?? "")
        : "";
    assert.include(appendText, "## Effective Authority (enforced)");
    assert.include(appendText, "Stay strictly on feature/26.");

    const clearedOptions = makeClaudeQueryOptions({
      modelSelection: {
        instanceId: ProviderInstanceId.make("claude-default"),
        model: "claude-sonnet-4-6",
      },
      modelCatalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      nativeThreadId: "claude-session-1",
      title: "Build: constitution",
      resume: true,
      cwd: "/work/deva-code",
      threadConstitution: cleared,
    });
    const clearedAppend =
      typeof clearedOptions.systemPrompt === "object" && "append" in clearedOptions.systemPrompt
        ? (clearedOptions.systemPrompt.append ?? "")
        : "";
    assert.notInclude(clearedAppend, "Stay strictly on feature/26.");

    // Mid-thread revision delta & slash command preservation
    const makeReservation = () => ({
      budget: {
        committed: { bytes: 0, pages: 0 },
        pending: { bytes: 0, pages: 0 },
        compacting: null,
        remainingPages: 100,
        remainingBytes: 1_000_000,
      },
      bytes: 0,
      pages: 0,
      delivered: false,
      refunded: false,
      commit: () => {},
      refund: () => {},
      release: () => {},
    });
    const rev2 = makeConstitutionInput(2, "reviewer", "Read-only audit.");

    const slashMsg = {
      type: "user" as const,
      message: { role: "user" as const, content: "  /compact focus on tests" },
      parent_tool_use_id: null,
    };
    const afterSlash = withClaudeThreadConstitution(slashMsg, rev2, makeReservation());
    assert.strictEqual(afterSlash, slashMsg);

    const normalMsg = {
      type: "user" as const,
      message: { role: "user" as const, content: "Review the diff" },
      parent_tool_use_id: null,
    };
    const afterDelta = withClaudeThreadConstitution(normalMsg, rev2, makeReservation());
    assert.notStrictEqual(afterDelta, normalMsg);
    const deltaJson = JSON.stringify(afterDelta.message.content);
    assert.include(
      deltaJson,
      '<deva_thread_constitution revision=\\"2\\" thread_role=\\"reviewer\\">',
    );
    assert.include(deltaJson, "Read-only audit.");
    assert.include(deltaJson, "Review the diff");

    const afterClear = withClaudeThreadConstitution(normalMsg, cleared, makeReservation());
    const clearJson = JSON.stringify(afterClear.message.content);
    assert.include(
      clearJson,
      '<deva_thread_constitution revision=\\"2\\" thread_role=\\"none\\" cleared=\\"true\\">',
    );

    // N1: after compaction (deliveredRevision === null), do not re-emit cleared="true"
    assert.strictEqual(
      resolveClaudeConstitutionTurnAction({
        constitution: cleared,
        openedConstitutionRevision: undefined,
        deliveredRevision: null,
      }),
      "commit-only",
    );
    assert.strictEqual(
      resolveClaudeConstitutionTurnAction({
        constitution: cleared,
        openedConstitutionRevision: undefined,
        deliveredRevision: undefined,
      }),
      "commit-only",
    );
    assert.strictEqual(
      resolveClaudeConstitutionTurnAction({
        constitution: cleared,
        openedConstitutionRevision: undefined,
        deliveredRevision: 1,
      }),
      "inject",
    );
    assert.strictEqual(
      resolveClaudeConstitutionTurnAction({
        constitution: rev2,
        openedConstitutionRevision: undefined,
        deliveredRevision: null,
      }),
      "inject",
    );
  });

  it("codex: emits numbered kind:'application' entries <= 4,000 UTF-8 bytes and reflects revision changes", () => {
    const rev1 = makeConstitutionInput(1, "worker", "Codex rule 🚀.\n\n".repeat(400));
    const rev2 = makeConstitutionInput(2, "worker", "Updated fix rule.");
    const cleared = makeConstitutionInput(3, "none", "", true);

    const ctx1 = buildCodexAdditionalContext({ model: "gpt-5-codex" }, true, rev1);
    const keys1 = Object.keys(ctx1).filter((k) => k.startsWith("deva_code_constitution_"));
    assert.isAtLeast(keys1.length, 2);
    for (const key of keys1) {
      assert.strictEqual(ctx1[key]?.kind, "application");
      assert.isAtMost(
        Buffer.byteLength(ctx1[key]!.value, "utf8"),
        CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
      );
    }

    const ctx2 = buildCodexConstitutionContext(rev2);
    assert.deepStrictEqual(Object.keys(ctx2), [
      "deva_code_constitution_01",
      "deva_code_constitution_02",
    ]);
    assert.strictEqual(ctx2.deva_code_constitution_01!.value, rev2.authorityHeader);
    assert.include(ctx2.deva_code_constitution_02!.value, "Updated fix rule.");

    assert.deepStrictEqual(buildCodexConstitutionContext(cleared), {});
  });

  it.effect.each(["antigravity", "acpRegistry"] as const)(
    "%s (provider-acp): injects on turn 1, skips unchanged, preserves /, re-injects on revision change and post-compaction",
    (driverName) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make(driverName);
        const instanceId = ProviderInstanceId.make(`${driverName}-test`);
        const threadId = ThreadId.make(`thread-${driverName}-constitution`);
        const selfInvocation = yield* resolveSelfInvocation();
        const prompts: Array<string> = [];
        let controller: FakeAcpRuntimeController | undefined;
        let emitCompactionOnPrompt = false;

        const adapter = yield* makeAcpAdapter({
          instanceId,
          selfInvocation,
          flavor: {
            driver,
            capabilities: AcpProviderCapabilities,
            supportsCompaction: true,
            makeRuntime: (runtimeInput) =>
              Effect.gen(function* () {
                const fake = yield* makeFakeAcpRuntime({
                  sessionId: `ses-${driverName}`,
                  initializeResult: defaultAcpInitializeResult(),
                  configOptions: [],
                  onPrompt: Effect.fn("acp.constitution.onPrompt")(function* (payload) {
                    prompts.push(promptText(payload));
                    if (emitCompactionOnPrompt && controller !== undefined) {
                      emitCompactionOnPrompt = false;
                      yield* controller.emitSessionUpdate({
                        sessionUpdate: "compaction_update",
                        compactionId: "cmp-1",
                        status: "completed",
                      } as unknown as EffectAcpSchema.SessionUpdate);
                    }
                    return END_TURN;
                  }),
                });
                controller = fake.controller;
                yield* Effect.addFinalizer(() => fake.controller.close());
                return fake.attach(runtimeInput);
              }),
          },
        });

        const modelSelection: ModelSelection = { instanceId, model: "default" };
        const harness = yield* AdapterHarness.open(adapter, {
          threadId,
          modelSelection,
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/work/deva-code",
          },
        });
        const thread = yield* harness.ensureThread();

        const rev1 = makeConstitutionInput(1, "worker", "ACP rule v1.");
        const rev2 = makeConstitutionInput(2, "reviewer", "ACP rule v2.");

        // Turn 1: initial inject
        yield* thread.turn("Start work", { threadConstitution: rev1 });
        assert.include(prompts[0]!, '<deva_thread_constitution revision="1" thread_role="worker">');
        assert.include(prompts[0]!, "ACP rule v1.");

        // Turn 2: unchanged revision -> no duplicate constitution block
        yield* thread.turn("Continue work", { threadConstitution: rev1 });
        assert.notInclude(prompts[1]!, "<deva_thread_constitution");

        // Turn 3: leading slash command with rev 2 -> stays untouched
        yield* thread.turn("  /status", { threadConstitution: rev2 });
        assert.strictEqual(prompts[2], "  /status");

        // Turn 4: normal prompt with rev 2 -> mid-thread revision change re-injects; also triggers compaction
        emitCompactionOnPrompt = true;
        yield* thread.turn("Now audit", {
          threadConstitution: rev2,
          runtimePolicy: yield* policyFor("reviewer"),
        });
        assert.include(
          prompts[3]!,
          '<deva_thread_constitution revision="2" thread_role="reviewer">',
        );
        assert.include(prompts[3]!, "ACP rule v2.");

        // Turn 5: post-compaction re-injects latest constitution
        yield* thread.turn("After compaction", { threadConstitution: rev2 });
        assert.include(
          prompts[4]!,
          '<deva_thread_constitution revision="2" thread_role="reviewer">',
        );
        assert.include(prompts[4]!, "ACP rule v2.");
        const failure = yield* thread
          .startTurn("Answer only", {
            runtimePolicy: yield* policyFor("answerer"),
            threadConstitution: makeConstitutionInput(3, "answerer", ""),
          })
          .pipe(Effect.flip);
        assert.include(String(failure.cause), "cannot guarantee read-only");
        assert.lengthOf(prompts, 5);
      }).pipe(Effect.provide(AdapterHarness.testLayer())),
  );
});
