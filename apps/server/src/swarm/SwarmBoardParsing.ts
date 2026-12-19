/**
 * Pure parsers for Antigravity's native swarm files. They mirror the swarm_board sidecar
 * (`main.mjs`, `board_cache.mjs`, `channels.mjs`) and the board package's `mentions.go`.
 * Every input is untrusted file content, so each reader narrows `unknown` by hand.
 */
import type {
  SwarmBoardActivityKind,
  SwarmBoardFailureKind,
  SwarmBoardGoal,
  SwarmBoardMentionEdge,
  SwarmBoardMemberState,
  SwarmBoardPlanThread,
} from "@deva/contracts";

const BOARD_RECENT_MESSAGE_LIMIT = 250;
const BOARD_MESSAGE_TEXT_CAP = 16 * 1024;
export const BOARD_SCREENSHOT_LIMIT = 24;
const SCREENSHOT_CAPTION_CAP = 80;
const ONE_LINE_CAP = 96;
const ERROR_TEXT_CAP = 240;
/** A failed tool step counts only after it stays the newest step this long (sidecar parity). */
export const STEP_ERROR_SETTLE_MS = 60 * 1000;
const QUOTA_RE = /RESOURCE_EXHAUSTED|quota|\b429\b|exhausted your capacity|rate.?limit/i;

type JsonRecord = Readonly<Record<string, unknown>>;

