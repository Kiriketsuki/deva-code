// oxlint-disable effecttsgo/node-builtin-import -- the reader is plain async I/O over a fixture profile.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { symlinksSupported } from "@deva/shared/testing/symlinks";
import { describe, expect, it } from "@effect/vitest";

import {
  boardMessage,
  brainPath,
  COORDINATOR,
  defaultRoster,
  fingerprintTree,
  jsonl,
  makeProfile,
  NARRATOR,
  PNG_BYTES,
  removeProfile,
  swarmPath,
  transcriptPath,
  WORKER_ONE,
  WORKER_TWO,
  writeFile,
  writeSwarm,
} from "./SwarmBoard.testkit.ts";
import { makeSwarmFileCaches } from "./SwarmBoardFiles.ts";
import {
  foldBoardLines,
  EMPTY_BOARD_AGGREGATE,
  memberStateOf,
  mentionsOf,
  parseRoster,
  parseScreenshotLines,
  stepFailureOf,
  summarizeTranscriptLines,
  STEP_ERROR_SETTLE_MS,
} from "./SwarmBoardParsing.ts";
import { readAntigravitySwarmSnapshot, verifyScreenshotPath } from "./SwarmBoardReader.ts";

const NOW = Date.parse("2026-12-20T10:00:00Z");

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, args });
const planner = (
  index: number,
  calls: ReadonlyArray<unknown> = [],
  extra: Record<string, unknown> = {},
) => ({ step_index: index, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: calls, ...extra });
const generic = (index: number, status: string, content = "") => ({
  step_index: index,
  type: "GENERIC",
  status,
  content,
});
const uiCard = (index: number) => ({
  step_index: index,
  type: "SYSTEM_MESSAGE",
  source: "SYSTEM_SDK",
  status: "DONE",
});
const lines = (rows: ReadonlyArray<unknown>) => rows.map((row) => JSON.stringify(row));
const summarize = (rows: ReadonlyArray<unknown>) =>
  summarizeTranscriptLines(lines(rows), { totalLines: rows.length, requireBoundary: false });
const stateOf = (rows: ReadonlyArray<unknown>, activeBackground = false) => {
  const summary = summarize(rows);
  return memberStateOf(
    { killed: false, wakeMode: "working" },
    summary === null ? null : { idle: summary.idle, activeBackground },
  );
};

async function withProfile(run: (profile: string) => Promise<void>) {
  const profile = await makeProfile();
  try {
    await run(profile);
  } finally {
    await removeProfile(profile);
  }
}

const read = (
  profile: string,
  conversationId: string,
  caches = makeSwarmFileCaches(),
  nowMs = NOW,
) => readAntigravitySwarmSnapshot(caches, { profileDirectory: profile, conversationId, nowMs });

