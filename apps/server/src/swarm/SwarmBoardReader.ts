// oxlint-disable effecttsgo/node-builtin-import -- realpath and lstat confine screenshot paths without opening them.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  SwarmBoardGoal,
  SwarmBoardMember,
  SwarmBoardMentionEdge,
  SwarmBoardPlanThread,
} from "@deva/contracts";
import { isNetworkPath } from "@deva/shared/path";

import { antigravityProfileRoot } from "../provider/acp/AntigravityProfilePaths.ts";
import {
  activeBackgroundCommands,
  brainEntry,
  brainFolderOf,
  locateSwarm,
  readBoardCached,
  readSmallFile,
  readTranscriptSummaryCached,
  SIDE_FILE_MAX_BYTES,
  stampKey,
  swarmFile,
  type FileStamp,
  type ManagedFile,
  type SwarmFileCaches,
} from "./SwarmBoardFiles.ts";
import {
  BOARD_SCREENSHOT_LIMIT,
  isRoleWorker,
  memberStateOf,
  parsePlan,
  parseView,
  postsScreenshots,
  stepFailureOf,
  type SwarmBoardEntry,
  type SwarmPlan,
  type SwarmRoster,
  type SwarmRosterMember,
  type SwarmScreenshotRef,
  type SwarmView,
} from "./SwarmBoardParsing.ts";

const SCREENSHOT_MAX_BYTES = 8 * 1024 * 1024;
const SCREENSHOT_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

/** A posted screenshot proven to be an image strictly inside its poster's brain folder. */
export interface SwarmScreenshotSource {
  readonly id: string;
  readonly postedPath: string;
  readonly filePath: string;
  readonly allowedRoot: string;
  readonly stamp: FileStamp;
  readonly seq: number;
  readonly agent: string;
  readonly caption: string;
  readonly time: string;
}

/** Everything the board shows except signed screenshot URLs, which the service mints. */
export interface SwarmReaderSnapshot {
  readonly swarmId: string;
  readonly title: string;
  readonly currentMember: string | null;
  readonly headSeq: number;
  readonly goal: SwarmBoardGoal | null;
  readonly planThreads: ReadonlyArray<SwarmBoardPlanThread>;
  readonly members: ReadonlyArray<SwarmBoardMember>;
  readonly messages: ReadonlyArray<SwarmBoardEntry>;
  readonly totalMessages: number;
  readonly edges: ReadonlyArray<SwarmBoardMentionEdge>;
  readonly screenshots: ReadonlyArray<SwarmScreenshotSource>;
  readonly etag: string;
  /** The newest source file change, in epoch milliseconds. */
  readonly updatedAtMs: number;
}

const sha256 = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

const isStrictlyInside = (root: string, file: string) => {
  const relative = NodePath.relative(root, file);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(relative)
  );
};

/**
 * Proves a posted path names an image strictly inside `<brain>/<posterConv>/`. Lexical checks
 * run first, so a network path never reaches the filesystem.
 */
export async function verifyScreenshotPath(
  profileRoot: string,
  posterConversationId: string,
  postedPath: string,
): Promise<{
  readonly filePath: string;
  readonly allowedRoot: string;
  readonly stamp: FileStamp;
} | null> {
  if (/[\0%]/.test(postedPath) || isNetworkPath(postedPath)) return null;
  if (!NodePath.isAbsolute(postedPath)) return null;
  if (postedPath.split(/[\\/]/).some((segment) => segment === "." || segment === "..")) return null;
  if (!SCREENSHOT_EXTENSIONS.has(NodePath.extname(postedPath).toLowerCase())) return null;
  const folder = await brainEntry(profileRoot, posterConversationId, [], "directory");
  if (folder === undefined) return null;
  const requested = NodePath.resolve(postedPath);
  if (!isStrictlyInside(folder.path, requested)) return null;
  const filePath = await NodeFSP.realpath(requested).catch(() => undefined);
  if (filePath === undefined || !isStrictlyInside(folder.path, filePath)) return null;
  if (!SCREENSHOT_EXTENSIONS.has(NodePath.extname(filePath).toLowerCase())) return null;
  const info = await NodeFSP.lstat(filePath).catch(() => undefined);
  if (info === undefined || !info.isFile() || info.size > SCREENSHOT_MAX_BYTES) return null;
  return {
    filePath,
    allowedRoot: folder.path,
    stamp: { dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs },
  };
}