const asRecord = (value: unknown): JsonRecord | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
const asString = (value: unknown): string => (typeof value === "string" ? value : "");
const asArray = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const asFiniteNumber = (value: unknown): number => {
  const parsed = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

export function parseJsonRecord(text: string): JsonRecord | null {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

const FLAT_ID_RE = /^[0-9a-f-]{8,}$/i;
const REALM_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HINT_RE = /^[A-Za-z0-9_-]{1,255}$/;
const ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?:@[A-Za-z0-9][A-Za-z0-9_.-]{0,63})?$/;
const LEAF_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const isFlatConversationId = (id: string) => FLAT_ID_RE.test(id);
export const isRealmSegment = (segment: string) => REALM_RE.test(segment);
export const isHintSegment = (segment: string) => HINT_RE.test(segment);
export const isLeafSegment = (segment: string) => LEAF_RE.test(segment);
export const isActorSegment = (segment: string) =>
  !segment.includes("..") && ACTOR_RE.test(segment);

function isQualifiedConversationId(id: string): boolean {
  if (id.includes("..")) return false;
  const parts = id.split("/");
  const [version, realm = "", actor = ""] = parts;
  if (version === "v1" && parts.length === 4) {
    return isRealmSegment(realm) && isActorSegment(actor) && isLeafSegment(parts[3] ?? "");
  }
  if (version === "v2" && parts.length === 5) {
    return (
      isRealmSegment(realm) &&
      isActorSegment(actor) &&
      isHintSegment(parts[3] ?? "") &&
      isLeafSegment(parts[4] ?? "")
    );
  }
  return false;
}

/** Path segments of a valid conversation id below `brain/`, or null. */
export function conversationSegments(id: string): ReadonlyArray<string> | null {
  if (isFlatConversationId(id)) return [id];
  return isQualifiedConversationId(id) ? id.split("/") : null;
}

export interface SwarmRosterMember {
  readonly name: string;
  readonly conversationId: string;
  readonly role: string;
  readonly model: string;
  readonly wakeMode: string;
  readonly waitSince: number;
  readonly lastReadSeq: number;
  readonly killed: boolean;
}

export interface SwarmRoster {
  readonly title: string;
  readonly members: ReadonlyArray<SwarmRosterMember>;
}

export function parseRoster(text: string): SwarmRoster | null {
  const raw = parseJsonRecord(text);
  if (raw === null) return null;
  const membersRaw = asRecord(raw.members) ?? {};
  const members: Array<SwarmRosterMember> = [];
  for (const [name, value] of Object.entries(membersRaw)) {
    const member = asRecord(value);
    if (member === null || name.length === 0) continue;
    members.push({
      name,
      conversationId: asString(member.conversation_id),
      role: roleOf(name, asString(member.role)),
      model: asString(member.model),
      wakeMode: asString(member.wake_mode),
      waitSince: asFiniteNumber(member.wait_since),
      lastReadSeq: asFiniteNumber(member.last_read_seq),
      killed:
        member.killed === true || member.desired_state === "KILLED" || member.phase === "KILLED",
    });
  }
  return { title: asString(raw.title), members };
}

const ROLE_WORKER_NAME_RE = /^(?:narrator|monitor)(?:-\d+)?$/;

/** board.RoleOf: a "worker" or roleless member named narrator or monitor counts as that role. */
function roleOf(name: string, role: string): string {
  if (role && role !== "worker") return role;
  const match = /^(narrator|monitor)(?:-\d+)?$/.exec(name);
  return match?.[1] ?? role;
}

export function isRoleWorker(member: Pick<SwarmRosterMember, "name" | "role">): boolean {
  const { role } = member;
  return (
    (role !== "" && role !== "worker" && role !== "coordinator") ||
    ROLE_WORKER_NAME_RE.test(member.name)
  );
}

/** Posters whose `Screenshot:` lines count: workers, never the coordinator or a role worker. */
export const postsScreenshots = (member: SwarmRosterMember | undefined) =>
  member !== undefined && member.role !== "coordinator" && !isRoleWorker(member);

export interface SwarmPlan {
  readonly goal: SwarmBoardGoal | null;
  readonly tasks: Readonly<Record<string, string>>;
  readonly threads: ReadonlyArray<SwarmBoardPlanThread>;
}

function goalOf(value: unknown, headline: string): SwarmBoardGoal | null {
  const goal = asRecord(value);
  const title = asString(goal?.title).slice(0, 160);
  const line = asString(goal?.line).slice(0, 220);
  if (title || line) return { title, line };
  if (typeof value === "string" && value.trim()) return { title: value.slice(0, 160), line: "" };
  return headline ? { title: headline.slice(0, 160), line: "" } : null;
}

function threadsOf(value: unknown, taskKey: "tasks" | "workstreams") {
  return asArray(value).flatMap((entry, index): ReadonlyArray<SwarmBoardPlanThread> => {
    const thread = asRecord(entry);
    const title = asString(thread?.title);
    if (thread === null || !title) return [];
    return [
      {
        id: asString(thread.id) || `t${index}`,
        title: title.slice(0, 160),
        goal: asString(thread.goal).slice(0, 220),
        tasks: asArray(thread[taskKey]).filter((task): task is string => typeof task === "string"),
      },
    ];
  });
}

export function parsePlan(text: string): SwarmPlan | null {
  const raw = parseJsonRecord(text);
  if (raw === null) return null;
  const tasks: Record<string, string> = {};
  for (const [name, task] of Object.entries(asRecord(raw.tasks) ?? {})) {
    if (typeof task === "string") tasks[name] = task.slice(0, 160);
  }
  return { goal: goalOf(raw.goal, ""), tasks, threads: threadsOf(raw.threads, "tasks") };
}

export interface SwarmView {
  readonly goal: SwarmBoardGoal | null;
  readonly threads: ReadonlyArray<SwarmBoardPlanThread>;
  readonly reelFrames: ReadonlyArray<{ readonly path: string; readonly caption: string }>;
}

/** The narrator's view.json, read only when plan.json is absent. */
export function parseView(text: string): SwarmView | null {
  const raw = parseJsonRecord(text);
  if (raw === null) return null;
  const reel = asRecord(raw.reel);
  const reelFrames = asArray(reel?.frames).flatMap((entry) => {
    const frame = asRecord(entry);
    const path = asString(frame?.path);
    if (!path) return [];
    const caption = asString(frame?.caption) || asString(frame?.cap);
    return [{ path, caption: caption.slice(0, SCREENSHOT_CAPTION_CAP) }];
  });
  return {
    goal: goalOf(raw.goal, asString(raw.headline)),
    threads: threadsOf(raw.threads, "workstreams"),
    reelFrames: reelFrames.slice(0, 40),
  };
}

const NAME_RUNE = /[\p{L}\p{Nd}_-]/u;

function namedToken(lowerText: string, lowerName: string): boolean {
  if (!lowerName) return false;
  for (let i = lowerText.indexOf("@"); i >= 0; i = lowerText.indexOf("@", i + 1)) {
    if (i > 0) {
      // The last code point before `@`, even when it is a surrogate pair.
      const before = Array.from(lowerText.slice(Math.max(0, i - 2), i)).pop() ?? "";
      if (NAME_RUNE.test(before)) continue;
    }
    if (!lowerText.startsWith(lowerName, i + 1)) continue;
    const end = i + 1 + lowerName.length;
    if (end >= lowerText.length) return true;
    if (!NAME_RUNE.test(String.fromCodePoint(lowerText.codePointAt(end) ?? 0))) return true;
  }
  return false;
}

function named(lowerText: string, lowerName: string): boolean {
  if (namedToken(lowerText, lowerName)) return true;
  const prefix = /^(.+)-\d+$/.exec(lowerName)?.[1];
  return prefix !== undefined && namedToken(lowerText, prefix);
}

/** The names `text` calls on by `@name` or copy prefix (`@worker` for `worker-1`), and `@all`. */
export function mentionsOf(
  text: string,
  names: ReadonlyArray<string>,
): { readonly mentions: ReadonlyArray<string>; readonly all: boolean } {
  const lower = text.toLowerCase();
  return {
    mentions: names.filter((name) => named(lower, name.toLowerCase())),
    all: named(lower, "all"),
  };
}

const SCREENSHOT_RE =
  /^\s*(?:[-*]\s*)?screenshot:\s*`?((?:\/|[A-Za-z]:[\\/])[^\s`|]+\.(?:png|jpe?g|webp))`?\s*(?:\|\s*(.+?))?\s*$/gim;

export interface ScreenshotLine {
  readonly path: string;
  readonly caption: string;
}

/** POSIX (`/x.png`) and Windows (`C:\x.png`, `C:/x.png`) paths; nothing is resolved here. */
export function parseScreenshotLines(text: string): ReadonlyArray<ScreenshotLine> {
  return [...text.matchAll(SCREENSHOT_RE)].flatMap((match) =>
    match[1] === undefined
      ? []
      : [{ path: match[1], caption: (match[2] ?? "").slice(0, SCREENSHOT_CAPTION_CAP) }],
  );
}

export interface SwarmPostStats {
  readonly count: number;
  readonly lastSeq: number;
  readonly lastTime: string;
}

export interface SwarmBoardEntry {
  readonly seq: number;
  readonly agent: string;
  readonly text: string;
  readonly time: string;
  readonly timestampMs: number | null;
  readonly mentions: ReadonlyArray<string>;
  readonly mentionsAll: boolean;
  readonly screenshotPaths: ReadonlyArray<string>;
}

export interface SwarmScreenshotRef {
  readonly path: string;
  readonly seq: number;
  readonly agent: string;
  readonly caption: string;
  readonly time: string;
}

export interface SwarmBoardAggregate {
  readonly totalMessages: number;
  readonly headSeq: number;
  readonly posts: ReadonlyMap<string, SwarmPostStats>;
  readonly edges: ReadonlyMap<string, SwarmBoardMentionEdge>;
  readonly recent: ReadonlyArray<SwarmBoardEntry>;
  /** Keyed by path in posting order; a re-posted path moves to its newest post. */
  readonly screenshots: ReadonlyMap<string, SwarmScreenshotRef>;
}

export const EMPTY_BOARD_AGGREGATE: SwarmBoardAggregate = {
  totalMessages: 0,
  headSeq: 0,
  posts: new Map(),
  edges: new Map(),
  recent: [],
  screenshots: new Map(),
};

/** Board times are local `YYYY-MM-DD HH:MM:SS`; the server runs on the board's host. */
const boardTimeMs = (time: string) => {
  const ms = time ? Date.parse(time.replace(" ", "T")) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** Parses complete board.jsonl lines and folds them into a new aggregate. */
export function foldBoardLines(
  previous: SwarmBoardAggregate,
  roster: SwarmRoster,
  lines: ReadonlyArray<string>,
): SwarmBoardAggregate {
  const byName = new Map(roster.members.map((member) => [member.name, member]));
  const names = roster.members.map((member) => member.name);
  const posts = new Map(previous.posts);
  const edges = new Map(previous.edges);
  const screenshots = new Map(previous.screenshots);
  const added: Array<SwarmBoardEntry> = [];
  let { totalMessages, headSeq } = previous;
  for (const line of lines) {
    if (!line.trim()) continue;
    const raw = parseJsonRecord(line);
    if (raw === null) continue;
    totalMessages += 1;
    const seq = asFiniteNumber(raw.seq);
    headSeq = seq || totalMessages;
    const agent = asString(raw.agent);
    const text = typeof raw.text === "string" ? raw.text : "";
    const time = asString(raw.time);
    // A channel change is a system line: no mentions, posts, edges or screenshots.
    if (asRecord(raw.control) !== null) {
      added.push(entryOf({ seq, agent, text, time, mentions: [], all: false, shots: [] }));
      continue;
    }
    const { mentions, all } = mentionsOf(text, names);
    const posted = posts.get(agent);
    posts.set(agent, { count: (posted?.count ?? 0) + 1, lastSeq: seq, lastTime: time });
    const poster = byName.get(agent);
    if (poster === undefined || !isRoleWorker(poster)) {
      foldEdges(edges, { agent, mentions, all, names, byName });
    }
    const shots = postsScreenshots(poster) ? parseScreenshotLines(text) : [];
    for (const shot of shots) {
      screenshots.delete(shot.path);
      screenshots.set(shot.path, { path: shot.path, seq, agent, caption: shot.caption, time });
      if (screenshots.size > BOARD_SCREENSHOT_LIMIT) {
        const oldest = screenshots.keys().next().value;
        if (oldest !== undefined) screenshots.delete(oldest);
      }
    }
    added.push(entryOf({ seq, agent, text, time, mentions, all, shots }));
  }
  const recent = [...previous.recent, ...added].slice(-BOARD_RECENT_MESSAGE_LIMIT);
  return { totalMessages, headSeq, posts, edges, recent, screenshots };
}

function entryOf(input: {
  readonly seq: number;
  readonly agent: string;
  readonly text: string;
  readonly time: string;
  readonly mentions: ReadonlyArray<string>;
  readonly all: boolean;
  readonly shots: ReadonlyArray<ScreenshotLine>;
}): SwarmBoardEntry {
  return {
    seq: input.seq,
    agent: input.agent,
    text: input.text.slice(0, BOARD_MESSAGE_TEXT_CAP),
    time: input.time,
    timestampMs: boardTimeMs(input.time),
    mentions: input.mentions,
    mentionsAll: input.all,
    screenshotPaths: input.shots.map((shot) => shot.path),
  };
}

function foldEdges(
  edges: Map<string, SwarmBoardMentionEdge>,
  input: {
    readonly agent: string;
    readonly mentions: ReadonlyArray<string>;
    readonly all: boolean;
    readonly names: ReadonlyArray<string>;
    readonly byName: ReadonlyMap<string, SwarmRosterMember>;
  },
) {
  const direct = new Set(input.mentions);
  const targets = new Set(input.all ? input.names : input.mentions);
  targets.delete(input.agent);
  for (const to of targets) {
    const target = input.byName.get(to);
    if (target !== undefined && isRoleWorker(target)) continue;
    const key = `${input.agent}\0${to}`;
    const edge = edges.get(key) ?? { from: input.agent, to, count: 0, direct: 0, viaAll: 0 };
    const isDirect = direct.has(to);
    edges.set(key, {
      ...edge,
      count: edge.count + 1,
      direct: edge.direct + (isDirect ? 1 : 0),
      viaAll: edge.viaAll + (isDirect ? 0 : 1),
    });
  }
}

export interface TranscriptLastStep {
  readonly type: string;
  readonly status: string;
  readonly error: string;
}

export interface TranscriptSummary {
  readonly steps: number;
  readonly activity: string;
  readonly activityKind: SwarmBoardActivityKind;
  readonly last: TranscriptLastStep | null;
  /** The turn ended: a final reply, or a `swarm_wait` batch whose wait is DONE. */
  readonly idle: boolean;
  /** The final reply asks the user a question, so the member waits on the user. */
  readonly replyAsk: boolean;
  /** Non-daemon background `run_command` tasks still running, as `[taskId, label]`. */
  readonly backgroundCommands: ReadonlyArray<readonly [string, string]>;
}

const BOARD_ACTIVITY: Readonly<Record<string, string>> = {
  swarm_wait: "Waiting for posts",
  read_board: "Reading the board",
  post_message: "Posting to the board",
};

function unquote(value: unknown): string {
  if (typeof value !== "string") return value === undefined || value === null ? "" : String(value);
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return String(JSON.parse(trimmed));
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function oneLine(text: string, maxLength = ONE_LINE_CAP): string {
  const out = text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return out.length > maxLength ? `${out.slice(0, maxLength - 1).trimEnd()}\u2026` : out;
}

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

function describeToolCall(call: JsonRecord | null): string {
  const name = asString(call?.name);
  if (!name || call === null) return "";
  const boardActivity = BOARD_ACTIVITY[name];
  if (boardActivity !== undefined) return boardActivity;
  const args = asRecord(call.args) ?? {};
  const summary = unquote(args.toolSummary) || unquote(args.toolAction);
  if (summary) return oneLine(summary);
  const path = unquote(args.Path ?? args.AbsolutePath ?? args.TargetFile);
  const verb = ({ read_file: "Read", write_file: "Write", edit_file: "Edit" } as const)[
    name as "read_file"
  ];
  if (path && verb !== undefined) return `${verb} ${baseName(path)}`;
  if (name === "code_search" && args.Query !== undefined) {
    return oneLine(`Search ${unquote(args.Query)}`);
  }
  return name;
}

function thinkingHeading(thinking: unknown): string {
  if (typeof thinking !== "string") return "";
  const headings = [...thinking.matchAll(/(?:^|\n)\s*\*\*([^*\n]{3,96})\*\*\s*(?=\n|$)/g)];
  const last = headings[headings.length - 1]?.[1];
  return last === undefined ? "" : oneLine(last);
}

/** Render-only SYSTEM_SDK cards hooks append after a turn; they neither wake nor reopen it. */
function isUiOnlySystemMessage(step: JsonRecord): boolean {
  const media = step.media;
  return (
    step.type === "SYSTEM_MESSAGE" &&
    step.source === "SYSTEM_SDK" &&
    step.status === "DONE" &&
    !step.error &&
    (step.content === undefined || step.content === null || step.content === "") &&
    (!Array.isArray(media) || media.length === 0)
  );
}

const toolCallsOf = (step: JsonRecord) => asArray(step.tool_calls).map(asRecord);

/** Newest-first parsed steps; a torn line yields `null` so callers can treat it as mid-turn. */
function parseSteps(lines: ReadonlyArray<string>): ReadonlyArray<JsonRecord | null> {
  return lines.map(parseJsonRecord).reverse();
}

function turnEnded(stepsNewestFirst: ReadonlyArray<JsonRecord | null>): boolean {
  const results: Array<JsonRecord> = [];
  for (const step of stepsNewestFirst) {
    if (step === null) return false;
    if (isUiOnlySystemMessage(step)) continue;
    if (step.type === "GENERIC") {
      results.unshift(step);
      continue;
    }
    if (step.type !== "PLANNER_RESPONSE") return false;
    const calls = toolCallsOf(step);
    if (calls.length === 0) return results.length === 0;
    const wait = calls.findIndex((call) => call?.name === "swarm_wait");
    return wait >= 0 && results.length >= calls.length && results[wait]?.status === "DONE";
  }
  return false;
}

function finalReply(stepsNewestFirst: ReadonlyArray<JsonRecord | null>): string | null {
  for (const step of stepsNewestFirst) {
    if (step === null) return null;
    if (isUiOnlySystemMessage(step)) continue;
    return step.type === "PLANNER_RESPONSE" && toolCallsOf(step).length === 0
      ? asString(step.content)
      : null;
  }
  return null;
}

/** Whether a final reply asks the user something; quoted, linked and fenced `?` do not count. */
function replyAsksQuestion(text: string): boolean {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^[ \t]*<details\b[\s\S]*?<\/details>/gim, " ")
    .replace(/^[ \t]*>.*$/gm, " ")
    .replace(/^[ \t]*\|.*\|[ \t]*$/gm, " ")
    .replace(/^[ \t]*#{1,6}\s+.*$/gm, " ")
    .replace(/`([^`\n]*)`/g, (_match, inner: string) => inner.replace(/\?/g, ""))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d/g, " ")
    .replace(/\*\*|__/g, "");
  return plain
    .split(/\n+|(?<=[.!?])\s+/)
    .map((sentence) => sentence.replace(/^[\s*-]+/, "").trim())
    .some((sentence) => sentence.endsWith("?") && sentence.length > 3);
}