describe("swarm transcript state", () => {
  it("reads working, waiting and swarm_wait turns", () => {
    expect(stateOf([planner(0, [call("run_command", { toolSummary: "Unit tests" })])])).toBe(
      "working",
    );
    expect(stateOf([planner(0, [], { content: "Done. The stack is up." })])).toBe("waiting");
    const parked = [planner(0, [call("swarm_wait")]), generic(1, "DONE"), uiCard(2)];
    expect(stateOf(parked)).toBe("waiting");
    expect(summarize(parked)?.activity).toBe("");
    // A failed swarm_wait lets the turn go on.
    expect(stateOf([planner(0, [call("swarm_wait")]), generic(1, "ERROR")])).toBe("working");
  });

  it("keeps a member working while its own background command runs", () => {
    const rows = [
      planner(0, [call("run_command", { IsDaemon: "false", toolSummary: "Build app" })]),
      generic(1, "RUNNING", "Started background task with task id: task-1"),
      planner(2, [], { content: "Build started." }),
    ];
    const summary = summarize(rows);
    expect(summary?.idle).toBe(true);
    expect(summary?.backgroundCommands).toEqual([["task-1", "Build app"]]);
    expect(stateOf(rows, true)).toBe("working");
    // A reply asking the user something waits on the user, whatever still runs.
    const asking = [...rows.slice(0, 2), planner(2, [], { content: "Should I deploy it?" })];
    expect(summarize(asking)?.backgroundCommands).toEqual([]);
  });

  it("reports killed members and falls back to wake_mode without a transcript", () => {
    const roster = parseRoster(
      JSON.stringify({
        members: {
          a: { conversation_id: WORKER_ONE, killed: true },
          b: { conversation_id: WORKER_TWO, phase: "KILLED" },
          c: { conversation_id: NARRATOR, desired_state: "KILLED" },
          d: { conversation_id: COORDINATOR, wake_mode: "mentions" },
          e: { conversation_id: COORDINATOR, wake_mode: "working" },
        },
      }),
    );
    expect(roster?.members.map((member) => memberStateOf(member, null))).toEqual([
      "killed",
      "killed",
      "killed",
      "waiting",
      "working",
    ]);
  });

  it("classifies the newest failed step", () => {
    const quota = summarize([{ type: "ERROR_MESSAGE", error: "RESOURCE_EXHAUSTED: quota" }]);
    expect(stepFailureOf(quota?.last ?? null, NOW, NOW)).toEqual({
      kind: "quota",
      text: "RESOURCE_EXHAUSTED: quota",
    });
    const toolError = summarize([planner(0, [call("edit_file")]), generic(1, "ERROR")]);
    // A failed tool step counts only once it has stayed the newest step for a while.
    expect(stepFailureOf(toolError?.last ?? null, NOW, NOW)).toBeNull();
    expect(stepFailureOf(toolError?.last ?? null, NOW, NOW + STEP_ERROR_SETTLE_MS)?.kind).toBe(
      "error",
    );
  });
});

describe("swarm board parsing", () => {
  it("matches @name, copy prefixes and @all case-insensitively at word starts", () => {
    const names = ["coordinator", "worker-1", "worker-2", "narrator"];
    expect(mentionsOf("@Worker-1, check this", names)).toEqual({
      mentions: ["worker-1"],
      all: false,
    });
    expect(mentionsOf("@worker take a look", names).mentions).toEqual(["worker-1", "worker-2"]);
    expect(mentionsOf("mail me at ops@worker-1 or @ALL", names)).toEqual({
      mentions: [],
      all: true,
    });
    expect(mentionsOf("@worker-12 and @coordinatorx", names).mentions).toEqual([]);
  });

  it("parses POSIX and Windows screenshot lines", () => {
    const text = [
      "Screenshot: /tmp/shot.png | first pass",
      "- Screenshot: `C:\\Users\\me\\a.jpeg` | windows",
      "* screenshot: C:/Users/me/b.webp",
      "Screenshot: relative/c.png",
      "Screenshot: /tmp/notes.txt",
    ].join("\n");
    expect(parseScreenshotLines(text)).toEqual([
      { path: "/tmp/shot.png", caption: "first pass" },
      { path: "C:\\Users\\me\\a.jpeg", caption: "windows" },
      { path: "C:/Users/me/b.webp", caption: "" },
    ]);
  });

  it("aggregates edges, posts and worker screenshots", () => {
    const roster = parseRoster(JSON.stringify({ members: defaultRoster() }));
    if (roster === null) throw new Error("roster");
    const aggregate = foldBoardLines(
      EMPTY_BOARD_AGGREGATE,
      roster,
      lines([
        boardMessage(1, "coordinator", "@worker-1 build it. Screenshot: /tmp/brief.png"),
        boardMessage(2, "worker-1", "@coordinator done\nScreenshot: /tmp/a.png | after"),
        boardMessage(3, "coordinator", "@all thanks"),
        boardMessage(4, "narrator", "@worker-1 summary"),
        { seq: 5, agent: "coordinator", text: "@worker-2", control: { op: "create" } },
      ]),
    );
    expect(aggregate.totalMessages).toBe(5);
    expect(aggregate.headSeq).toBe(5);
    expect(aggregate.posts.get("coordinator")?.count).toBe(2);
    expect([...aggregate.edges.values()]).toEqual([
      { from: "coordinator", to: "worker-1", count: 2, direct: 1, viaAll: 1 },
      { from: "worker-1", to: "coordinator", count: 1, direct: 1, viaAll: 0 },
      { from: "coordinator", to: "worker-2", count: 1, direct: 0, viaAll: 1 },
    ]);
    // The coordinator's brief quotes the format; only the worker's line counts.
    expect([...aggregate.screenshots.keys()]).toEqual(["/tmp/a.png"]);
  });
});

