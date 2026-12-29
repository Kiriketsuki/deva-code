import type { ComposerInputFailure, ComposerInputCheck } from "./T3ComposerEditor.types";

const READ_TIMEOUT_MS = 2_000;

// Only race the read. A late answer must never change a draft after the send has stopped.
async function readInput<T>(read: () => Promise<T>, checked: boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!checked) return await read();
    return await Promise.race([
      read(),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), READ_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function flushComposerInput<T extends { value: string; pasteEventCount: number }>(
  view: { readState?: () => Promise<T> } | null,
  currentView: () => typeof view,
  eventCount: () => number,
  apply: (state: T) => void,
  check?: ComposerInputCheck,
) {
  const fail = (reason: ComposerInputFailure) => {
    check?.onFailure(reason);
    return false;
  };
  if (!view) return fail("no-view");
  if (!view.readState) return fail("read-failed");
  const read = view.readState.bind(view);
  const revision = eventCount();
  let state = await readInput(read, check !== undefined);
  if (view !== currentView()) return fail("view-changed");
  const retry = !state && check !== undefined;
  if (retry) {
    if (!check.isCurrent() || revision !== eventCount()) return fail("draft-changed");
    state = await readInput(read, true);
    if (view !== currentView()) return fail("view-changed");
  }
  if (state === "timeout") return fail("timeout");
  if (!state) return fail("read-failed");
  // Acknowledging past a paste can cause native to reject its payload.
  if (state.pasteEventCount > eventCount()) return fail("paste-pending");
  // The first read can race the autocorrection accepted by the Send tap itself.
  if (retry && (!check.isCurrent() || revision !== eventCount() || state.value !== check.text)) {
    return fail("draft-changed");
  }
  apply(state);
  return true;
}