const BACKGROUND_TASK_RE = /background task with task id: (\S+)/;
const TASKS_STOPPED_RE =
  /^\[Notice\] All your (?:subagents and )?background tasks have been stopped/;
const SYSTEM_MESSAGE_TAG = "\n<SYSTEM_MESSAGE>\n";
const MESSAGE_ENVELOPE_RE =
  /^\[Message\] (?:timestamp=\S+ )?sender=(\S+) (?:priority=\S+ )?content=([\s\S]*)$/;

export interface BackgroundStop {
  readonly all: boolean;
  readonly taskId: string;
}

/** A stop notice: every background task stopped, or one task (the sender) ended. */
export function backgroundStopOf(sender: string, content: string): BackgroundStop {
  return {
    all: sender === "system" && TASKS_STOPPED_RE.test(content),
    taskId: sender && content.startsWith(`Task id "${sender}" `) ? sender : "",
  };
}

function stopFromSystemStep(content: string): BackgroundStop | null {
  let body = content;
  if (body.startsWith("The following is a <SYSTEM_MESSAGE>")) {
    const tag = body.indexOf(SYSTEM_MESSAGE_TAG);
    if (tag >= 0) body = body.slice(tag + SYSTEM_MESSAGE_TAG.length);
  }
  const match = MESSAGE_ENVELOPE_RE.exec(body);
  return match ? backgroundStopOf(match[1] ?? "", match[2] ?? "") : null;
}

