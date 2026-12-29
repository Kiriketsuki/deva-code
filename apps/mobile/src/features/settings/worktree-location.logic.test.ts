import { ServerSettingsError } from "@deva/contracts/settings";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { describe, expect, it } from "vite-plus/test";

import {
  endSave,
  IDLE_LOCATION_EDIT,
  observeLocation,
  showsSavedFolder,
  startSave,
  typeLocation,
} from "./worktree-location.logic";

const typed = typeLocation(IDLE_LOCATION_EDIT, "/old", "/new");
const saving = startSave(typed, "/old", "/new");
const lostReply = AsyncResult.failure(
  Cause.fail(
    new RpcClientError.RpcClientError({
      reason: new RpcClientError.RpcClientDefect({ message: "socket closed", cause: "closed" }),
    }),
  ),
);

describe("worktree location edit", () => {
  it("confirms a save only when the computer shows the new folder", () => {
    const sent = endSave(saving, AsyncResult.success(undefined));
    expect(observeLocation(sent, "/old")).toMatchObject({
      draft: "/new",
      attempt: { state: "sent" },
    });
    expect(observeLocation(sent, "/new")).toMatchObject({
      draft: null,
      attempt: { state: "confirmed" },
    });
  });

  it("keeps the typed text after a lost reply and confirms it later", () => {
    const lost = observeLocation(endSave(saving, lostReply), "/old");
    expect(lost).toMatchObject({ draft: "/new", attempt: { state: "unknown" } });
    expect(observeLocation(lost, "/new").attempt?.state).toBe("confirmed");
  });

  it("does not turn a confirmed save back when its reply is lost", () => {
    const confirmed = observeLocation(saving, "/new");
    expect(endSave(confirmed, lostReply)).toBe(confirmed);
  });

  it("keeps the typed text and the reason of a refused folder", () => {
    const error = new ServerSettingsError({
      settingsPath: "settings.json",
      operation: "use-worktrees-directory",
    });
    const refused = endSave(saving, AsyncResult.failure(Cause.fail(error)));
    expect(refused).toMatchObject({
      draft: "/new",
      attempt: { state: "failed", reason: error.message },
    });
    expect(typeLocation(refused, "/old", "/new2")).toEqual({ draft: "/new2", attempt: null });
  });

  it("keeps the typed text when another client changes the folder", () => {
    expect(observeLocation(typed, "/other")).toBe(typed);
    expect(observeLocation(typed, "/new").draft).toBe("/new");
  });

  it("names the saved folder only when the field does not show it or a save is in doubt", () => {
    expect(showsSavedFolder(IDLE_LOCATION_EDIT, "/old")).toBe(false);
    expect(showsSavedFolder(typed, "/old")).toBe(true);
    expect(showsSavedFolder(typeLocation(typed, "/old", "/old"), "/old")).toBe(false);
    expect(showsSavedFolder(observeLocation(saving, "/new"), "/new")).toBe(false);
    const lostReset = endSave(startSave(IDLE_LOCATION_EDIT, "/old", ""), lostReply);
    expect(showsSavedFolder(lostReset, "/old")).toBe(true);
  });
});