async function verifiedScreenshots(
  profileRoot: string,
  roster: SwarmRoster,
  refs: ReadonlyArray<SwarmScreenshotRef>,
): Promise<ReadonlyArray<SwarmScreenshotSource>> {
  const byName = new Map(roster.members.map((member) => [member.name, member]));
  // Deduplicate by canonical path so a reel frame and board post for one file never share an id.
  const verified = new Map<string, SwarmScreenshotSource>();
  for (const ref of refs) {
    const poster = byName.get(ref.agent);
    if (poster === undefined || !postsScreenshots(poster)) continue;
    const checked = await verifyScreenshotPath(profileRoot, poster.conversationId, ref.path);
    if (checked === null) continue;
    verified.delete(checked.filePath);
    verified.set(checked.filePath, {
      ...ref,
      ...checked,
      postedPath: ref.path,
      id: sha256(checked.filePath).slice(0, 16),
    });
  }
  return [...verified.values()].slice(-BOARD_SCREENSHOT_LIMIT);
}

/** Narrator reel frames count only inside a worker's brain folder; that worker is the poster. */
function reelFrameRefs(
  profileRoot: string,
  roster: SwarmRoster,
  view: SwarmView | null,
): ReadonlyArray<SwarmScreenshotRef> {
  if (view === null) return [];
  const workers = roster.members.filter(postsScreenshots);
  return view.reelFrames.flatMap((frame) => {
    if (!NodePath.isAbsolute(frame.path) || isNetworkPath(frame.path)) return [];
    const requested = NodePath.resolve(frame.path);
    const owner = workers.find((worker) => {
      const folder = brainFolderOf(profileRoot, worker.conversationId);
      return folder !== null && isStrictlyInside(folder, requested);
    });
    return owner === undefined
      ? []
      : [{ path: frame.path, seq: 0, agent: owner.name, caption: frame.caption, time: "" }];
  });
}

const narratorOf = (roster: SwarmRoster) =>
  roster.members
    .filter((member) => member.role === "narrator")
    .sort((left, right) => Number(left.killed) - Number(right.killed))[0];

async function readOverview(profileRoot: string, swarmId: string, roster: SwarmRoster) {
  const planFile = await swarmFile(profileRoot, swarmId, "plan.json");
  const planText = await readSmallFile(planFile, SIDE_FILE_MAX_BYTES);
  const plan: SwarmPlan | null = planText === undefined ? null : parsePlan(planText);
  if (plan !== null) return { plan, view: null, key: `plan:${stampKey(planFile?.stamp)}` };
  let viewFile: ManagedFile | undefined = await swarmFile(profileRoot, swarmId, "view.json");
  const narrator = narratorOf(roster);
  if (viewFile === undefined && narrator !== undefined) {
    viewFile = await brainEntry(
      profileRoot,
      narrator.conversationId,
      ["swarm_view", "view.json"],
      "file",
    );
  }
  const viewText = await readSmallFile(viewFile, SIDE_FILE_MAX_BYTES);
  const view = viewText === undefined ? null : parseView(viewText);
  return { plan: null, view, key: `view:${stampKey(viewFile?.stamp)}` };
}

interface MemberRead {
  readonly member: SwarmBoardMember;
  readonly key: string;
  readonly mtimeMs: number;
}