function backgroundCommands(
  lines: ReadonlyArray<string>,
): ReadonlyArray<readonly [string, string]> {
  if (!lines.some((line) => BACKGROUND_TASK_RE.test(line))) return [];
  const running = new Map<string, string>();
  let calls: ReadonlyArray<JsonRecord | null> = [];
  let plannerIndex = NaN;
  let results = 0;
  for (const line of lines) {
    const step = parseJsonRecord(line);
    if (step === null) continue;
    const content = asString(step.content);
    if (step.type === "PLANNER_RESPONSE") {
      calls = toolCallsOf(step);
      plannerIndex = typeof step.step_index === "number" ? step.step_index : NaN;
      results = 0;
    } else if (step.type === "GENERIC") {
      const stepIndex = step.step_index;
      const byIndex = Number.isInteger(stepIndex) && Number.isInteger(plannerIndex);
      const call = calls[byIndex ? (stepIndex as number) - plannerIndex - 1 : results] ?? null;
      results += 1;
      const args = asRecord(call?.args) ?? {};
      if (
        call?.name === "manage_task" &&
        step.status === "DONE" &&
        unquote(args.Action) === "kill"
      ) {
        const killed = unquote(args.TaskId);
        for (const id of running.keys()) {
          if (id === killed || id.endsWith(`/${killed}`)) running.delete(id);
        }
      }
      const id = step.status === "RUNNING" ? BACKGROUND_TASK_RE.exec(content)?.[1] : undefined;
      if (id && call?.name === "run_command" && unquote(args.IsDaemon) !== "true") {
        running.set(id, describeToolCall(call));
      }
    } else if (step.type === "SYSTEM_MESSAGE") {
      const stop = stopFromSystemStep(content);
      if (stop?.all) running.clear();
      if (stop?.taskId) running.delete(stop.taskId);
    }
  }
  return [...running.entries()];
}

