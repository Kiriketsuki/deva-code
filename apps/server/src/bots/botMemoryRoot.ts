// oxlint-disable effecttsgo/node-builtin-import -- Verify file identities, ownership, and exclusive creation on the native filesystem.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { BotRef, BotStoreId } from "@deva/contracts";

import { KIOKU_DB_NAME } from "../memory/kiokuIndexDb.ts";
import { KIOKU_DB_LOCK_NAME, KIOKU_LOG_LOCK_NAME } from "../memory/kiokuLock.ts";
import { botMemoryBase } from "../memory/kiokuRepoDir.ts";
import { windowsStoreAccess } from "./botMemoryWindows.ts";

const markerName = ".bot-store";
const files = [markerName, KIOKU_LOG_LOCK_NAME, KIOKU_DB_LOCK_NAME, KIOKU_DB_NAME];
const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

function requireValid(valid: boolean) {
  if (!valid) throw new Error("Cannot verify private Bot memory.");
}

function canonical(path: string) {
  requireValid(NodePath.isAbsolute(path));
  let parent = NodePath.resolve(path);
  const tail: string[] = [];
  while (!NodeFS.lstatSync(parent, { throwIfNoEntry: false })) {
    tail.unshift(NodePath.basename(parent));
    const next = NodePath.dirname(parent);
    requireValid(next !== parent);
    parent = next;
  }
  return NodePath.join(NodeFS.realpathSync.native(parent), ...tail);
}

function inside(path: string, base: string) {
  const relative = NodePath.relative(base.toLowerCase(), path.toLowerCase());
  return (
    relative !== ".." && !relative.startsWith(".." + NodePath.sep) && !NodePath.isAbsolute(relative)
  );
}

function createFile(path: string, content: string) {
  NodeFS.writeFileSync(path, content, { flag: "wx", mode: 0o600, flush: true });
}

export function botMemoryRoot(
  home: string,
  platform: NodeJS.Platform,
  excluded: readonly string[],
  binding: BotRef & { storeId: BotStoreId; generation: number; operationId: string },
) {
  const windows = platform === "win32";
  function checkPath(path: string) {
    requireValid(
      !NodeFS.lstatSync(path).isSymbolicLink() && NodeFS.realpathSync.native(path) === path,
    );
    if (windows) windowsStoreAccess().checkPath(path);
  }

  function identity(path: string, directory: boolean) {
    checkPath(path);
    const stat = NodeFS.lstatSync(path, { bigint: true });
    requireValid(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n);
    if (windows) windowsStoreAccess().checkOwner(path, directory);
    else {
      requireValid(Number(stat.uid) === process.geteuid?.());
      requireValid((Number(stat.mode) & 0o7777) === (directory ? 0o700 : 0o600));
    }
    return [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
  }

  const base = botMemoryBase(home);
  const root = NodePath.join(
    base,
    digest(JSON.stringify([binding.homeEnvironmentId, binding.storeId, binding.generation])),
  );
  const marker = NodePath.join(root, markerName);
  const checkLocation = () => {
    requireValid(
      NodePath.isAbsolute(home) && NodePath.resolve(home) === home && !home.startsWith("\\\\"),
    );
    for (let path = home; NodePath.dirname(path) !== path; path = NodePath.dirname(path))
      checkPath(path);
    for (const path of [
      NodePath.join(home, ".deva-code"),
      NodePath.join(home, ".t3", "userdata"),
      ...excluded,
    ]) {
      for (const other of [NodePath.resolve(path), canonical(path)]) {
        requireValid(!inside(base, other) && !inside(other, base));
      }
    }
  };
  const markerText = () =>
    JSON.stringify({ version: 1, ...binding, root: digest(root), directory: identity(root, true) });
  const verify = (pending = false) => {
    checkLocation();
    const parent = identity(base, true);
    const expected = markerText();
    const entries = NodeFS.readdirSync(root);
    for (const name of entries) {
      if (files.includes(name)) continue;
      requireValid(
        !pending && /^(?:events(?:-\d{4})?\.jsonl|deva-meta\.jsonl|kioku\.db-journal)$/.test(name),
      );
      identity(NodePath.join(root, name), false);
    }
    const ids = files.map((name) => {
      if (pending && name !== markerName && !entries.includes(name)) return null;
      requireValid(entries.includes(name));
      const path = NodePath.join(root, name);
      const id = identity(path, false);
      if (name !== KIOKU_DB_NAME) {
        const content = name === markerName ? expected : "";
        requireValid(
          NodeFS.statSync(path).size === Buffer.byteLength(content) &&
            (name !== markerName || NodeFS.readFileSync(path, "utf8") === content),
        );
      }
      return id;
    });
    return digest(JSON.stringify([parent, expected, ids]));
  };
  const prepare = (afterCreate?: () => void) => {
    checkLocation();
    if (!NodeFS.lstatSync(base, { throwIfNoEntry: false })) {
      if (windows) windowsStoreAccess().create(base);
      else NodeFS.mkdirSync(base, { mode: 0o700 });
    }
    identity(base, true);
    if (!NodeFS.lstatSync(root, { throwIfNoEntry: false })) {
      NodeFS.mkdirSync(root, { mode: 0o700 });
      createFile(marker, markerText());
      afterCreate?.();
    } else requireValid(!afterCreate);
    verify(true);
    for (const name of [KIOKU_LOG_LOCK_NAME, KIOKU_DB_LOCK_NAME]) {
      const path = NodePath.join(root, name);
      if (!NodeFS.lstatSync(path, { throwIfNoEntry: false })) createFile(path, "");
    }
  };
  const exists = () => {
    checkLocation();
    identity(base, true);
    return !!NodeFS.lstatSync(root, { throwIfNoEntry: false });
  };
  const removeFiles = () => {
    // Never recurse into an unknown entry. Leave the marker until all content is gone.
    for (const name of NodeFS.readdirSync(root)) {
      if (files.includes(name)) continue;
      const path = NodePath.join(root, name);
      identity(path, false);
      NodeFS.unlinkSync(path);
    }
    for (const name of files.toReversed()) {
      const path = NodePath.join(root, name);
      if (NodeFS.lstatSync(path, { throwIfNoEntry: false })) NodeFS.unlinkSync(path);
    }
    NodeFS.rmdirSync(root);
  };
  const remove = (expected: string | null) => {
    requireValid(verify() === expected);
    removeFiles();
  };
  const discardStage = () => {
    // Before index creation only the fresh operation marker and a subset of the locks may exist.
    verify(!NodeFS.lstatSync(NodePath.join(root, KIOKU_DB_NAME), { throwIfNoEntry: false }));
    removeFiles();
  };
  function writeArchive(entries: readonly { name: string; text: string }[]) {
    for (const { name, text } of entries) {
      requireValid(/^(?:events(?:-\d{4})?\.jsonl|deva-meta\.jsonl)$/.test(name));
      createFile(NodePath.join(root, name), text);
    }
    if (!windows) {
      const fd = NodeFS.openSync(root, "r");
      try {
        NodeFS.fsyncSync(fd);
      } finally {
        NodeFS.closeSync(fd);
      }
    }
  }
  return { root, verify, prepare, exists, remove, writeArchive, discardStage };
}
