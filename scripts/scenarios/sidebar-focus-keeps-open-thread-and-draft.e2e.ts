/// <reference lib="dom" />
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CommandId, ThreadId, type ThreadGroup } from "@deva/contracts";
import { expect } from "e2e";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

const uuid = Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4());

const AUTO: ThreadGroup = {
  id: "scenario-auto",
  name: "AutoConnect",
  icon: { kind: "lucide", name: "car", color: "green" },
};
const INTERFACE: ThreadGroup = {
  id: "scenario-interface",
  name: "Interface",
  icon: { kind: "lucide", name: "monitor", color: "sky" },
  parentGroupId: AUTO.id,
};
const DOORS: ThreadGroup = {
  id: "scenario-doors",
  name: "Doors Closing",
  icon: { kind: "lucide", name: "door-open", color: "amber" },
};

const setGroups = Effect.fn("scenario.setGroups")(
  function* (origin: string, members: ReadonlyArray<readonly [string, ThreadGroup]>) {
    const client = yield* rpcClient(T3_HOME, origin);
    for (const [threadId, group] of members) {
      yield* client["orchestration.dispatchCommand"]({
        type: "thread.group.set",
        commandId: CommandId.make(yield* uuid),
        threadId: ThreadId.make(threadId),
        group,
      });
    }
  },
  Effect.scoped,
  Effect.provide(NodeCrypto.layer),
);

test(
  "Focusing another sidebar group keeps the open thread and its draft",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("fleet-demo");
    const thread = (title: string) => t3.thread({ project, title, messages: ["Status?"] });
    const owner = await thread("Owner: AutoConnect");
    const ui = await thread("Owner: Interface");
    const keyframes = await thread("Review keyframes");
    const doors = await thread("Owner: Doors Closing");
    await thread("Scratch: loose notes");
    // Parents first, so the nested group meets its parent, then a second top-level group.
    await runPromise(
      setGroups(app.baseUrl ?? "", [
        [owner.threadId, AUTO],
        [ui.threadId, INTERFACE],
        [keyframes.threadId, INTERFACE],
        [doors.threadId, DOORS],
      ]),
    );
    await browser.setViewport({ width: 1280, height: 800 });
    await t3.open(owner);
    const composer = browser.locator('[data-chat-composer-form="true"] [contenteditable="true"]');
    // The capture waits for the replayed reply and for every seeded row to sync.
    await screen.getByText("first fixture turn complete", { exact: true }).waitFor();
    for (const title of ["Owner: Doors Closing", "Review keyframes", "Scratch: loose notes"])
      await screen.getByText(title, { exact: true }).waitFor();
    await expect
      .poll(() => browser.evaluate(() => document.body.innerText.includes("Syncing messages")))
      .toBe(false);
    await composer.fill("Unsent reply for AutoConnect");
    await app.screenshot("all-groups");

    await screen.getByRole("button", "Focus Doors Closing", { exact: true }).tap();
    await screen.getByText("Owner: Doors Closing", { exact: true }).waitFor();
    await expect(screen.getByTestId("sidebar-return-to-thread")).toBeVisible();
    // The other group's rows fade out before the capture.
    await screen.getByText("Review keyframes", { exact: true }).waitFor({ state: "detached" });
    await app.screenshot("focus-doors");
    // The conversation and its draft stay open while another group shows.
    await expect(composer).toHaveText("Unsent reply for AutoConnect");

    await screen.getByTestId("sidebar-return-to-thread").tap();
    await expect(screen.getByRole("button", "Focus", { exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await screen.getByText("Owner: Doors Closing", { exact: true }).waitFor({ state: "detached" });
    await app.screenshot("focus-autoconnect");
    await browser.emulateMedia({ colorScheme: "dark" });
    await app.screenshot("focus-autoconnect-dark");
    await browser.emulateMedia({ colorScheme: "light" });
    // Without colour, the rail width, the check and the open row's highlight still differ.
    await browser.evaluate(() => {
      document.documentElement.style.filter = "grayscale(1)";
      return null;
    });
    await app.screenshot("focus-autoconnect-grayscale");
    await browser.evaluate(() => {
      document.documentElement.style.filter = "";
      return null;
    });

    await browser.keyboard.press("Escape");
    await expect(screen.getByRole("button", "All", { exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(composer).toHaveText("Unsent reply for AutoConnect");

    // A narrow desktop sidebar, still above the phone layout.
    await browser.evaluate(() => {
      window.localStorage.setItem("chat_thread_sidebar_width", "208");
      return null;
    });
    await browser.setViewport({ width: 1024, height: 800 });
    await t3.open(owner);
    await screen.getByText("first fixture turn complete", { exact: true }).waitFor();
    await screen.getByRole("button", "Focus", { exact: true }).tap();
    await screen.getByText("Scratch: loose notes", { exact: true }).waitFor({ state: "detached" });
    await app.screenshot("focus-narrow");
  },
);