/**
 * Summarizes transcript lines (oldest first). With `requireBoundary`, returns null when the
 * window holds no turn boundary, so the caller can read a larger tail first.
 */
export function summarizeTranscriptLines(
  lines: ReadonlyArray<string>,
  options: { readonly totalLines: number; readonly requireBoundary: boolean },
): TranscriptSummary | null {
  const stepsNewestFirst = parseSteps(lines);
  let steps = options.totalLines;
  let activity = "";
  let activityKind: SwarmBoardActivityKind = "";
  let last: TranscriptLastStep | null = null;
  let sawStepIndex = false;
  let bounded = false;
  for (const [offset, step] of stepsNewestFirst.entries()) {
    if (step === null) continue;
    const stepIndex = step.step_index;
    if (
      !sawStepIndex &&
      typeof stepIndex === "number" &&
      Number.isFinite(stepIndex) &&
      stepIndex >= 0
    ) {
      steps = Math.max(steps, Math.floor(stepIndex) + 1 + offset);
      sawStepIndex = true;
    }
    if (isUiOnlySystemMessage(step)) continue;
    last ??= {
      type: asString(step.type),
      status: asString(step.status),
      error: typeof step.error === "string" ? oneLine(step.error, ERROR_TEXT_CAP) : "",
    };
    if (step.type === "USER_INPUT") {
      bounded = true;
      break;
    }
    if (step.type !== "PLANNER_RESPONSE") continue;
    const calls = toolCallsOf(step);
    if (calls.some((call) => call?.name === "swarm_wait")) {
      bounded = true;
      break;
    }
    const label = calls.map(describeToolCall).filter(Boolean).pop() ?? "";
    const heading = thinkingHeading(step.thinking);
    if (!label && !heading) continue;
    activity = label || heading;
    activityKind = label ? "tool" : "thinking";
    bounded = true;
    break;
  }
  if (!bounded && options.requireBoundary) return null;
  const idle = turnEnded(stepsNewestFirst);
  const reply = finalReply(stepsNewestFirst);
  const replyAsk = reply !== null && replyAsksQuestion(reply);
  return {
    steps,
    activity,
    activityKind,
    last,
    idle,
    replyAsk,
    backgroundCommands: idle && !replyAsk ? backgroundCommands(lines) : [],
  };
}

