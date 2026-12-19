// oxlint-disable effecttsgo/node-builtin-import -- The fixture runs git and Python and writes temp files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const PYTHON_KIOKU_REF = "origin/feature/198-kioku-sirke-core";

export interface PythonKioku {
  /** The directory that holds `lib/kioku` and `schemas`, as `tools/kioku` does in the repo. */
  readonly root: string;
  readonly python: string;
}

const run = (command: string, args: ReadonlyArray<string>, cwd?: string): Buffer | null => {
  try {
    return NodeChildProcess.execFileSync(command, args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
};

const findPython = (): string | null => {
  for (const candidate of ["python", "python3", "py"]) {
    const out = run(candidate, ["-I", "-c", "import sys; print(sys.version_info >= (3, 10))"]);
    if (out?.toString("utf8").trim() === "True") return candidate;
  }
  return null;
};

const extractFromGit = (repo: string): string | null => {
  const listing = run(
    "git",
    ["ls-tree", "-r", "--name-only", PYTHON_KIOKU_REF, "tools/kioku/lib", "tools/kioku/schemas"],
    repo,
  );
  if (listing === null) return null;
  const target = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-py-"));
  for (const file of listing
    .toString("utf8")
    .split(/\r?\n/)
    .filter((name) => name.length > 0)) {
    const content = run("git", ["show", `${PYTHON_KIOKU_REF}:${file}`], repo);
    if (content === null) return null;
    const destination = NodePath.join(target, file);
    NodeFS.mkdirSync(NodePath.dirname(destination), { recursive: true });
    NodeFS.writeFileSync(destination, content);
  }
  return NodePath.join(target, "tools", "kioku");
};

let cached: PythonKioku | null | undefined;

/**
 * Locate the Python kioku reference. `KIOKU_PY_ROOT` names a `tools/kioku` directory.
 * Without it, the fixture reads the reference branch from the agenKic-hub clone.
 * It returns null when Python or the branch is missing, so the caller can skip.
 */
export function pythonKioku(): PythonKioku | null {
  if (cached !== undefined) return cached;
  const python = findPython();
  const envRoot = process.env.KIOKU_PY_ROOT;
  const repo =
    process.env.KIOKU_PY_REPO ?? NodePath.join(NodeOS.homedir(), "dev", "Personal", "agenKic-hub");
  const root =
    envRoot !== undefined && envRoot.length > 0
      ? envRoot
      : NodeFS.existsSync(repo)
        ? extractFromGit(repo)
        : null;
  cached = python !== null && root !== null ? { root, python } : null;
  return cached;
}

const PREAMBLE = [
  "import json, sys",
  "sys.path.insert(0, sys.argv[1] + '/lib')",
  "from pathlib import Path",
].join("\n");

/** Run a Python snippet with the reference library on the path. `argv[2:]` holds `args`. */
export function runPythonKioku(
  fixture: PythonKioku,
  body: string,
  args: ReadonlyArray<string> = [],
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const result = NodeChildProcess.spawnSync(
    fixture.python,
    ["-I", "-c", `${PREAMBLE}\n${body}`, fixture.root, ...args],
    {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Start a Python process that holds an exclusive lock on `lockPath` until stdin closes. */
export function holdPythonLock(
  fixture: PythonKioku,
  lockPath: string,
): { readonly ready: Promise<void>; readonly release: () => Promise<number | null> } {
  const body = [
    "import os",
    "from kioku.lock import lock_fd",
    "fd = os.open(sys.argv[2], os.O_RDWR | os.O_CREAT, 0o644)",
    "lock_fd(fd, exclusive=True, blocking=True)",
    "print('locked', flush=True)",
    "sys.stdin.read()",
  ].join("\n");
  const child = NodeChildProcess.spawn(
    fixture.python,
    ["-I", "-c", `${PREAMBLE}\n${body}`, fixture.root, lockPath],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  const ready = new Promise<void>((resolve, reject) => {
    let seen = "";
    child.stdout.on("data", (chunk: Buffer) => {
      seen += chunk.toString("utf8");
      if (seen.includes("locked")) resolve();
    });
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`Python lock holder exited early (${code}).`)));
  });
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  return {
    ready,
    release: () => {
      child.stdin.end();
      return exited;
    },
  };
}
