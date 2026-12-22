import { AsyncResult } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { hostRequestSnapshot } from "./hostRequestSnapshot";

it("keeps the same account's requests through a pause and an expired query until the reply", () => {
  const before = { accountId: "a", result: AsyncResult.success(["one"]) };
  expect(hostRequestSnapshot(before, { ...before }, true)).toBe(before);
  const paused = hostRequestSnapshot(
    before,
    { accountId: "a", result: AsyncResult.success([]) },
    false,
  );
  expect(paused).toBe(before);
  const resumed = hostRequestSnapshot(
    paused,
    { accountId: "a", result: AsyncResult.initial(true) },
    true,
  );
  expect(resumed).toBe(before);
  const reply = { accountId: "a", result: AsyncResult.success([]) };
  expect(hostRequestSnapshot(resumed, reply, true)).toBe(reply);
});

it("discards requests on an account change or sign-out, including while paused", () => {
  const before = { accountId: "a", result: AsyncResult.success(["one"]) };
  const switched = { accountId: "b", result: AsyncResult.initial(true) };
  expect(hostRequestSnapshot(before, switched, true)).toBe(switched);
  const signedOut = { accountId: null, result: AsyncResult.success([]) };
  const paused = hostRequestSnapshot(before, signedOut, false);
  expect(paused).toBe(signedOut);
  const resumed = { accountId: "a", result: AsyncResult.initial(true) };
  expect(hostRequestSnapshot(paused, resumed, true)).toBe(resumed);
});