export interface StepFailure {
  readonly kind: SwarmBoardFailureKind;
  readonly text: string;
}

/** A model error counts at once; a failed tool step only once it settled as the newest step. */
export function stepFailureOf(
  last: TranscriptLastStep | null,
  transcriptMtimeMs: number,
  nowMs: number,
): StepFailure | null {
  if (last === null) return null;
  const modelError = last.type === "ERROR_MESSAGE";
  const settledToolError =
    last.status === "ERROR" && nowMs - transcriptMtimeMs >= STEP_ERROR_SETTLE_MS;
  if (!modelError && !settledToolError) return null;
  const text = last.error || (modelError ? "model error" : "step failed");
  return { kind: QUOTA_RE.test(text) ? "quota" : "error", text };
}

/**
 * board.StateOf with one change: a member whose turn ended while its own command still runs
 * is working. Without a transcript, `wake_mode` decides.
 */
export function memberStateOf(
  member: Pick<SwarmRosterMember, "killed" | "wakeMode">,
  transcript: { readonly idle: boolean; readonly activeBackground: boolean } | null,
): SwarmBoardMemberState {
  if (member.killed) return "killed";
  if (transcript !== null)
    return transcript.idle && !transcript.activeBackground ? "waiting" : "working";
  return member.wakeMode === "mentions" || member.wakeMode === "anything" ? "waiting" : "working";
}
