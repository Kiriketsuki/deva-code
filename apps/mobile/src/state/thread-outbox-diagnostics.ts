export const outboxFileOperations = ["load", "read-message", "write", "remove"] as const;

const FILE_NAME = "outbox-diagnostics.txt";
let recent: string | undefined;

// Native exceptions can include paths. Parse errors can quote the entire draft.
function failureCode(cause: unknown): string {
  if (cause instanceof SyntaxError) return "invalid JSON";
  if (typeof cause !== "object" || cause === null) return "unknown";
  if ("_tag" in cause && cause._tag === "SchemaError") return "invalid record";
  const code = "code" in cause && typeof cause.code === "string" ? cause.code : "";
  const message = cause instanceof Error ? cause.message : "";
  for (const reason of [
    "ENOSPC",
    "EACCES",
    "EPERM",
    "EROFS",
    "ENOENT",
    "EEXIST",
    "EIO",
    "EMFILE",
    "ERR_INVALID_PERMISSION",
    "ERR_INVALID_TYPE_FOLDER",
    "ERR_INVALID_TYPE_FILE",
    "ERR_UNABLE_TO_CREATE",
    "ERR_UNABLE_TO_MOVE",
    "ERR_UNABLE_TO_DELETE",
    "ERR_UNABLE_TO_WRITE_HANDLE",
    "ERR_UNABLE_TO_READ_HANDLE",
    "ERR_DESTINATION_ALREADY_EXISTS",
  ]) {
    if (code === reason || message.includes(reason)) return reason;
  }
  if (/no space left|disk full/i.test(message)) return "disk full";
  if (/permission denied/i.test(message)) return "permission denied";
  if (/already exists/i.test(message)) return "already exists";
  if (/unable to create|could not be created/i.test(message)) return "create failed";
  if (/unable to move/i.test(message)) return "move failed";
  return cause instanceof TypeError ? "TypeError" : "unknown";
}

export async function readOutboxDiagnostics(): Promise<string> {
  if (recent !== undefined) return recent;
  try {
    const { File, Paths } = await import("expo-file-system");
    const file = new File(Paths.document, FILE_NAME);
    return file.exists ? file.textSync() : "";
  } catch {
    return "";
  }
}

async function recordFailure(detail: string) {
  const previous = await readOutboxDiagnostics();
  const line = `${new Date().toLocaleString()} ${detail}`;
  recent = [line, ...(recent ?? previous).split("\n")].filter(Boolean).slice(0, 5).join("\n");
  try {
    const { File, Paths } = await import("expo-file-system");
    new File(Paths.document, FILE_NAME).writeSync(recent);
  } catch {
    // Diagnostics remain available in memory if the device refuses all writes.
  }
}

// Only retry local, idempotent file operations. Never re-enter enqueue or dispatch.
export async function runOutboxFileOperation<A>(
  operation: (typeof outboxFileOperations)[number],
  run: () => Promise<A>,
): Promise<A> {
  try {
    return await run();
  } catch (cause) {
    const first = failureCode(cause);
    try {
      const value = await run();
      await recordFailure(`${operation}: ${first}, retry OK`);
      return value;
    } catch (second) {
      const detail = `${operation}: ${first}, retry: ${failureCode(second)}`;
      await recordFailure(detail);
      // oxlint-disable-next-line preserve-caught-error -- native causes can expose message contents in downstream logs
      throw new Error(detail);
    }
  }
}