describe("readAntigravitySwarmSnapshot", () => {
  it("resolves coordinator ownership and worker membership", () =>
    withProfile(async (profile) => {
      await writeSwarm(profile, {
        board: [boardMessage(1, "coordinator", "@worker-1 go"), boardMessage(2, "worker-1", "ok")],
        plan: {
          goal: { title: "Fix layouts", line: "Audit then fix" },
          tasks: { "worker-1": "Audit panes" },
          threads: [{ id: "t1", title: "Panes", goal: "One card", tasks: ["worker-1"] }],
        },
      });
      const owned = await read(profile, COORDINATOR);
      expect(owned?.swarmId).toBe(COORDINATOR);
      expect(owned?.currentMember).toBe("coordinator");
      expect(owned?.goal).toEqual({ title: "Fix layouts", line: "Audit then fix" });
      expect(owned?.planThreads[0]?.tasks).toEqual(["worker-1"]);
      const worker = owned?.members.find((member) => member.name === "worker-1");
      expect(worker).toMatchObject({ unreadCount: 1, postCount: 1, taskSummary: "Audit panes" });
      const membership = await read(profile, WORKER_ONE);
      expect(membership?.swarmId).toBe(COORDINATOR);
      expect(membership?.currentMember).toBe("worker-1");
      expect(await read(profile, "../escape")).toBeNull();
      expect(await read(profile, "dddddddd-1111-4222-8333-444444444444")).toBeNull();
    }));

  it("rescans worker rosters at most every three seconds", () =>
    withProfile(async (profile) => {
      const caches = makeSwarmFileCaches();
      expect(await read(profile, WORKER_ONE, caches, NOW)).toBeNull();
      await writeSwarm(profile);
      expect(await read(profile, WORKER_ONE, caches, NOW + 2999)).toBeNull();
      expect((await read(profile, WORKER_ONE, caches, NOW + 3000))?.swarmId).toBe(COORDINATOR);
    }));

  it("reads swarms under qualified conversation ids", () =>
    withProfile(async (profile) => {
      const swarmId = "v1/realm/actor@host/leaf-1";
      await writeSwarm(profile, { swarmId });
      expect((await read(profile, swarmId))?.swarmId).toBe(swarmId);
      expect((await read(profile, WORKER_ONE))?.swarmId).toBe(swarmId);
    }));

  it("folds appended board lines and recomputes after a rewrite", () =>
    withProfile(async (profile) => {
      const caches = makeSwarmFileCaches();
      await writeSwarm(profile, { board: [boardMessage(1, "coordinator", "@worker-1 go")] });
      const first = await read(profile, COORDINATOR, caches);
      expect(first?.totalMessages).toBe(1);
      expect((await read(profile, COORDINATOR, caches))?.etag).toBe(first?.etag);
      const board = swarmPath(profile, COORDINATOR, "board.jsonl");
      await NodeFSP.appendFile(board, jsonl([boardMessage(2, "worker-1", "@coordinator ok")]));
      const appended = await read(profile, COORDINATOR, caches);
      expect(appended?.totalMessages).toBe(2);
      expect(appended?.etag).not.toBe(first?.etag);
      await NodeFSP.writeFile(board, jsonl([boardMessage(1, "worker-2", "fresh board")]));
      const rewritten = await read(profile, COORDINATOR, caches);
      expect(rewritten?.messages.map((message) => message.agent)).toEqual(["worker-2"]);
      expect(rewritten?.edges).toEqual([]);
    }));

  it("derives member state from transcripts and undelivered stop notices", () =>
    withProfile(async (profile) => {
      await writeSwarm(profile);
      await writeFile(
        transcriptPath(profile, WORKER_ONE),
        jsonl([
          planner(0, [call("run_command", { IsDaemon: "false", toolSummary: "Build app" })]),
          generic(1, "RUNNING", "Started background task with task id: task-1"),
          planner(2, [], { content: "Build started." }),
        ]),
      );
      await writeFile(
        transcriptPath(profile, WORKER_TWO),
        jsonl([planner(0, [], { content: "Finished." })]),
      );
      const busy = await read(profile, COORDINATOR);
      expect(busy?.members.find((member) => member.name === "worker-1")).toMatchObject({
        state: "working",
        activity: "Build app",
        activityKind: "tool",
        stepCount: 3,
      });
      expect(busy?.members.find((member) => member.name === "worker-2")?.state).toBe("waiting");
      // No transcript: wake_mode decides.
      expect(busy?.members.find((member) => member.name === "narrator")?.state).toBe("waiting");
      const messages = brainPath(profile, WORKER_ONE, ".system_generated", "messages");
      await writeFile(NodePath.join(messages, "undelivered", "msg-1"), "");
      await writeFile(
        NodePath.join(messages, "msg-1.json"),
        JSON.stringify({ sender: "task-1", content: 'Task id "task-1" finished with code 0' }),
      );
      const stopped = await read(profile, COORDINATOR);
      expect(stopped?.members.find((member) => member.name === "worker-1")?.state).toBe("waiting");
      expect(stopped?.etag).not.toBe(busy?.etag);
    }));

  it("reads a bounded tail of a large transcript", () =>
    withProfile(async (profile) => {
      await writeSwarm(profile);
      const filler = Array.from({ length: 4000 }, (_, index) =>
        generic(index, "DONE", "x".repeat(120)),
      );
      await writeFile(
        transcriptPath(profile, WORKER_ONE),
        jsonl([...filler, planner(4000, [call("read_file", { Path: "/src/app.ts" })])]),
      );
      const worker = (await read(profile, COORDINATOR))?.members.find(
        (member) => member.name === "worker-1",
      );
      expect(worker).toMatchObject({ stepCount: 4001, activity: "Read app.ts", state: "working" });
    }));

  it("confines screenshots to the poster's brain folder", () =>
    withProfile(async (profile) => {
      const inside = brainPath(profile, WORKER_ONE, "shots", "after.png");
      const otherMember = brainPath(profile, WORKER_TWO, "shots", "theirs.png");
      await writeFile(inside, PNG_BYTES);
      await writeFile(otherMember, PNG_BYTES);
      await writeFile(NodePath.join(profile, "outside.png"), PNG_BYTES);
      const escape = `${brainPath(profile, WORKER_ONE)}${NodePath.sep}..${NodePath.sep}..${NodePath.sep}outside.png`;
      await writeSwarm(profile, {
        board: [
          boardMessage(1, "worker-1", `Screenshot: ${inside} | after`),
          boardMessage(2, "worker-1", `Screenshot: ${otherMember} | not mine`),
          boardMessage(3, "worker-1", `Screenshot: ${escape}`),
          boardMessage(4, "coordinator", `Screenshot: ${inside} | brief`),
          boardMessage(
            5,
            "worker-1",
            `Screenshot: ${inside.replace("after.png", "af%74er.png")} | encoded`,
          ),
        ],
      });
      const snapshot = await read(profile, COORDINATOR);
      expect(snapshot?.screenshots.map((shot) => [shot.agent, shot.caption])).toEqual([
        ["worker-1", "after"],
      ]);
      expect(snapshot?.messages[0]?.screenshotPaths).toEqual([inside]);
      expect(await verifyScreenshotPath(profile, WORKER_ONE, "//server/share/a.png")).toBeNull();
      expect(
        await verifyScreenshotPath(profile, WORKER_ONE, "\\\\server\\share\\a.png"),
      ).toBeNull();
      expect(await verifyScreenshotPath(profile, WORKER_ONE, inside)).toMatchObject({
        filePath: inside,
      });
      if (NodePath.sep === "\\") {
        // Windows also accepts the forward-slash spelling of a drive path.
        expect(
          await verifyScreenshotPath(profile, WORKER_ONE, inside.replaceAll("\\", "/")),
        ).toMatchObject({ filePath: inside });
      }
    }));

  it.skipIf(!symlinksSupported)("refuses links that leave the brain folder", () =>
    withProfile(async (profile) => {
      const outside = await makeProfile();
      try {
        await writeFile(NodePath.join(outside, "secret.png"), PNG_BYTES);
        await writeFile(
          NodePath.join(outside, "members.json"),
          JSON.stringify({ members: defaultRoster() }),
        );
        await writeSwarm(profile, { board: [] });
        const shotLink = brainPath(profile, WORKER_ONE, "linked.png");
        await NodeFSP.mkdir(brainPath(profile, WORKER_ONE), { recursive: true });
        await NodeFSP.symlink(NodePath.join(outside, "secret.png"), shotLink);
        expect(await verifyScreenshotPath(profile, WORKER_ONE, shotLink)).toBeNull();
        const boardPath = swarmPath(profile, COORDINATOR, "board.jsonl");
        await NodeFSP.rm(boardPath);
        await writeFile(
          NodePath.join(outside, "board.jsonl"),
          jsonl([boardMessage(1, "worker-1", "leaked")]),
        );
        await NodeFSP.symlink(NodePath.join(outside, "board.jsonl"), boardPath);
        await writeFile(NodePath.join(outside, "transcript.jsonl"), jsonl([planner(0, [])]));
        await NodeFSP.mkdir(NodePath.dirname(transcriptPath(profile, WORKER_TWO)), {
          recursive: true,
        });
        await NodeFSP.symlink(
          NodePath.join(outside, "transcript.jsonl"),
          transcriptPath(profile, WORKER_TWO),
        );
        const snapshot = await read(profile, COORDINATOR);
        expect(snapshot?.totalMessages).toBe(0);
        expect(snapshot?.members.find((member) => member.name === "worker-2")?.stepCount).toBe(0);
        const rosterPath = swarmPath(profile, COORDINATOR, "members.json");
        await NodeFSP.rm(rosterPath);
        await NodeFSP.symlink(NodePath.join(outside, "members.json"), rosterPath);
        expect(await read(profile, COORDINATOR)).toBeNull();
      } finally {
        await removeProfile(outside);
      }
    }),
  );

  it("never changes the profile it reads", () =>
    withProfile(async (profile) => {
      const shot = brainPath(profile, WORKER_ONE, "shot.png");
      await writeFile(shot, PNG_BYTES);
      await writeSwarm(profile, {
        board: [boardMessage(1, "worker-1", `Screenshot: ${shot} | proof`)],
        plan: { goal: { title: "Goal", line: "" } },
      });
      await writeFile(
        transcriptPath(profile, WORKER_ONE),
        jsonl([planner(0, [call("swarm_wait")])]),
      );
      const before = await fingerprintTree(profile);
      const caches = makeSwarmFileCaches();
      await read(profile, COORDINATOR, caches);
      await read(profile, WORKER_ONE, caches, NOW + 5000);
      await read(profile, WORKER_TWO, caches, NOW + 10_000);
      expect(await fingerprintTree(profile)).toEqual(before);
    }));
});
