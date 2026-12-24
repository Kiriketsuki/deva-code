import "~/index.css";

import {
  EnvironmentId,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  IsoDateTime,
  NonNegativeInt,
  ThreadConstitutionOperationError,
  ThreadConstitutionRevisionConflictError,
  ThreadId,
  type ThreadConstitution,
  type ThreadConstitutionError,
  type ThreadConstitutionUpdateInput,
  type ThreadConstitutionUpdateResult,
} from "@deva/contracts";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { useThreadPopoutStore, type ThreadPopout } from "~/threadPopoutStore";
import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import {
  createConstitutionHarness,
  ENVIRONMENT_ID,
  makeConstitution,
  THREAD_ID,
} from "./threadConstitution.test-support";
import { ThreadConstitutionDrawer } from "./ThreadConstitutionDrawer";

const OTHER_THREAD = ThreadId.make("other-thread");
const OTHER_ENVIRONMENT = EnvironmentId.make("env-other-constitution");
const TITLE = "Release train";
const SAVED_DOC = "Saved instructions.";
const OTHER_DOC = "Other thread instructions.";
const EDIT = "Refused instructions.";
const NEWER = "Newer instructions.";
const PROMPT_EDIT = "Edited Worker prompt.";

const NOT_SAVED = `Constitution of “${TITLE}” not saved`;
const MAYBE_NOT_SAVED = `Constitution of “${TITLE}” may not be saved`;
const UNCONFIRMED = "Save not confirmed";
const SAVE_FAILED = "Failed to save Constitution";
const NOW_LATEST = /This drawer now shows the latest revision\./;

type Reply =
  | "saves"
  | "server error"
  | "revision conflict"
  | "interrupted"
  | "interrupted after the write"
  | "socket lost";

const roles = {
  worker: { threadRole: "worker", promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker },
  reviewer: { threadRole: "reviewer", promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.reviewer },
  owner: { threadRole: "owner", promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner },
} as const;

/** Holds each write to the first thread until the test picks its reply. */
async function createServer(initial: Partial<ThreadConstitution> = {}) {
  const writes: Array<ThreadConstitutionUpdateInput> = [];
  const replies: Array<PromiseWithResolvers<Reply>> = [];
  const syncReply = Promise.withResolvers<Reply>();
  const state = { readFails: false, readHangs: false };
  let current = makeConstitution({
    threadDoc: SAVED_DOC,
    revision: NonNegativeInt.make(3),
    ...initial,
  });
  const other = makeConstitution({
    threadId: OTHER_THREAD,
    threadDoc: OTHER_DOC,
    revision: NonNegativeInt.make(2),
  });
  const write = (changes: Partial<ThreadConstitution>) => {
    current = {
      ...current,
      ...changes,
      revision: NonNegativeInt.make(current.revision + 1),
      updatedAt: IsoDateTime.make("2026-12-19T01:00:00.000Z"),
    };
    return current;
  };
  const conflict = (expectedRevision: number | undefined) =>
    Effect.fail(
      new ThreadConstitutionRevisionConflictError({
        threadId: THREAD_ID,
        expectedRevision: NonNegativeInt.make(expectedRevision ?? 0),
        actualRevision: current.revision,
      }),
    );
  const accept = ({ expectedRevision, threadId: _, ...input }: ThreadConstitutionUpdateInput) =>
    expectedRevision === current.revision
      ? Effect.sync(() => ({
          constitution: write({
            ...(input.threadDoc === undefined ? {} : { threadDoc: input.threadDoc }),
            ...(input.standingAuthority === undefined
              ? {}
              : { standingAuthority: input.standingAuthority }),
            ...(input.promptSnapshot === undefined ? {} : { promptSnapshot: input.promptSnapshot }),
            ...(input.threadRole === undefined
              ? {}
              : {
                  threadRole: input.threadRole,
                  promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS[input.threadRole],
                }),
          }),
        }))
      : conflict(expectedRevision);
  const answer = (
    reply: Reply,
    input: ThreadConstitutionUpdateInput,
  ): Effect.Effect<ThreadConstitutionUpdateResult, ThreadConstitutionError> => {
    switch (reply) {
      case "saves":
        return accept(input);
      case "server error":
        return Effect.fail(
          new ThreadConstitutionOperationError({ threadId: THREAD_ID, operation: "update" }),
        );
      case "revision conflict":
        return Effect.suspend(() => {
          write({ ownerScope: { kind: "repo", target: "changed-elsewhere" } });
          return conflict(input.expectedRevision);
        });
      case "interrupted":
        return Effect.interrupt;
      case "interrupted after the write":
        return accept(input).pipe(Effect.andThen(Effect.interrupt));
      case "socket lost":
        return Effect.fail(
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({ message: "Socket closed", cause: null }),
          }) as never,
        );
    }
  };
  const env = await createConstitutionHarness({
    canEdit: true,
    initial: current,
    shell: { title: TITLE } as unknown as EnvironmentThreadShell,
    onGet: ({ threadId }) =>
      Effect.suspend(() => {
        if (threadId === OTHER_THREAD) return Effect.succeed({ constitution: other });
        if (state.readHangs) return Effect.never;
        return state.readFails
          ? Effect.fail(new ThreadConstitutionOperationError({ threadId, operation: "get" }))
          : Effect.succeed({ constitution: current });
      }),
    onUpdate: (input) =>
      Effect.suspend(() => {
        writes.push(input);
        if (input.threadId === OTHER_THREAD) return Effect.succeed({ constitution: other });
        const reply = Promise.withResolvers<Reply>();
        replies.push(reply);
        return Effect.promise(() => reply.promise).pipe(
          Effect.andThen((picked) => answer(picked, input)),
        );
      }),
    onSyncDefault: () =>
      Effect.promise(() => syncReply.promise).pipe(
        Effect.andThen((picked) =>
          answer(picked, { threadId: THREAD_ID, expectedRevision: current.revision }),
        ),
      ),
  });
  const cache = (environmentId: EnvironmentId, constitution: ThreadConstitution) =>
    env.registry.set(
      env.constitutionEnvironment.cachedAtom({ environmentId, threadId: constitution.threadId }),
      constitution,
    );
  cache(ENVIRONMENT_ID, other);
  cache(OTHER_ENVIRONMENT, makeConstitution({ threadDoc: OTHER_DOC }));

  /** Waits for a pending read of the first thread. */
  const settle = async () => {
    const target = { environmentId: ENVIRONMENT_ID, input: { threadId: THREAD_ID } };
    await runAtomCommand(env.registry, env.constitutionEnvironment.get, target, {
      reportFailure: false,
    });
  };
  return {
    env,
    /** The revision that the page knows. */
    revision: () =>
      env.registry.get(
        env.constitutionEnvironment.cachedAtom({
          environmentId: ENVIRONMENT_ID,
          threadId: THREAD_ID,
        }),
      )?.revision,
    state,
    writes,
    write,
    settle,
    writesSent: (count: number) => expect.poll(() => writes.length).toBe(count),
    /** Replies to the write with this index, counted from the first one. */
    async reply(reply: Reply, index = 0) {
      await expect.poll(() => replies.length).toBeGreaterThan(index);
      replies[index]!.resolve(reply);
    },
    replyToSync: (reply: Reply) => syncReply.resolve(reply),
    [Symbol.dispose]: () => env[Symbol.dispose](),
  };
}

