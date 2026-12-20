import { assert, describe, it } from "@effect/vitest";

import { makeRetryCooldown } from "./retryCooldown.ts";

describe("retryCooldown", () => {
  it("allows an attempt for a key that never failed", () => {
    const cooldown = makeRetryCooldown(60_000);
    assert.isFalse(cooldown.isCoolingDown("/work", 0));
  });

  it("skips a failed key until the cooldown ends", () => {
    const cooldown = makeRetryCooldown(60_000);
    cooldown.recordFailure("/work", 1_000);
    assert.isTrue(cooldown.isCoolingDown("/work", 1_000));
    assert.isTrue(cooldown.isCoolingDown("/work", 60_999));
    assert.isFalse(cooldown.isCoolingDown("/work", 61_000));
  });

  it("keeps each key apart", () => {
    const cooldown = makeRetryCooldown(60_000);
    cooldown.recordFailure("/repo-a", 0);
    assert.isTrue(cooldown.isCoolingDown("/repo-a", 10));
    assert.isFalse(cooldown.isCoolingDown("/repo-b", 10));
  });

  it("clears the cooldown after a success", () => {
    const cooldown = makeRetryCooldown(60_000);
    cooldown.recordFailure("/work", 0);
    cooldown.recordSuccess("/work");
    assert.isFalse(cooldown.isCoolingDown("/work", 10));
  });
});