async function readMember(
  caches: SwarmFileCaches,
  input: {
    readonly profileRoot: string;
    readonly member: SwarmRosterMember;
    readonly headSeq: number;
    readonly posts:
      | { readonly count: number; readonly lastSeq: number; readonly lastTime: string }
      | undefined;
    readonly task: string | undefined;
    readonly nowMs: number;
  },
): Promise<MemberRead> {
  const { member, profileRoot } = input;
  const file = member.conversationId
    ? await brainEntry(
        profileRoot,
        member.conversationId,
        [".system_generated", "logs", "transcript.jsonl"],
        "file",
      )
    : undefined;
  const summary = await readTranscriptSummaryCached(caches, file);
  const background =
    summary === undefined || member.killed
      ? []
      : await activeBackgroundCommands(
          profileRoot,
          member.conversationId,
          summary.backgroundCommands,
        );
  const failure =
    summary === undefined
      ? null
      : stepFailureOf(summary.last, file?.stamp.mtimeMs ?? 0, input.nowMs);
  const state = memberStateOf(
    member,
    summary === undefined ? null : { idle: summary.idle, activeBackground: background.length > 0 },
  );
  const backgroundLabel = background[background.length - 1]?.[1];
  return {
    member: {
      name: member.name,
      model: member.model,
      role: member.role,
      state,
      wakeMode: member.wakeMode,
      waitSince: member.waitSince,
      lastReadSeq: member.lastReadSeq,
      unreadCount: Math.max(0, input.headSeq - member.lastReadSeq),
      activity: backgroundLabel ?? summary?.activity ?? "",
      activityKind: backgroundLabel === undefined ? (summary?.activityKind ?? "") : "tool",
      conversationId: member.conversationId,
      stepCount: summary?.steps ?? 0,
      lastStepFailed: failure !== null,
      failureKind: failure?.kind ?? null,
      failureText: failure?.text ?? "",
      postCount: input.posts?.count ?? 0,
      lastPostSeq: input.posts?.lastSeq ?? 0,
      lastPostTime: input.posts?.lastTime ?? "",
      isRoleWorker: isRoleWorker(member),
      taskSummary: input.task ?? null,
    },
    key: `${stampKey(file?.stamp)}|${background.map(([id]) => id).join(",")}|${failure?.kind ?? ""}`,
    mtimeMs: file?.stamp.mtimeMs ?? 0,
  };
}

const rosterKeyOf = (roster: SwarmRoster) =>
  roster.members.map((member) => `${member.name}\u001f${member.role}`).join("\u001e");

/**
 * Reads the swarm a conversation coordinates or works in, or null when it is in none. Reads
 * only: no file below the profile is created, locked or changed.
 */
export async function readAntigravitySwarmSnapshot(
  caches: SwarmFileCaches,
  input: {
    readonly profileDirectory: string;
    readonly conversationId: string;
    readonly nowMs: number;
  },
): Promise<SwarmReaderSnapshot | null> {
  const profileRoot = await antigravityProfileRoot(input.profileDirectory);
  if (profileRoot === undefined) return null;
  const located = await locateSwarm(caches, profileRoot, input.conversationId, input.nowMs);
  if (located === null) return null;
  const roster = located.roster ?? { title: "", members: [] };
  const boardFile = await swarmFile(profileRoot, located.swarmId, "board.jsonl");
  const board = await readBoardCached(caches, boardFile, roster, rosterKeyOf(roster));
  const { aggregate } = board;
  const overview = await readOverview(profileRoot, located.swarmId, roster);
  const members: Array<MemberRead> = [];
  for (const member of roster.members) {
    members.push(
      await readMember(caches, {
        profileRoot,
        member,
        headSeq: aggregate.headSeq,
        posts: aggregate.posts.get(member.name),
        task: overview.plan?.tasks[member.name],
        nowMs: input.nowMs,
      }),
    );
  }
  const screenshots = await verifiedScreenshots(profileRoot, roster, [
    ...reelFrameRefs(profileRoot, roster, overview.view),
    ...aggregate.screenshots.values(),
  ]);
  const currentMember =
    roster.members.find((member) => member.conversationId === input.conversationId)?.name ??
    roster.members.find((member) => member.conversationId === located.swarmId)?.name ??
    null;
  const etag = sha256(
    JSON.stringify([
      stampKey(located.rosterFile.stamp),
      board.key,
      overview.key,
      roster.title,
      currentMember,
      members.map((read) => [read.member.name, read.key]),
      screenshots.map((shot) => [shot.filePath, stampKey(shot.stamp)]),
    ]),
  );
  const mtimes = [
    located.rosterFile.stamp.mtimeMs,
    boardFile?.stamp.mtimeMs ?? 0,
    ...members.map((read) => read.mtimeMs),
  ];
  return {
    swarmId: located.swarmId,
    title: roster.title,
    currentMember,
    headSeq: aggregate.headSeq,
    goal: overview.plan?.goal ?? overview.view?.goal ?? null,
    planThreads: overview.plan?.threads ?? overview.view?.threads ?? [],
    members: members.map((read) => read.member),
    messages: aggregate.recent,
    totalMessages: aggregate.totalMessages,
    edges: [...aggregate.edges.values()],
    screenshots,
    etag,
    updatedAtMs: Math.max(...mtimes),
  };
}