type Server = Awaited<ReturnType<typeof createServer>>;

interface View {
  readonly threadId?: ThreadId;
  readonly environmentId?: EnvironmentId;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly canEdit?: boolean;
  /** The home screen: no chat view and no drawer. */
  readonly home?: boolean;
  /** A second drawer of the same thread. */
  readonly twin?: "open" | "closed";
}

const noPermission = Atom.make(false);

function app(server: Server, view: View = {}) {
  const { constitutionEnvironment, governanceEnvironment, registry } = server.env;
  const drawer = (open: boolean) => (
    <ThreadConstitutionDrawer
      open={open}
      onOpenChange={view.onOpenChange ?? (() => {})}
      environmentId={view.environmentId ?? ENVIRONMENT_ID}
      threadId={view.threadId ?? THREAD_ID}
      constitutionEnvironment={
        view.canEdit === false
          ? {
              ...constitutionEnvironment,
              update: { ...constitutionEnvironment.update, permissionAtom: () => noPermission },
            }
          : constitutionEnvironment
      }
      governanceEnvironment={governanceEnvironment}
      roleSettings={{}}
    />
  );
  return (
    <RegistryContext.Provider value={registry}>
      <ToastProvider timeout={0}>
        <button type="button">Opener</button>
        {view.home ? <p>Home</p> : drawer(view.open ?? true)}
        {view.home || view.twin === undefined ? null : drawer(view.twin === "open")}
      </ToastProvider>
    </RegistryContext.Provider>
  );
}

const instructions = () => page.getByRole("textbox", { name: "Instructions (THREAD.md)" });
const rolePrompt = () => page.getByRole("textbox", { name: "Role prompt", exact: true });
const button = (name: string) => page.getByRole("button", { name, exact: true });
const text = (value: string | RegExp) => page.getByText(value, { exact: true });
const notifications = () => page.getByRole("region", { name: "Notifications" });
const notices = () =>
  Array.from(document.querySelectorAll("[data-slot=toast-title]"), (title) => title.textContent);
const refusedTexts = () =>
  Array.from(
    document.querySelectorAll("[data-kept-constitution-value] [role=region]"),
    (box) => box.textContent,
  );
const droppedTexts = () =>
  Array.from(
    document.querySelectorAll("[data-dropped-prompt-edit] [role=region]"),
    (box) => box.textContent,
  );

type Screen = Awaited<ReturnType<typeof render>>;

async function show(screen: Screen, server: Server, view: View = {}) {
  await screen.rerender(app(server, view));
  if (view.home) return expect.element(page.getByText("Home", { exact: true })).toBeVisible();
  if (view.open === false) {
    return expect
      .element(page.getByRole("dialog", { name: "Constitution", exact: true }))
      .not.toBeInTheDocument();
  }
  await expect
    .element(page.getByRole("dialog", { name: "Constitution", exact: true }))
    .toBeVisible();
}

const other = { threadId: OTHER_THREAD } satisfies View;

async function showOther(screen: Screen, server: Server) {
  await show(screen, server, other);
  await expect.element(instructions()).toHaveValue(OTHER_DOC);
}

async function saveInstructions(server: Server, value: string, count = 1) {
  await instructions().fill(value);
  await button("Save").click();
  await server.writesSent(count);
}

async function editRolePrompt(value: string) {
  await button("Role prompt").click();
  await rolePrompt().fill(value);
}

/** Leaves the thread with a pending Save, lets it end, and waits for the notice. */
async function refuseAfterSwitch(screen: Screen, server: Server, reply: Reply = "server error") {
  await saveInstructions(server, EDIT);
  await showOther(screen, server);
  await server.reply(reply);
  await expect.poll(notices).toEqual([NOT_SAVED]);
}

