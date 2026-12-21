import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  DEFAULT_HANDHELD_COMPACTION_THRESHOLD_RATIO,
  DEFAULT_SERVER_SETTINGS,
  HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS,
  HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS,
  HANDHELD_COMPACTION_PROVIDER_CAPABILITIES,
  HandheldCompactionConfirmReseedInput,
  HandheldCompactionError,
  HandheldCompactionId,
  HandheldCompactionMutateInput,
  HandheldCompactionSession,
  KeybindingCommand,
  ProviderThreadId,
  ServerSettings,
  ServerSettingsPatch,
  ThreadId,
  computeHandheldTriggerThreshold,
  estimateHandheldTokenCount,
  estimateReseedSessionTokens,
  getHandheldCompactionProviderCapability,
  resolveEffectiveAutoCompactThreshold,
} from "./index.ts";

const decodeSession = Schema.decodeSync(HandheldCompactionSession);
const decodeMutateInput = Schema.decodeSync(HandheldCompactionMutateInput);
const decodeConfirmReseedInput = Schema.decodeSync(HandheldCompactionConfirmReseedInput);
const decodeServerSettings = Schema.decodeSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeSync(ServerSettingsPatch);
const decodeKeybindingCommand = Schema.decodeSync(KeybindingCommand);

describe("handheldCompaction contracts", () => {
  it("exposes explicit capabilities for all kept providers and a safe fallback", () => {
    const keptProviders = [
      "claudeAgent",
      "codex",
      "antigravity",
      "opencode",
      "pi",
      "deepseekHarness",
      "acpRegistry",
    ] as const;

    expect(Object.keys(HANDHELD_COMPACTION_PROVIDER_CAPABILITIES).toSorted()).toEqual(
      [...keptProviders].toSorted(),
    );

    for (const driver of keptProviders) {
      const capability = getHandheldCompactionProviderCapability(driver);
      expect(capability.clearStrategy).toBe("fresh_context");
      expect(capability.supportsManualTrigger).toBe(true);
      expect(capability.supportsAutoThresholdTrigger).toBe(true);
    }

    expect(getHandheldCompactionProviderCapability("claudeAgent")).toMatchObject({
      usageEventChannel: "provider_turn",
      reportsNativeThreshold: true,
      reseedStrategy: "opening_prompt",
      quoteSlashCommands: false,
    });
    expect(getHandheldCompactionProviderCapability("codex")).toMatchObject({
      usageEventChannel: "provider_turn",
      reportsNativeThreshold: true,
      reseedStrategy: "inject_history_or_opening_prompt",
      quoteSlashCommands: false,
    });
    expect(getHandheldCompactionProviderCapability("antigravity")).toMatchObject({
      usageEventChannel: "provider_thread",
      reportsNativeThreshold: true,
      quoteSlashCommands: true,
    });
    expect(getHandheldCompactionProviderCapability("acpRegistry")).toMatchObject({
      usageEventChannel: "provider_thread",
      reportsNativeThreshold: false,
      quoteSlashCommands: true,
    });
    expect(getHandheldCompactionProviderCapability("pi")).toMatchObject({
      usageEventChannel: "provider_turn",
      reportsNativeThreshold: true,
      quoteSlashCommands: false,
    });
    expect(getHandheldCompactionProviderCapability("opencode")).toMatchObject({
      usageEventChannel: "provider_turn",
      reportsNativeThreshold: true,
      quoteSlashCommands: false,
    });

    const unknown = getHandheldCompactionProviderCapability("future-custom-provider");
    expect(unknown.supportsManualTrigger).toBe(true);
    expect(unknown.supportsAutoThresholdTrigger).toBe(false);
    expect(unknown.quoteSlashCommands).toBe(true);
  });

  it("computes trigger thresholds preferring autoCompactThreshold over maxTokens", () => {
    expect(
      computeHandheldTriggerThreshold({ autoCompactThreshold: 160_000, maxTokens: 200_000 }, 0.85),
    ).toBe(136_000);
    expect(
      computeHandheldTriggerThreshold({ autoCompactThreshold: null, maxTokens: 200_000 }, 0.85),
    ).toBe(170_000);
    expect(
      computeHandheldTriggerThreshold({ autoCompactThreshold: 0, maxTokens: 100_000 }, 0.5),
    ).toBe(50_000);
    expect(
      computeHandheldTriggerThreshold({ autoCompactThreshold: null, maxTokens: null }, 0.85),
    ).toBeNull();
    expect(computeHandheldTriggerThreshold({ maxTokens: 100_000 }, 0)).toBeNull();
  });

  describe("resolveEffectiveAutoCompactThreshold", () => {
    it("tier 1: a live reported threshold wins and clamps to the window", () => {
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "claudeAgent",
          maxTokens: 1_000_000,
          reportedAutoCompactThreshold: 700_000,
          policy: { reserveTokens: 33_000 },
        }),
      ).toBe(700_000);
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "antigravity",
          maxTokens: 512_000,
          reportedAutoCompactThreshold: 800_000,
        }),
      ).toBe(512_000);
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "antigravity",
          maxTokens: null,
          reportedAutoCompactThreshold: 800_000,
        }),
      ).toBe(800_000);
      // A zero or negative report is not a threshold. Tier 2 and 3 take over.
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "pi",
          maxTokens: 64_000,
          reportedAutoCompactThreshold: 0,
        }),
      ).toBe(64_000 - 16_384);
    });

    it("tier 2: manifest policy fields apply in order and clamp to the window", () => {
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "antigravity",
          maxTokens: 1_000_000,
          policy: { thresholdTokens: 256_000 },
        }),
      ).toBe(256_000);
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "antigravity",
          maxTokens: 128_000,
          policy: { thresholdTokens: 256_000 },
        }),
      ).toBe(128_000);
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "codex",
          maxTokens: 500_000,
          policy: { ratio: 0.65, blockingRatio: 0.9 },
          asyncCompaction: true,
        }),
      ).toBe(325_000);
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "codex",
          maxTokens: 500_000,
          policy: { ratio: 0.65, blockingRatio: 0.9 },
          asyncCompaction: false,
        }),
      ).toBe(450_000);
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "claudeAgent",
          maxTokens: 1_000_000,
          policy: { reserveTokens: 33_000, highWindowCapTokens: 400_000 },
        }),
      ).toBe(367_000);
      expect(
        resolveEffectiveAutoCompactThreshold({
          driverKind: "opencode",
          maxTokens: 128_000,
          policy: { reserveTokens: 20_000 },
        }),
      ).toBe(108_000);
    });

    it("tier 3: conservative driver fallback when no policy or live value exists", () => {
      const resolve = (driverKind: string, maxTokens: number | null, asyncCompaction?: boolean) =>
        resolveEffectiveAutoCompactThreshold({
          driverKind,
          maxTokens,
          ...(asyncCompaction === undefined ? {} : { asyncCompaction }),
        });

      // Claude: 200k keeps the full window, 1M caps at 400k, both minus the 33k reserve.
      expect(resolve("claudeAgent", 200_000)).toBe(167_000);
      expect(resolve("claudeAgent", 1_000_000)).toBe(367_000);
      expect(resolve("claudeAgent", null)).toBeNull();

      // Codex defaults to blocking (90%) because handheld compaction turns async compaction off.
      // An explicit `asyncCompaction: true` gives 65%. Floors to an int.
      expect(resolve("codex", 272_000)).toBe(244_800);
      expect(resolve("codex", 500_000)).toBe(450_000);
      expect(resolve("codex", 500_000, true)).toBe(325_000);
      expect(resolve("codex", 272_001)).toBe(244_800);
      expect(resolve("codex", null)).toBeNull();

      // Antigravity compacts at 256k at most.
      expect(resolve("antigravity", 1_000_000)).toBe(256_000);
      expect(resolve("antigravity", 512_000)).toBe(256_000);
      expect(resolve("antigravity", 128_000)).toBe(128_000);
      expect(resolve("antigravity", null)).toBe(256_000);

      expect(resolve("opencode", 64_000)).toBe(44_000);
      expect(resolve("opencode", 200_000)).toBe(180_000);
      expect(resolve("opencode", 1_000_000)).toBe(980_000);
      expect(resolve("opencode", null)).toBeNull();

      expect(resolve("pi", 64_000)).toBe(47_616);
      expect(resolve("pi", null)).toBeNull();

      // Opaque ACP Registry agents: the window itself, so the user ratio applies once.
      expect(resolve("acpRegistry", 400_000)).toBe(400_000);
      expect(resolve("acpRegistry", null)).toBeNull();

      expect(resolve("future-custom-provider", 100_000)).toBeNull();
    });

    it("codex with no reported threshold resolves to blocking 90%, then 85% of that", () => {
      const autoCompactThreshold = resolveEffectiveAutoCompactThreshold({
        driverKind: "codex",
        maxTokens: 1_000_000,
      });
      expect(autoCompactThreshold).toBe(900_000);
      expect(
        computeHandheldTriggerThreshold({ autoCompactThreshold, maxTokens: 1_000_000 }, 0.85),
      ).toBe(765_000);
    });

    it("keeps a positive floor when the reserve exceeds the window", () => {
      expect(
        resolveEffectiveAutoCompactThreshold({ driverKind: "claudeAgent", maxTokens: 20_000 }),
      ).toBe(1);
    });

    it("feeds the user ratio against the resolved threshold, not the raw window", () => {
      const autoCompactThreshold = resolveEffectiveAutoCompactThreshold({
        driverKind: "claudeAgent",
        maxTokens: 1_000_000,
      });
      expect(
        computeHandheldTriggerThreshold({ autoCompactThreshold, maxTokens: 1_000_000 }, 0.85),
      ).toBe(311_950);
    });
  });

  it("estimates token counts using UTF-8 bytes divided by 4 rounded up", () => {
    expect(estimateHandheldTokenCount("")).toBe(0);
    expect(estimateHandheldTokenCount("abcd")).toBe(1);
    expect(estimateHandheldTokenCount("abcde")).toBe(2);
    // "🚀" is 4 UTF-8 bytes -> 1 token; "é" is 2 UTF-8 bytes -> 2 + 4 = 6 bytes -> 2 tokens
    expect(estimateHandheldTokenCount("🚀")).toBe(1);
    expect(estimateHandheldTokenCount("🚀é")).toBe(2);

    expect(
      estimateReseedSessionTokens(
        [
          { checked: true, tokenEstimate: 25 },
          { checked: false, tokenEstimate: 100 },
          { checked: true, tokenEstimate: 15 },
        ],
        [
          { included: true, tokenEstimate: 40 },
          { included: false, tokenEstimate: 90 },
        ],
        "abcdefgh",
      ),
    ).toBe(25 + 15 + 40 + 2);
    expect(estimateReseedSessionTokens([], [], "   ")).toBe(0);
  });

  it("enforces schema bounds on sessions, mutations, settings, and keybindings", () => {
    const now = DateTime.makeUnsafe("2026-12-19T00:00:00.000Z");
    const validSession = decodeSession({
      id: HandheldCompactionId.make("hc:1"),
      threadId: ThreadId.make("thread-1"),
      providerThreadId: ProviderThreadId.make("pt-1"),
      status: "paused_for_compaction",
      triggerReason: "threshold",
      awayModePaused: true,
      usage: {
        usedTokens: 140_000,
        maxTokens: 200_000,
        autoCompactThreshold: 160_000,
        triggerThresholdTokens: 136_000,
        source: "provider_turn",
      },
      items: [
        {
          id: "item-1",
          category: "goal",
          text: "Ship handheld compaction",
          checked: true,
          pinned: true,
          source: "extracted",
          tokenEstimate: 6,
        },
      ],
      sections: [],
      userNotes: "",
      estimatedReseedTokens: 6,
      extractionError: null,
      reseedRunId: null,
      reseedError: null,
      createdAt: DateTime.formatIso(now),
      updatedAt: DateTime.formatIso(now),
    });
    expect(validSession.status).toBe("paused_for_compaction");

    expect(() =>
      decodeMutateInput({
        threadId: "thread-1",
        mutation: {
          type: "addItem",
          category: "goal",
          text: "x".repeat(HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS + 1),
        },
      }),
    ).toThrow();

    expect(DEFAULT_SERVER_SETTINGS.handheldCompactionEnabled).toBe(false);
    expect(DEFAULT_SERVER_SETTINGS.handheldCompactionThresholdRatio).toBe(
      DEFAULT_HANDHELD_COMPACTION_THRESHOLD_RATIO,
    );

    const decodedSettings = decodeServerSettings({
      handheldCompactionEnabled: true,
      handheldCompactionThresholdRatio: 0.75,
    });
    expect(decodedSettings.handheldCompactionEnabled).toBe(true);
    expect(decodedSettings.handheldCompactionThresholdRatio).toBe(0.75);

    expect(() => decodeServerSettingsPatch({ handheldCompactionThresholdRatio: 0.49 })).toThrow();
    expect(() => decodeServerSettingsPatch({ handheldCompactionThresholdRatio: 0.96 })).toThrow();

    expect(decodeKeybindingCommand("thread.handheldCompact")).toBe("thread.handheldCompact");

    const confirmWithNotes = decodeConfirmReseedInput({
      threadId: "thread-1",
      userNotes: "Keep the migration script.",
    });
    expect(confirmWithNotes.userNotes).toBe("Keep the migration script.");
    expect(() =>
      decodeConfirmReseedInput({
        threadId: "thread-1",
        userNotes: "x".repeat(HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS + 1),
      }),
    ).toThrow();

    const detailedError = new HandheldCompactionError({
      code: "invalid_state",
      threadId: ThreadId.make("thread-1"),
      status: "paused_for_compaction",
      detail: "Cannot clear and reseed while a run is active on this thread.",
    });
    expect(detailedError.message).toBe(
      "Cannot clear and reseed while a run is active on this thread.",
    );
  });
});
