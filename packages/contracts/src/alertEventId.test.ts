import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { AwayAlertItem } from "./awayNotifications.ts";
import { RelayAgentActivityState } from "./relay.ts";

const item = {
  kind: "failure",
  threadId: "thread",
  title: "Run failed",
  body: "Build",
  urgency: "high",
  deepLink: { threadId: "thread" },
  createdAt: "2026-01-01T00:00:00.000Z",
};
const state = {
  environmentId: "env",
  threadId: "thread",
  projectTitle: "Project",
  threadTitle: "Thread",
  phase: "failed",
  headline: "Agent failed",
  modelTitle: "Model",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deepLink: "/threads/env/thread",
};
const eventId = "abcdefghijklmnop";
const { eventId: _item, ...oldItemFields } = AwayAlertItem.fields;
const { eventId: _state, ...oldStateFields } = RelayAgentActivityState.fields;

describe.each([
  ["live alert", AwayAlertItem, Schema.Struct(oldItemFields), item],
  ["push state", RelayAgentActivityState, Schema.Struct(oldStateFields), state],
] as const)("event id on the %s", (_, current, old, value) => {
  const decode = Schema.decodeUnknownSync(current as Schema.ConstraintDecoder<unknown>);
  const decodeOld = Schema.decodeUnknownSync(old as Schema.ConstraintDecoder<unknown>);

  it("reads a payload from an older server", () => {
    expect(decode(value)).toEqual(value);
  });

  it("keeps the id, and an older reader drops it", () => {
    expect(decode({ ...value, eventId })).toEqual({ ...value, eventId });
    expect(decodeOld({ ...value, eventId })).toEqual(value);
  });
});