async function expectClean(doc: string) {
  await expect.element(instructions()).toHaveValue(doc);
  await expect.element(text("Saved")).toBeVisible();
  expect(refusedTexts()).toEqual([]);
  expect(droppedTexts()).toEqual([]);
  for (const title of [SAVE_FAILED, UNCONFIRMED, "Revision conflict"]) {
    await expect.element(text(title)).not.toBeInTheDocument();
  }
}

describe("a refused Save of the Constitution", () => {
  it.each(["server error", "revision conflict"] as const)(
    "names the thread after a switch and gives the edit back after a %s",
    async (reply) => {
      using server = await createServer();
      await using screen = await render(app(server));
      await refuseAfterSwitch(screen, server, reply);
      await expect.element(instructions()).toHaveValue(OTHER_DOC);
      expect(document.body.textContent).not.toContain(EDIT);

      // The page reads the revision that won, before the user returns.
      await expect.poll(() => server.revision()).toBe(reply === "server error" ? 3 : 4);
      await show(screen, server);
      await expect.element(instructions()).toHaveValue(EDIT);
      await expect.element(text("Unsaved changes")).toBeVisible();
      await expect
        .element(reply === "server error" ? text(SAVE_FAILED) : page.getByText(NOW_LATEST))
        .toBeVisible();
      await expect.poll(notices).toEqual([]);

      await button("Save").click();
      await server.writesSent(2);
      expect(server.writes[1]).toEqual({
        threadId: THREAD_ID,
        threadDoc: EDIT,
        expectedRevision: reply === "server error" ? 3 : 4,
      });
      await server.reply("saves", 1);
      await expectClean(EDIT);
      await showOther(screen, server);
      await show(screen, server);
      await expectClean(EDIT);
    },
  );

  it.each(["server error", "revision conflict"] as const)(
    "names the thread on the home screen and gives the edit back after a %s",
    async (reply) => {
      using server = await createServer();
      await using screen = await render(app(server));
      await saveInstructions(server, EDIT);
      await show(screen, server, { home: true });
      await server.reply(reply);
      await expect.poll(notices).toEqual([NOT_SAVED]);

      await show(screen, server);
      await expect.element(instructions()).toHaveValue(EDIT);
      await expect.element(text("Unsaved changes")).toBeVisible();
    },
  );

  it("names the thread while its drawer is closed, and keeps the edit through a switch", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await show(screen, server, { open: false });
    await server.reply("server error");
    await expect.poll(notices).toEqual([NOT_SAVED]);

    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
    await expect.element(text(SAVE_FAILED)).toBeVisible();
    await expect.poll(notices).toEqual([]);
    expect(refusedTexts()).toEqual([]);

    await show(screen, server, { open: false });
    await show(screen, server, { ...other, open: false });
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
  });

  it("shows only the present alert while the drawer of the thread is open", async () => {
    using server = await createServer();
    await using _screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await server.reply("server error");
    await expect.element(text(SAVE_FAILED)).toBeVisible();
    await expect.element(instructions()).toHaveValue(EDIT);
    await server.settle();
    expect(notices()).toEqual([]);
  });

  it("opens the thread from the notice above an open drawer", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await refuseAfterSwitch(screen, server);
    // The role query skips an element that the open drawer hides from a screen reader.
    await notifications().getByRole("button", { name: "Open thread", exact: true }).click();
    await expect
      .poll(() => screen.router?.state.location.pathname)
      .toBe(`/${ENVIRONMENT_ID}/${THREAD_ID}`);
    await expect.poll(notices).toEqual([]);
    await expect
      .element(page.getByRole("dialog", { name: "Constitution", exact: true }))
      .toBeVisible();
  });

  it("shows the notice in the separate window that the user works in", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    const popups = document.createElement("div");
    document.body.append(popups);
    const popout = {
      key: "separate-window",
      threadRef: { environmentId: ENVIRONMENT_ID, threadId: OTHER_THREAD },
      window,
      popups,
    } as unknown as ThreadPopout;
    useThreadPopoutStore.setState({ popouts: [popout], workingKey: popout.key });
    using _popout = {
      [Symbol.dispose]() {
        useThreadPopoutStore.setState({ popouts: [], workingKey: null });
        popups.remove();
      },
    };
    await refuseAfterSwitch(screen, server);
    await expect.element(page.elementLocator(popups).getByText(NOT_SAVED)).toBeVisible();
  });

  it("keeps the focus in the scope inputs when the refused text comes back", async () => {
    using server = await createServer(roles.owner);
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await showOther(screen, server);
    await show(screen, server);
    const target = page.getByRole("textbox", { name: "Owner scope target" });
    await target.fill("local-scope");
    await server.reply("server error");
    await expect.element(instructions()).toHaveValue(EDIT);
    await expect.element(target).toHaveFocus();
    await expect.element(target).toHaveValue("local-scope");
  });

  it("keeps newer text in the field and shows the refused text in an alert", async () => {
    using _clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await showOther(screen, server);
    await show(screen, server);
    await instructions().fill(NEWER);
    await server.reply("server error");
    await expect.poll(refusedTexts).toEqual([EDIT]);
    await expect.element(instructions()).toHaveValue(NEWER);
    await expect.element(text("Earlier edit of Instructions (THREAD.md)")).toBeVisible();
    expect(notices()).toEqual([]);
    await button("Copy the earlier edit of Instructions (THREAD.md)").click();
    await expect.poll(() => navigator.clipboard.writeText).toHaveBeenCalledWith(EDIT);

    await showOther(screen, server);
    expect(refusedTexts()).toEqual([]);
    await show(screen, server);
    await expect.poll(refusedTexts).toEqual([EDIT]);
    // The user never saved the newer text, so a switch drops it as before.
    await expect.element(instructions()).toHaveValue(SAVED_DOC);

    await button("Dismiss the earlier edit of Instructions (THREAD.md)").click();
    await expect.poll(refusedTexts).toEqual([]);
    await showOther(screen, server);
    await show(screen, server);
    await expectClean(SAVED_DOC);
  });

  it("puts the refused value into a field that the user did not touch again", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await showOther(screen, server);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(SAVED_DOC);
    await button("Decide within limits").click();
    await server.reply("server error");
    await expect.element(instructions()).toHaveValue(EDIT);
    await expect.element(button("Decide within limits")).toHaveAttribute("aria-pressed", "true");
    expect(refusedTexts()).toEqual([]);
    expect(notices()).toEqual([]);

    await button("Save").click();
    await server.writesSent(2);
    expect(server.writes[1]).toEqual({
      threadId: THREAD_ID,
      threadDoc: EDIT,
      standingAuthority: "autonomous",
      expectedRevision: 3,
    });
  });

  it("shows no notice and keeps nothing when the server has an interrupted Save", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await showOther(screen, server);
    await server.reply("interrupted after the write");
    await expect.poll(() => server.revision()).toBe(4);
    await server.settle();
    // The home screen shows a notice too, and no open drawer closes it there.
    await show(screen, server, { home: true });
    expect(notices()).toEqual([]);
    await show(screen, server);
    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expectClean(EDIT);
  });

  it.each([
    { reply: "interrupted", readFails: false },
    { reply: "interrupted", readFails: true },
    { reply: "socket lost", readFails: false },
  ] as const)(
    "claims no refusal and gives the edit back: $reply, read fails: $readFails",
    async ({ reply, readFails }) => {
      using server = await createServer();
      await using screen = await render(app(server));
      await saveInstructions(server, EDIT);
      await showOther(screen, server);
      server.state.readFails = readFails;
      await server.reply(reply);
      await expect.poll(notices).toEqual([MAYBE_NOT_SAVED]);
      await show(screen, server);
      await expect.element(instructions()).toHaveValue(EDIT);
      await expect.element(text(UNCONFIRMED)).toBeVisible();
      await expect.element(text(SAVE_FAILED)).not.toBeInTheDocument();
    },
  );

  it("reads the revision after an interrupted Save in the open drawer", async () => {
    using server = await createServer();
    await using _screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await server.reply("interrupted after the write");
    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expectClean(EDIT);

    await saveInstructions(server, NEWER, 2);
    await server.reply("interrupted", 1);
    await expect.element(text(UNCONFIRMED)).toBeVisible();
    await expect.element(instructions()).toHaveValue(NEWER);
    await expect.element(button("Save")).toBeEnabled();
    expect(notices()).toEqual([]);
  });

  it("stops the read after a lost reply at its time limit and keeps the edit", async () => {
    const limit = new AbortController();
    using timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await showOther(screen, server);
    server.state.readHangs = true;
    await server.reply("interrupted");
    await expect.poll(() => timeout.mock.calls.length).toBe(1);
    expect(notices()).toEqual([]);
    limit.abort();
    await expect.poll(notices).toEqual([MAYBE_NOT_SAVED]);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
  });

  it("clears the unconfirmed state when a later revision holds the edit", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    server.state.readFails = true;
    await server.reply("interrupted after the write");
    await expect.element(text(UNCONFIRMED)).toBeVisible();
    server.state.readFails = false;
    await server.settle();
    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expectClean(EDIT);

    await instructions().fill(NEWER);
    await expect.element(text("Unsaved changes")).toBeVisible();
    await expect.element(text(UNCONFIRMED)).not.toBeInTheDocument();
    await showOther(screen, server);
    await show(screen, server);
    await expectClean(EDIT);
  });

  it("keeps the edit through a second switch and drops it on Revert", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await refuseAfterSwitch(screen, server);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
    await showOther(screen, server);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
    await expect.element(text(SAVE_FAILED)).toBeVisible();

    await button("Revert").click();
    await expectClean(SAVED_DOC);
    await showOther(screen, server);
    await show(screen, server);
    await expectClean(SAVED_DOC);
  });

  it("keeps the text of two refused Saves of one thread", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await showOther(screen, server);
    await show(screen, server);
    await instructions().fill(NEWER);
    await button("Save").click();
    await showOther(screen, server);
    await server.reply("server error");
    await server.reply("server error", 1);
    await server.settle();
    await expect.poll(notices).toEqual([NOT_SAVED]);

    await show(screen, server);
    await expect.element(instructions()).toHaveValue(NEWER);
    await expect.poll(refusedTexts).toEqual([EDIT]);
  });

  it("keeps older refused text out of the field when a newer Save succeeds", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await showOther(screen, server);
    await show(screen, server);
    await instructions().fill(NEWER);
    await button("Save").click();
    await showOther(screen, server);
    await server.reply("server error");
    await server.reply("saves", 1);
    await server.settle();

    await show(screen, server);
    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expect.element(instructions()).toHaveValue(NEWER);
    await expect.element(text("Saved")).toBeVisible();
    await expect.poll(refusedTexts).toEqual([EDIT]);
  });

  it("keeps an edit out of another thread and out of the same id elsewhere", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await refuseAfterSwitch(screen, server);
    await expectClean(OTHER_DOC);
    await show(screen, server, { environmentId: OTHER_ENVIRONMENT });
    await expectClean(OTHER_DOC);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
  });

  it("shows no notice and keeps nothing when a late Save succeeds", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await showOther(screen, server);
    await server.reply("saves");
    await server.settle();
    await show(screen, server);
    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expectClean(EDIT);
    await showOther(screen, server);
    expect(notices()).toEqual([]);
  });

  it("keeps the draft of a refusal that the user saw, with the text typed after it", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await server.reply("server error");
    await expect.element(text(SAVE_FAILED)).toBeVisible();
    await instructions().fill(NEWER);
    await showOther(screen, server);
    expect(notices()).toEqual([]);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(NEWER);
    await expect.element(text(SAVE_FAILED)).toBeVisible();

    await show(screen, server, { home: true });
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(NEWER);
    expect(refusedTexts()).toEqual([]);
  });

  it("keeps only the last text when a second Save of the same edit is refused", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await refuseAfterSwitch(screen, server);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
    await instructions().fill(NEWER);
    await button("Save").click();
    await server.writesSent(2);
    await showOther(screen, server);
    await server.reply("server error", 1);
    await expect.poll(notices).toEqual([NOT_SAVED]);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(NEWER);
    expect(refusedTexts()).toEqual([]);
  });

  it("shows no old failure while the next Save of the edit is on its way", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await refuseAfterSwitch(screen, server);
    await show(screen, server);
    await expect.element(text(SAVE_FAILED)).toBeVisible();
    await button("Save").click();
    await server.writesSent(2);
    await showOther(screen, server);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
    await expect.element(text("Unsaved changes")).toBeVisible();
    await expect.element(text(SAVE_FAILED)).not.toBeInTheDocument();
    await server.reply("saves", 1);
    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expectClean(EDIT);
  });

  it("drops an edit that the user never saved", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await instructions().fill(EDIT);
    await showOther(screen, server);
    await show(screen, server);
    await expectClean(SAVED_DOC);
  });

  it("shows a refused Role prompt edit whose role changed until the user dismisses it", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await editRolePrompt(PROMPT_EDIT);
    await button("Save").click();
    await server.writesSent(1);
    await showOther(screen, server);
    server.write(roles.reviewer);
    await server.reply("saves");
    await expect.poll(notices).toEqual([NOT_SAVED]);
    await server.settle();

    for (const _visit of ["first", "second"]) {
      await show(screen, server);
      await expect.poll(droppedTexts).toEqual([PROMPT_EDIT]);
      await expect.element(text("Saved")).toBeVisible();
      await showOther(screen, server);
      expect(droppedTexts()).toEqual([]);
    }
    await show(screen, server);
    await button("Dismiss removed text for Worker").click();
    await expect.poll(droppedTexts).toEqual([]);
    await showOther(screen, server);
    await show(screen, server);
    await expectClean(SAVED_DOC);
  });

  it("names the refused role and Decision authority when newer values win", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    const pickRole = async (name: RegExp) => {
      await page.getByRole("combobox", { name: "Role", exact: true }).click();
      await page.getByRole("option", { name }).click();
    };
    await pickRole(/Reviewer/);
    await button("Decide within limits").click();
    await button("Save").click();
    await server.writesSent(1);
    await showOther(screen, server);
    await show(screen, server);
    await pickRole(/^Owner/);
    await button("Act on routine and log").click();
    await server.reply("server error");
    await expect.poll(refusedTexts).toEqual(["Reviewer", "Decide within limits"]);
    await expect.element(text("Earlier edit of Role")).toBeVisible();
    await expect.element(text("Earlier edit of Decision authority")).toBeVisible();
    await expect
      .element(page.getByRole("combobox", { name: "Role", exact: true }))
      .toHaveTextContent("Owner (Owner:)");
  });

  it("shows the refused text when the user lost the permission to write", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await refuseAfterSwitch(screen, server);
    await show(screen, server, { canEdit: false });
    await expect.element(text("Read-only access")).toBeVisible();
    await expect.element(instructions()).toBeDisabled();
    await expect.poll(refusedTexts).toEqual([EDIT]);
    await expect.element(button("Copy the earlier edit of Instructions (THREAD.md)")).toBeVisible();

    await showOther(screen, server);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
    expect(refusedTexts()).toEqual([]);
  });

  it.each([
    { reply: "server error", notice: `Main merges setting of “${TITLE}” not saved` },
    { reply: "interrupted", notice: `Main merges setting of “${TITLE}” may not be saved` },
  ] as const)("names the thread when a merge setting fails: $reply", async ({ reply, notice }) => {
    using server = await createServer(roles.owner);
    await using screen = await render(app(server));
    await button("Standard").click();
    await server.writesSent(1);
    await showOther(screen, server);
    await server.reply(reply);
    await expect.poll(notices).toEqual([notice]);
    await show(screen, server);
    await expectClean(SAVED_DOC);
  });

  it("shows a failed merge setting again when its closed drawer opens", async () => {
    using server = await createServer(roles.owner);
    await using screen = await render(app(server));
    await button("Standard").click();
    await server.writesSent(1);
    await show(screen, server, { open: false });
    await server.reply("server error");
    await expect.poll(notices).toEqual([`Main merges setting of “${TITLE}” not saved`]);
    await show(screen, server);
    await expect.element(text(SAVE_FAILED)).toBeVisible();
    await expect.element(button("Human only")).toHaveAttribute("aria-pressed", "true");
  });

  it("names the thread when Sync from default fails", async () => {
    using server = await createServer({ promptSnapshot: "Old Worker prompt." });
    await using screen = await render(app(server));
    await button("Sync from default").click();
    await button("Sync").click();
    await expect.element(button("Syncing…")).toBeVisible();
    await showOther(screen, server);
    server.replyToSync("server error");
    await expect.poll(notices).toEqual([`Role prompt of “${TITLE}” not synced`]);
  });
});

