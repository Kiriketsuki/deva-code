import { makeThreadShellFixture } from "../../test-fixtures";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@deva/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { mSource } from "gt-react-native";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type ClearAwayUpdatesCommands,
  clearAwayUpdates,
  clearedVisitedAt,
} from "./clear-away-updates";
import { dismissThreadUndoNotice, readThreadUndoNotice } from "./thread-undo-notice";

const environmentId = EnvironmentId.make("primary");

function makeUpdate(id: string, completedAt = "2026-06-01T23:55:00.000Z"): EnvironmentThreadShell {
  return makeThreadShellFixture({
    id: ThreadId.make(id),
    title: id,
    environmentId,
    projectId: ProjectId.make("project"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
    updatedAt: "2026-06-01T23:56:00.000Z",
    latestRun: {
      runId: RunId.make(`run-${id}`),
      status: "completed",
      requestedAt: "2026-06-01T23:50:00.000Z",
      startedAt: "2026-06-01T23:50:00.000Z",
      completedAt,
      assistantMessageId: null,
    },
  });
}

type Request = { action: string; environmentId: string; input: object };

/** Commands that record each request and fail the keys in `failing`, after `held` settles. */
function makeCommands(options: { failing?: ReadonlyArray<string>; held?: Promise<void> } = {}) {
  const requests: Request[] = [];
  const alerts: { title: string; message: string }[] = [];
  const failing = new Set(options.failing);
  const command =
    (action: string) => async (request: { environmentId: string; input: { threadId: string } }) => {
      requests.push({ action, ...request });
      await options.held;
      return failing.has(`${action}:${request.input.threadId}`)
        ? AsyncResult.failure(Cause.fail(new Error(`${action} rejected`)))
        : AsyncResult.success(undefined);
    };
  const commands: ClearAwayUpdatesCommands = {
    visit: command("visit"),
    markUnread: command("markUnread"),
    alert: (title, message) => alerts.push({ title, message }),
    m: mSource,
  };
  return { commands, requests, alerts };
}

afterEach(() => {
  dismissThreadUndoNotice();
});

describe("clearAwayUpdates", () => {
  it("reports a failed digest acknowledgement without offering digest undo", async () => {
    const { commands, alerts } = makeCommands();
    const ack = async () => AsyncResult.failure(Cause.fail(new Error("ack rejected")));
    await clearAwayUpdates(
      { ...commands, ack },
      [],
      [{ environmentId, digestId: "review", canAck: true }],
    );
    expect(alerts).toEqual([{ title: "Could not clear 1 update", message: "ack rejected" }]);
    expect(readThreadUndoNotice()).toBeNull();
  });

  it("acknowledges only permitted server digests even without unread threads", async () => {
    const { commands, requests } = makeCommands();
    const ack = vi.fn(async () => AsyncResult.success({}));
    await clearAwayUpdates(
      { ...commands, ack },
      [],
      [
        { environmentId, digestId: "review", canAck: true },
        { environmentId: EnvironmentId.make("restricted"), digestId: "private", canAck: false },
      ],
    );
    expect(ack.mock.calls).toEqual([[{ environmentId, input: { digestId: "review" } }]]);
    expect(requests).toEqual([]);
  });

  it("visits every listed thread in parallel and offers an undo", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { commands, requests, alerts } = makeCommands({ held });
    const first = makeUpdate("first");
    const second = makeUpdate("second");

    const cleared = clearAwayUpdates(commands, [first, second, first]);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    release();

    expect(await cleared).toBe(2);
    expect(requests).toEqual([
      {
        action: "visit",
        environmentId,
        input: { threadId: first.id, visitedAt: "2026-06-01T23:56:00.000Z" },
      },
      {
        action: "visit",
        environmentId,
        input: { threadId: second.id, visitedAt: "2026-06-01T23:56:00.000Z" },
      },
    ]);
    expect(alerts).toEqual([]);
    expect(readThreadUndoNotice()).toMatchObject({ action: "Cleared", count: 2 });

    requests.length = 0;
    await readThreadUndoNotice()!.undo();

    expect(readThreadUndoNotice()).toBeNull();
    expect(requests).toEqual([
      { action: "markUnread", environmentId, input: { threadId: first.id } },
      { action: "markUnread", environmentId, input: { threadId: second.id } },
    ]);
  });

  it("reports failed visits and restores only the cleared threads", async () => {
    const { commands, requests, alerts } = makeCommands({ failing: ["visit:second"] });
    const first = makeUpdate("first");

    expect(await clearAwayUpdates(commands, [first, makeUpdate("second")])).toBe(1);

    expect(alerts).toEqual([{ title: "Could not clear 1 update", message: "visit rejected" }]);
    expect(readThreadUndoNotice()).toMatchObject({ action: "Cleared", count: 1 });

    requests.length = 0;
    await readThreadUndoNotice()!.undo();

    expect(requests).toEqual([
      { action: "markUnread", environmentId, input: { threadId: first.id } },
    ]);
  });

  it("offers no undo when every visit fails", async () => {
    const { commands, alerts } = makeCommands({ failing: ["visit:first", "visit:second"] });

    expect(await clearAwayUpdates(commands, [makeUpdate("first"), makeUpdate("second")])).toBe(0);

    expect(alerts.map((alert) => alert.title)).toEqual(["Could not clear 2 updates"]);
    expect(readThreadUndoNotice()).toBeNull();
  });

  it("reports an undo that cannot restore a thread", async () => {
    const { commands, alerts } = makeCommands({ failing: ["markUnread:second"] });
    await clearAwayUpdates(commands, [makeUpdate("first"), makeUpdate("second")]);

    await readThreadUndoNotice()!.undo();

    expect(alerts).toEqual([
      { title: "Could not restore 1 update", message: "markUnread rejected" },
    ]);
  });
});

describe("clearedVisitedAt", () => {
  it("uses the later of the server update time and the run completion", () => {
    expect(clearedVisitedAt(makeUpdate("done"))).toBe("2026-06-01T23:56:00.000Z");
    expect(clearedVisitedAt(makeUpdate("late", "2026-06-01T23:57:00.000Z"))).toBe(
      "2026-06-01T23:57:00.000Z",
    );
  });
});
