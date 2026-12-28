import { assert, it } from "@effect/vitest";
import { IsoDateTime, ThreadId } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { assertSessionChangesConstitution } from "../ws.ts";
import {
  type ConstitutionChangeCaller,
  decideConstitutionChange,
} from "./constitutionChangeDecision.ts";

const A = ThreadId.make("thread:a");
const B = ThreadId.make("thread:b");
const NOW = "2026-12-28T12:00:00.000Z";
const LATER = IsoDateTime.make("2026-12-28T12:00:01.000Z");

const thread = (
  constitution: Partial<Extract<ConstitutionChangeCaller, { kind: "thread" }>["constitution"]>,
  facts: { readonly canSpawn?: boolean; readonly targetDescends?: boolean } = {},
): ConstitutionChangeCaller => ({
  kind: "thread",
  constitution: { threadId: B, threadRole: "owner", ...constitution },
  canSpawn: facts.canSpawn ?? true,
  targetDescends: facts.targetDescends ?? false,
});

// The table "The rights, enforced by the server" of issue 509.
it("decides each caller of the table in one place", () => {
  const helper = { threadRole: "answerer", tunesThreadId: A, tuneEndsAt: LATER } as const;
  const table: ReadonlyArray<readonly [string, ConstitutionChangeCaller, string]> = [
    ["a person", { kind: "person" }, "write"],
    ["a client of the person", { kind: "client" }, "write"],
    ["a linked computer", { kind: "foreign" }, "linked environment"],
    [
      "a thread itself",
      thread({ threadId: A, threadRole: "worker" }, { canSpawn: false }),
      "write",
    ],
    ["an Owner above it", thread({}, { targetDescends: true }), "write"],
    ["an Orch above it", thread({ threadRole: "orch" }, { targetDescends: true }), "write"],
    [
      "an Owner that starts none",
      thread({}, { targetDescends: true, canSpawn: false }),
      "Only an Owner or Orch",
    ],
    [
      "a worker above it",
      thread({ threadRole: "worker" }, { targetDescends: true }),
      "Only an Owner or Orch",
    ],
    ["an unrelated Owner", thread({}), "does not descend"],
    ["its helper", thread(helper), "propose"],
    ["its ended helper", thread({ ...helper, tuneEndsAt: IsoDateTime.make(NOW) }), "has ended"],
    ["a helper of another thread", thread({ ...helper, tunesThreadId: B }), "own target"],
    ["a helper above it", thread({ ...helper, tunesThreadId: B }, { targetDescends: true }), "own"],
  ];
  for (const [label, caller, expected] of table) {
    const decision = decideConstitutionChange(caller, A, NOW);
    const text = "allow" in decision ? decision.allow : decision.refuse;
    assert.include(text, expected, label);
  }
});

it.effect("a socket session that is no person changes no Constitution, tools or skills", () =>
  Effect.gen(function* () {
    for (const subject of ["browser", "desktop-bootstrap", "one-time-token"]) {
      assert.isTrue(
        Exit.isSuccess(yield* Effect.exit(assertSessionChangesConstitution(subject, A))),
      );
    }
    for (const subject of ["cli-issued-session", "mcp-client", "mcp-approval:peer-link:auto"]) {
      const refused = yield* Effect.flip(assertSessionChangesConstitution(subject, A));
      assert.equal(refused._tag, "EnvironmentAuthorizationError");
    }
  }),
);