describe("overlapping Saves of one thread", () => {
  const picker = () => page.getByRole("combobox", { name: "Role", exact: true });

  async function pickReviewer() {
    await picker().click();
    await page.getByRole("option", { name: /Reviewer/ }).click();
  }

  /** Saves in a first visit, returns, changes the draft and saves again. Both replies are open. */
  async function saveTwice(screen: Screen, server: Server, change: () => Promise<void>) {
    await saveInstructions(server, EDIT);
    await showOther(screen, server);
    await show(screen, server);
    await change();
    // The second write waits in the queue of the thread until the first one has its reply.
    await button("Save").click();
    await expect.element(button("Saving…")).toBeVisible();
  }

  it("keeps the newer text and what the user types after both refusals", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveTwice(screen, server, () => instructions().fill(NEWER));
    await server.reply("server error");
    await server.reply("server error", 1);
    await expect.poll(refusedTexts).toEqual([EDIT]);
    await expect.element(instructions()).toBeEnabled();
    await expect.element(instructions()).toHaveValue(NEWER);
    await expect.element(text(SAVE_FAILED)).toBeVisible();

    await showOther(screen, server);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(NEWER);
    await expect.poll(refusedTexts).toEqual([EDIT]);

    await instructions().fill("Typed after the refusals.");
    await showOther(screen, server);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue("Typed after the refusals.");
    expect(refusedTexts()).toEqual([EDIT]);
  });

  it("keeps both edits in their fields and shows the reason of the newer Save", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveTwice(screen, server, () => button("Decide within limits").click());
    await server.reply("server error");
    await server.reply("interrupted", 1);
    await expect.element(text(UNCONFIRMED)).toBeVisible();
    await expect.element(text(SAVE_FAILED)).not.toBeInTheDocument();
    for (const _visit of ["first", "second"]) {
      await expect.element(instructions()).toHaveValue(EDIT);
      await expect.element(button("Decide within limits")).toHaveAttribute("aria-pressed", "true");
      await showOther(screen, server);
      await show(screen, server);
    }
    await expect.element(text(UNCONFIRMED)).toBeVisible();
    expect(refusedTexts()).toEqual([]);
  });

  it.each<{
    readonly control: string;
    readonly initial?: Partial<ThreadConstitution>;
    readonly press: () => Promise<void>;
    /** Ends the write that waits behind the second Save. */
    readonly finish?: (server: Server) => Promise<void>;
  }>([
    {
      control: "Reload",
      press: async () => {
        await button("Reload").click();
        await expect.element(button("Reload")).toBeEnabled();
      },
    },
    {
      control: "Revert",
      press: async () => {
        await button("Revert").click();
        await expect.element(instructions()).toHaveValue(SAVED_DOC);
      },
    },
    {
      control: "a merge setting",
      initial: roles.owner,
      press: async () => {
        await button("Standard").click();
        await expect.element(button("Saving…")).toBeVisible();
      },
      finish: async (server) => {
        await server.reply("saves", 2);
        await expect.element(button("Saving…")).not.toBeInTheDocument();
      },
    },
    {
      control: "Sync from default",
      initial: { promptSnapshot: "Old Worker prompt." },
      press: async () => {
        await button("Sync from default").click();
        await button("Sync").click();
        await expect.element(button("Syncing…")).toBeVisible();
      },
      finish: async (server) => {
        server.replyToSync("saves");
        await expect.element(button("Syncing…")).not.toBeInTheDocument();
      },
    },
  ])("shows a second refusal that follows $control", async ({ initial, press, finish }) => {
    using server = await createServer(initial);
    await using screen = await render(app(server));
    await saveInstructions(server, EDIT);
    await server.reply("server error");
    await expect.element(text(SAVE_FAILED)).toBeVisible();
    await button("Save").click();
    await server.writesSent(2);
    await showOther(screen, server);
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(EDIT);
    await expect.element(text(SAVE_FAILED)).not.toBeInTheDocument();

    await press();
    await server.reply("server error", 1);
    await finish?.(server);
    await expect.element(instructions()).toHaveValue(EDIT);
    await expect.element(text("Unsaved changes")).toBeVisible();
    await expect.element(text(SAVE_FAILED)).toBeVisible();
    await expect
      .element(text(`Failed to update thread constitution for thread ${THREAD_ID}.`))
      .toBeVisible();
  });

  it("closes the notice when a second Save of the same text succeeds", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveTwice(screen, server, () => instructions().fill(EDIT));
    await showOther(screen, server);
    await server.reply("server error");
    await expect.poll(notices).toEqual([NOT_SAVED]);
    await server.reply("saves", 1);
    await expect.poll(notices).toEqual([]);
    await show(screen, server);
    await expectClean(EDIT);
  });

  it.each(["in the open drawer", "after a switch"] as const)(
    "shows the saved state when the text is sent twice and the second Save meets a conflict %s",
    async (place) => {
      using server = await createServer();
      await using screen = await render(app(server));
      await refuseAfterSwitch(screen, server);
      await show(screen, server);
      await expect.element(instructions()).toHaveValue(EDIT);
      // The notice of the first refusal fades out. A notice after this point is a new one.
      await expect.poll(notices).toEqual([]);
      await button("Save").click();
      await server.writesSent(2);
      await showOther(screen, server);
      await show(screen, server);
      await expect.element(text("Unsaved changes")).toBeVisible();
      await button("Save").click();
      await expect.element(button("Saving…")).toBeVisible();
      if (place === "after a switch") await showOther(screen, server);

      await server.reply("saves", 1);
      await server.writesSent(3);
      // Both Saves name revision 3, so the server refuses the second one.
      expect(server.writes[2]).toEqual(server.writes[1]);
      await server.reply("saves", 2);
      await server.settle();
      await show(screen, server);
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.element(instructions()).toBeEnabled();
      await expectClean(EDIT);
      await showOther(screen, server);
      expect(notices()).toEqual([]);
      await show(screen, server);
      await expectClean(EDIT);
    },
  );

  it("brings back only the part that the server does not hold", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await refuseAfterSwitch(screen, server);
    await show(screen, server);
    await button("Save").click();
    await server.writesSent(2);
    await showOther(screen, server);
    await show(screen, server);
    await button("Decide within limits").click();
    await button("Save").click();
    await showOther(screen, server);
    await server.reply("saves", 1);
    await server.reply("saves", 2);
    await expect.poll(notices).toEqual([NOT_SAVED]);
    await show(screen, server);
    await expect.element(button("Decide within limits")).toHaveAttribute("aria-pressed", "true");
    await button("Save").click();
    await server.writesSent(4);
    expect(server.writes[3]).toEqual({
      threadId: THREAD_ID,
      standingAuthority: "autonomous",
      expectedRevision: 4,
    });
  });

  it("closes the notice when another writer saves the same text", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await refuseAfterSwitch(screen, server);
    server.write({ threadDoc: EDIT });
    await server.settle();
    await expect.poll(notices).toEqual([]);
    await show(screen, server);
    await expectClean(EDIT);
  });

  it("keeps a cleared text when the page no longer knows the revision", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await saveInstructions(server, "");
    await showOther(screen, server);
    // The cache drops a revision that no view reads for five minutes.
    server.env.registry.set(
      server.env.constitutionEnvironment.cachedAtom({
        environmentId: ENVIRONMENT_ID,
        threadId: THREAD_ID,
      }),
      null,
    );
    await server.reply("server error");
    await expect.poll(notices).toEqual([NOT_SAVED]);
    await show(screen, server);
    await expect.element(page.getByText("rev 3")).toBeVisible();
    await expect.element(instructions()).toHaveValue("");
    await expect.element(text("Unsaved changes")).toBeVisible();
  });

  it("shows no notice when a second Save of the same text succeeds first", async () => {
    const limit = new AbortController();
    using timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    using server = await createServer();
    await using screen = await render(app(server));
    await saveTwice(screen, server, () => instructions().fill(EDIT));
    await showOther(screen, server);
    server.state.readHangs = true;
    await server.reply("interrupted");
    await expect.poll(() => timeout.mock.calls.length).toBe(1);
    await server.reply("saves", 1);
    await expect.poll(() => server.revision()).toBe(4);
    limit.abort();
    await show(screen, server, { home: true });
    await show(screen, server);
    await expectClean(EDIT);
    await showOther(screen, server);
    expect(notices()).toEqual([]);
  });

  it("keeps an unconfirmed text out of the field when a newer Save succeeds during its read", async () => {
    const limit = new AbortController();
    using timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    using server = await createServer();
    await using screen = await render(app(server));
    await saveTwice(screen, server, () => instructions().fill(NEWER));
    await showOther(screen, server);
    server.state.readHangs = true;
    await server.reply("interrupted");
    await expect.poll(() => timeout.mock.calls.length).toBe(1);
    await server.reply("saves", 1);
    await expect.poll(() => server.revision()).toBe(4);
    limit.abort();
    await expect.poll(notices).toEqual([MAYBE_NOT_SAVED]);
    server.state.readHangs = false;
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(NEWER);
    await expect.element(text("Saved")).toBeVisible();
    await expect.poll(refusedTexts).toEqual([EDIT]);
  });

  it.each(["saves", "interrupted after the write"] as const)(
    "shows a Role prompt edit that a role change did not send: the Save %s after its visit",
    async (reply) => {
      using server = await createServer();
      await using screen = await render(app(server));
      await editRolePrompt(PROMPT_EDIT);
      await pickReviewer();
      await button("Save").click();
      await server.writesSent(1);
      await showOther(screen, server);
      await server.reply("server error");
      await expect.poll(notices).toEqual([NOT_SAVED]);
      await show(screen, server);
      await expect.element(picker()).toHaveTextContent("Reviewer (Review:)");

      await button("Save").click();
      await server.writesSent(2);
      expect(server.writes[1]).toEqual({
        threadId: THREAD_ID,
        threadRole: "reviewer",
        customRoleId: null,
        expectedRevision: 3,
      });
      await showOther(screen, server);
      await server.reply(reply, 1);
      await expect.poll(() => server.revision()).toBe(4);
      for (const _visit of ["first", "second"]) {
        await show(screen, server);
        await expect.poll(droppedTexts).toEqual([PROMPT_EDIT]);
        await expect.element(text("Saved")).toBeVisible();
        await showOther(screen, server);
      }
    },
  );

  it("shows an unsent Role prompt edit when a later revision confirms the Save", async () => {
    using server = await createServer();
    await using screen = await render(app(server));
    await editRolePrompt(PROMPT_EDIT);
    await pickReviewer();
    server.state.readFails = true;
    await button("Save").click();
    await server.reply("interrupted after the write");
    await expect.element(text(UNCONFIRMED)).toBeVisible();
    server.state.readFails = false;
    await server.settle();
    for (const _visit of ["first", "second"]) {
      await expect.element(page.getByText("rev 4")).toBeVisible();
      await expect.poll(droppedTexts).toEqual([PROMPT_EDIT]);
      await expect.element(text(UNCONFIRMED)).not.toBeInTheDocument();
      await showOther(screen, server);
      await show(screen, server);
    }
  });
});

