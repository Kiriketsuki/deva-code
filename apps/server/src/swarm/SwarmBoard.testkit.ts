// oxlint-disable effecttsgo/node-builtin-import -- fixtures build and fingerprint a fake Antigravity profile on disk.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const COORDINATOR = "7d40e54d-5977-4239-940b-246cdd81a12b";
export const WORKER_ONE = "aaaaaaaa-1111-4222-8333-444444444444";
export const WORKER_TWO = "bbbbbbbb-1111-4222-8333-444444444444";
export const NARRATOR = "cccccccc-1111-4222-8333-444444444444";

/** A 1x1 PNG header; the server never decodes swarm screenshots. */
export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

export const brainPath = (profile: string, ...segments: ReadonlyArray<string>) =>
  NodePath.join(profile, "antigravity-acp", "brain", ...segments);

export const swarmPath = (profile: string, swarmId: string, name: string) =>
  brainPath(profile, ...swarmId.split("/"), ".system_generated", "swarm", name);

export const transcriptPath = (profile: string, conversationId: string) =>
  brainPath(profile, conversationId, ".system_generated", "logs", "transcript.jsonl");

export async function writeFile(path: string, contents: string | Uint8Array) {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  await NodeFSP.writeFile(path, contents);
}

export const jsonl = (rows: ReadonlyArray<unknown>) =>
  rows.map((row) => `${JSON.stringify(row)}\n`).join("");

export interface RosterEntry {
  readonly conversation_id: string;
  readonly role?: string;
  readonly wake_mode?: string;
  readonly last_read_seq?: number;
  readonly killed?: boolean;
  readonly phase?: string;
  readonly desired_state?: string;
  readonly model?: string;
}

export const defaultRoster = (): Record<string, RosterEntry> => ({
  coordinator: { conversation_id: COORDINATOR, role: "coordinator", wake_mode: "mentions" },
  "worker-1": {
    conversation_id: WORKER_ONE,
    role: "worker",
    wake_mode: "working",
    last_read_seq: 1,
  },
  "worker-2": {
    conversation_id: WORKER_TWO,
    role: "worker",
    wake_mode: "mentions",
    last_read_seq: 3,
  },
  narrator: { conversation_id: NARRATOR, role: "narrator", wake_mode: "anything" },
});

export const boardMessage = (seq: number, agent: string, text: string) => ({
  seq,
  agent,
  text,
  time: `2026-12-20 10:00:0${seq % 10}`,
});

/** A temporary profile root, canonical so link checks compare like for like. */
export async function makeProfile(): Promise<string> {
  const created = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "deva-swarm-board-"));
  return NodeFSP.realpath(created);
}

export const removeProfile = (profile: string) =>
  NodeFSP.rm(profile, { recursive: true, force: true });

export async function writeSwarm(
  profile: string,
  input: {
    readonly swarmId?: string;
    readonly title?: string;
    readonly roster?: Record<string, RosterEntry>;
    readonly board?: ReadonlyArray<unknown>;
    readonly plan?: unknown;
  } = {},
) {
  const swarmId = input.swarmId ?? COORDINATOR;
  await writeFile(
    swarmPath(profile, swarmId, "members.json"),
    JSON.stringify({
      title: input.title ?? "Fix layouts",
      members: input.roster ?? defaultRoster(),
    }),
  );
  await writeFile(swarmPath(profile, swarmId, "board.jsonl"), jsonl(input.board ?? []));
  if (input.plan !== undefined) {
    await writeFile(swarmPath(profile, swarmId, "plan.json"), JSON.stringify(input.plan));
  }
}

/** Every file below `root` with its size, modification time and content hash. */
export async function fingerprintTree(root: string): Promise<ReadonlyArray<string>> {
  const out: Array<string> = [];
  const walk = async (folder: string) => {
    const entries = await NodeFSP.readdir(folder, { withFileTypes: true });
    for (const entry of entries) {
      const full = NodePath.join(folder, entry.name);
      if (entry.isDirectory()) {
        out.push(`dir ${full}`);
        await walk(full);
        continue;
      }
      const info = await NodeFSP.lstat(full);
      const hash = entry.isFile()
        ? NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(full)).digest("hex")
        : "link";
      out.push(`${full} ${info.size} ${info.mtimeMs} ${hash}`);
    }
  };
  await walk(root);
  return out.sort();
}