describe("two drawers of one thread", () => {
  const popups = () => page.getByRole("dialog", { name: "Constitution", exact: true });
  const fields = () =>
    Array.from(
      document.querySelectorAll<HTMLTextAreaElement>("#thread-constitution-doc"),
      (field) => field.value,
    );

  it("share the refused draft and lose no text", async () => {
    using server = await createServer();
    await using screen = await render(app(server, { twin: "closed" }));
    await saveInstructions(server, EDIT);
    await server.reply("server error");
    await expect.element(text(SAVE_FAILED)).toBeVisible();

    await screen.rerender(app(server, { twin: "open" }));
    await expect.element(popups().last()).toBeVisible();
    await expect.poll(fields).toEqual([EDIT, EDIT]);
    await page.getByLabelText("Instructions (THREAD.md)", { exact: true }).last().fill(NEWER);
    await expect.poll(fields).toEqual([NEWER, NEWER]);

    await screen.rerender(app(server, { home: true }));
    await expect.element(page.getByText("Home", { exact: true })).toBeVisible();
    await show(screen, server);
    await expect.element(instructions()).toHaveValue(NEWER);
    await expect.element(text(SAVE_FAILED)).toBeVisible();
  });
});

describe("a Constitution drawer that closes", () => {
  /** Holds the closing transition, so each check runs while the sheet is still in the page. */
  function slowTransitions(): Disposable {
    const style = document.createElement("style");
    style.textContent = "[data-slot=sheet-popup] { transition-duration: 60s !important; }";
    document.head.append(style);
    return { [Symbol.dispose]: () => style.remove() };
  }

  function finishTransitions(slow: Disposable) {
    slow[Symbol.dispose]();
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSTransition) animation.finish();
    }
  }

  const popup = () => document.querySelector<HTMLElement>("[data-slot=sheet-popup]")!;
  const field = () => popup().querySelector<HTMLTextAreaElement>("#thread-constitution-doc")!;
  const saveButton = () =>
    Array.from(popup().querySelectorAll("button")).find((entry) => entry.textContent === "Save")!;

  /** Waits until the sheet is fully open, so a close always starts a closing transition. */
  async function waitForOpenSheet() {
    await expect
      .poll(() => {
        const sheet = document.querySelector<HTMLElement>("[data-slot=sheet-popup]");
        return (
          sheet !== null &&
          !sheet.hasAttribute("data-starting-style") &&
          sheet.getAnimations().length === 0
        );
      })
      .toBe(true);
  }

  async function closeDuringSwitch(server: Server) {
    await using stack = new AsyncDisposableStack();
    const screen = stack.use(await render(app(server, { open: false })));
    (button("Opener").element() as HTMLElement).focus();
    await screen.rerender(app(server));
    await expect.element(instructions()).toBeVisible();
    await instructions().fill(EDIT);
    await waitForOpenSheet();
    const slow = stack.use(slowTransitions());
    await screen.rerender(app(server, { ...other, open: false }));
    expect(popup()).toHaveAttribute("data-ending-style");
    const resources = stack.move();
    return {
      async reopen() {
        finishTransitions(slow);
        await show(screen, server, { ...other, open: false });
        await expect.element(button("Opener")).toHaveFocus();
        await showOther(screen, server);
      },
      showFirst: () => show(screen, server),
      [Symbol.asyncDispose]: () => resources.disposeAsync(),
    };
  }

  it("takes no key and gives the focus back to the opener", async () => {
    using server = await createServer();
    await using closing = await closeDuringSwitch(server);
    // The browser takes the focus from an inert field at its next frame.
    await expect.poll(() => document.activeElement === field()).toBe(false);
    field().focus();
    expect(document.activeElement).not.toBe(field());
    await userEvent.keyboard("x");
    expect(field().value).toBe(EDIT);
    await closing.reopen();
    await expectClean(OTHER_DOC);
  });

  it("drops text that still reaches its field", async () => {
    using server = await createServer();
    await using closing = await closeDuringSwitch(server);
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setValue.call(field(), "Late text.");
    field().dispatchEvent(new Event("input", { bubbles: true }));
    await closing.reopen();
    await expectClean(OTHER_DOC);
    await closing.showFirst();
    await expectClean(SAVED_DOC);
  });

  it.each([
    { write: "a click on Save", send: () => saveButton().click() },
    {
      write: "Ctrl+Enter",
      send: () =>
        popup().dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
        ),
    },
  ])("sends nothing on $write", async ({ send }) => {
    using server = await createServer();
    await using screen = await render(app(server));
    await instructions().fill(EDIT);
    await waitForOpenSheet();
    using slow = slowTransitions();
    await screen.rerender(app(server, { open: false }));
    expect(popup()).toHaveAttribute("data-ending-style");
    send();
    await server.settle();
    finishTransitions(slow);
    await show(screen, server, { open: false });
    expect(server.writes).toEqual([]);
    await show(screen, server);
    await expect.element(instructions()).toBeEnabled();
    await expect.element(instructions()).toHaveValue(EDIT);
  });

  it("leaves the fields of the next thread on after a click on Save", async () => {
    using server = await createServer();
    await using closing = await closeDuringSwitch(server);
    saveButton().click();
    await closing.reopen();
    expect(server.writes).toEqual([]);
    await expect.element(instructions()).toBeEnabled();
  });
});
