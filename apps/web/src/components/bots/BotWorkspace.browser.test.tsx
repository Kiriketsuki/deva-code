import { memoryHome } from "../../../../../packages/client-runtime/testkit/BotMemoryHome";
import { EnvironmentRegistry, EnvironmentSupervisor } from "@deva/client-runtime/connection";
import * as Layer from "effect/Layer";
import { layerRemoteHttpClient, type RpcSession } from "@deva/client-runtime/rpc";
import {
  EnvironmentId,
  type BotLinkOwnerInput,
  type BotCreateInput,
  type BotDirectOwnerInput,
  type BotDecideInput,
  type BotSetStateInput,
  type BotSendInput,
  type BotStopInput,
  type BotState,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, AtomRegistry, Atom } from "effect/reactivity";
import { vi } from "vite-plus/test";
import { expect, it } from "@effect/vitest";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentSession } from "~/state/session";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { primaryServerProvidersAtom } from "~/state/server";
import { environmentProjects } from "~/state/projects";
import { environmentThreadShells } from "~/state/threads";
import { render } from "../../../test/render";
import { BotHost, BotSidebar } from "./BotEntry";
import { SidebarMenu, SidebarProvider } from "../ui/sidebar";
import { botHomeAtom } from "./botState";

const environmentId = EnvironmentId.make("home");
const ref = { homeEnvironmentId: environmentId, botId: "office" };
const button = (name: string) => page.getByRole("button", { name, exact: true });
const field = (name: string) => page.getByRole("textbox", { name });
const check = (name: string) => page.getByRole("checkbox", { name });
const setup = Effect.fn("BotTest.setup")(function* (enabled = true) {
  const memory = memoryHome();
  const subscriptions: string[] = [];
  const owners: BotLinkOwnerInput[] = [];
  const directives: BotDirectOwnerInput[] = [];
  const decisions: BotDecideInput[] = [];
  const sends: BotSendInput[] = [];
  const stops: BotStopInput[] = [];
  let state: BotState = "draft";
  let revision = 1;
  let status = "pending";
  let settings: BotCreateInput["settings"] | undefined;
  const decisionId = "bot-decision:offer";
  const applied = ({ commandId }: { commandId: string }) =>
    Effect.succeed({ outcome: "applied", commandId });
  const fail = (reason: string) => Effect.fail({ _tag: "BotError", reason });
  const receipt = vi.fn(applied);
  const socket = {
    client: {
      ...memory.client,
      "bots.subscribe": ({ view }: { view: string }) => {
        subscriptions.push(view);
        return view === "counts"
          ? Stream.make({
              kind: "counts",
              sequence: 1,
              pendingDecisions: 2,
              queued: 0,
              problems: 0,
              active: 0,
            }).pipe(Stream.concat(Stream.never))
          : Stream.never;
      },
      "bots.list": () => Effect.succeed({ items: [], sequence: 0 }),
      "bots.create": (input: BotCreateInput) => {
        settings = input.settings;
        return Effect.succeed({
          outcome: "applied",
          commandId: input.commandId,
          operationId: ref.botId,
        });
      },
      "bots.get": () =>
        Effect.succeed({
          ...settings,
          ref,
          revision,
          state,
          audienceId: "private",
          resources: { computer: settings?.computer, memory: { ...memory.resource } },
          allowedActions: [
            ...Object.keys(memory.client),
            "bots.update",
            "bots.setState",
            "bots.preview",
            "bots.listInvocations",
            "bots.listOwners",
            "bots.send",
          ],
        }),
      "bots.preview": () =>
        Effect.succeed({ health: "ready", previewDigest: "current", reasons: [] }),
      "bots.setState": (input: BotSetStateInput) => {
        if (
          input.expectedRevision !== revision ||
          (input.state === "active" && input.previewDigest !== "current")
        )
          return fail("revision_conflict");
        revision++;
        state = input.state;
        return applied(input);
      },
      "bots.update": () => {
        revision++;
        return fail("revision_conflict");
      },
      "bots.unlinkOwner": ({ commandId }: { commandId: string }) =>
        Effect.succeed({ commandId, outcome: "applied", outstandingStops: 2 }),
      "bots.pauseAll": (input: { commandId: string }) => {
        state = "paused";
        revision++;
        return applied(input);
      },
      "bots.listOwners": () =>
        Effect.succeed({
          items: owners.map((o) => ({
            ...o,
            linkId: o.ownerThreadId,
            revision: 1,
            state: "active",
          })),
        }),
      "bots.linkOwner": (input: BotLinkOwnerInput) => {
        owners.push(input);
        return applied(input);
      },
      "bots.directOwner": (input: BotDirectOwnerInput) => {
        directives.push(input);
        return Effect.succeed({
          commandId: input.commandId,
          outcome: "accepted",
          decisionId: input.brief === "status" ? null : decisionId,
        });
      },
      "bots.getAction": () =>
        Effect.succeed({
          decisionId,
          status,
          ref,
          revision: 3,
          digest: "exact",
          operation: "owner_brief",
          scope: "beta",
          destination: "second",
          requester: "Office",
          consequences: directives.at(-1)?.brief,
          options: [{ optionId: "allow", label: "Approve", decision: "accept" }],
        }),
      "bots.decide": (input: BotDecideInput) => {
        decisions.push(input);
        status = "declined";
        return fail("approval_stale");
      },
      "bots.getDirective": () =>
        Effect.succeed({ directive: { linkId: "first", status: "held" }, canReadResult: false }),
      "bots.listInvocations": () =>
        Effect.succeed({
          items: [
            {
              invocationId: "target",
              conversationId: "directive",
              source: "directive",
              status: "held",
              receivedAt: DateTime.makeUnsafe(0),
              ref,
            },
            ...sends.map(() => ({
              invocationId: "run",
              conversationId: "chat",
              generation: 1,
              source: "web",
              status: "running",
              receivedAt: DateTime.makeUnsafe(0),
              ref,
            })),
          ],
        }),
      "bots.getInvocation": () =>
        Effect.succeed({ text: sends[0]?.text, execution: { runId: "source" } }),
      "bots.send": (input: BotSendInput) => {
        sends.push(input);
        memory.learn(input.text);
        return Effect.succeed({
          commandId: input.commandId,
          outcome: "accepted",
          invocationId: "run",
        });
      },
      "bots.stop": (input: BotStopInput) => {
        stops.push(input);
        return fail("execution_uncertain");
      },
      "bots.receipt": receipt,
    },
  };
  const current = socket as unknown as RpcSession;
  const session = yield* SubscriptionRef.make(Option.some(current));
  const supervisor = {
    target: { environmentId, label: "Office" },
    session,
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _id,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const context = Context.make(EnvironmentRegistry.EnvironmentRegistry, {
    run,
    followStream,
  } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const auth = {
    authenticated: true,
    sessionId: "operator",
    scopes: ["orchestration:read", "orchestration:operate", "settings:write"],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "session",
    },
  };
  const http = yield* Layer.build(
    layerRemoteHttpClient(() => Promise.resolve(Response.json(auth))),
  );
  const projects = [
    { id: "alpha", title: "Alpha", environmentId },
    { id: "beta", title: "Beta", environmentId },
  ];
  const seeds: [Atom.Atom<unknown>, unknown][] = [
    [connectionAtomRuntime, AsyncResult.success(Context.merge(context, http))],
    [
      environmentSession.preparedConnectionValueAtom(environmentId),
      Option.some({
        environmentId,
        httpBaseUrl: location.origin,
        httpAuthorization: null,
        target: { _tag: "PrimaryConnectionTarget", environmentId },
      }),
    ],
    [primaryEnvironmentIdAtom, environmentId],
    [
      environmentSession.initialConfigValueAtom(environmentId),
      {
        environment: {
          environmentId,
          capabilities: enabled
            ? {
                bots: {
                  version: 1,
                  core: true,
                  providers: [{ instanceId: "devReplay", model: "sample" }],
                  ownerLinks: true,
                  nativeDecisions: true,
                  privateMemory: true,
                },
              }
            : {},
        },
      },
    ],
    [environmentSession.sessionStateAtom(environmentId), AsyncResult.success(auth)],
    [environmentProjects.projectsAtom, projects],
    [
      environmentThreadShells.visibleThreadShellsAtom,
      projects.map((p, i) => ({
        environmentId,
        id: i ? "second" : "first",
        projectId: p.id,
        title: "Owner",
        constitutionSummary: { revision: 4, threadRole: "owner" },
      })),
    ],
    [
      primaryServerProvidersAtom,
      [{ enabled: true, instanceId: "devReplay", models: [{ slug: "sample" }] }],
    ],
  ];
  const registry = AtomRegistry.make({
    initialValues: seeds.map(([atom, value]) => [atom, value, { skipInitialRun: true }] as const),
  });
  for (const [atom] of seeds) registry.mount(atom);

  return {
    registry,
    memory,
    subscriptions,
    owners,
    directives,
    decisions,
    sends,
    stops,
    receipt,
    connect: (online: boolean) =>
      registry.set(
        Atom.subscriptionRef(session),
        online ? Option.some({ ...current }) : Option.none(),
      ),
    [Symbol.dispose]() {
      registry.dispose();
    },
  };
});
async function createAndActivate() {
  await button("Create Bot").click();
  await field("Bot name").fill("Office");
  await field("Purpose").fill("Report");
  await field("Instructions").fill("Check status");
  await check("Alpha").click();
  await check("Beta").click();
  await check("Send reviewed briefs").click();
  await button("Save draft").click();
  await expect.element(button("Preview access")).toBeVisible();
  await expect.element(button("Activate")).not.toBeInTheDocument();
  await button("Preview access").click();
  await expect.element(page.getByText("Access preview ready")).toBeVisible();
  await expect.element(page.getByText(/Trusted host/)).toBeVisible();
  await button("Activate").click();
}
it.live("keeps legacy chat independent of Bot subscriptions", () =>
  Effect.gen(function* () {
    using h = yield* setup(false);
    yield* Effect.promise(async () => {
      await using screen = await render(
        <RegistryContext value={h.registry}>
          <SidebarProvider>
            <SidebarMenu>
              <BotSidebar close={() => {}} />
            </SidebarMenu>
          </SidebarProvider>
          <BotHost />
        </RegistryContext>,
      );
      await expect.element(screen.getByRole("button", { name: "Bots" })).not.toBeInTheDocument();
      expect(h.registry.get(botHomeAtom)).toBeNull();
      expect(h.subscriptions).toEqual([]);
    });
  }),
);
it.live(
  "binds two Owner requests to the preview and keeps the winning decision and lifecycle controls",
  () =>
    Effect.gen(function* () {
      using h = yield* setup();
      yield* Effect.promise(async () => {
        const title = document.title;
        await using screen = await render(
          <RegistryContext value={h.registry}>
            <SidebarProvider>
              <SidebarMenu>
                <BotSidebar close={() => {}} />
              </SidebarMenu>
            </SidebarProvider>
            <BotHost />
          </RegistryContext>,
        );
        await expect.element(button("Bots, 2 pending")).toBeVisible();
        expect(h.subscriptions).toEqual(["counts"]);
        await button("Bots, 2 pending").click();
        await expect.element(page.getByRole("dialog", { name: "Bots" })).toBeVisible();
        await vi.waitFor(() =>
          expect(page.getByRole("dialog").element().contains(document.activeElement)).toBe(true),
        );
        await createAndActivate();
        await button("Owners").click();
        await button("Link Alpha / Owner").click();
        await check("Send reviewed briefs").click();
        await button("Link Beta / Owner").click();
        await expect.element(button("Review brief")).toBeVisible();
        expect(h.owners.map((o) => [o.projectId, o.ownerThreadId, o.constitutionRevision])).toEqual(
          [
            ["alpha", "first", 4],
            ["beta", "second", 4],
          ],
        );
        await button("Request status").first().click();
        const brief = field("Custom brief (1,024 bytes maximum)");
        await brief.fill("é".repeat(513));
        await expect.element(button("Review brief")).toBeDisabled();
        await brief.fill("Review the weekly report");
        await button("Review brief").click();
        await expect.element(page.getByText("Review the weekly report")).toBeVisible();
        expect(h.directives.map((d) => [d.linkId, d.brief])).toEqual([
          ["first", "status"],
          ["second", "Review the weekly report"],
        ]);
        await button("Approve").click();
        await expect.element(page.getByText("Declined")).toBeVisible();
        expect(h.decisions).toEqual([
          {
            commandId: expect.any(String),
            decisionId: "bot-decision:offer",
            expectedRevision: 3,
            digest: "exact",
            optionId: "allow",
          },
        ]);
        await button("Activity").click();
        await button("Details").click();
        await expect.element(page.getByText(/server held this target/)).toBeVisible();
        await expect.element(page.getByText(/lacks permission to read results/)).toBeVisible();
        await button("Pause").click();
        await button("Owners").click();
        await expect.element(button("Request status")).not.toBeInTheDocument();
        await button("Unlink").first().click();
        await expect.element(page.getByText(/Stops that still need confirmation: 2/)).toBeVisible();
        await button("Archive").click();
        await button("Restore to paused").click();
        await button("Profile").click();
        await expect.element(button("Resume")).not.toBeInTheDocument();
        await button("Preview access").click();
        await button("Resume").click();
        await expect.element(button("Pause")).toBeEnabled();
        await button("Pause all").click();
        await button("Pause all Bots").click();
        await expect.element(button("Create Bot")).toBeVisible();
        expect(document.title).toBe(title);
        await screen.unmount();
      });
    }),
);
it.live(
  "keeps keyboard Stop and receipt recovery available after an edit conflict and reconnect",
  () =>
    Effect.gen(function* () {
      using h = yield* setup();
      yield* Effect.promise(async () => {
        const title = document.title;
        await using screen = await render(
          <RegistryContext value={h.registry}>
            <SidebarProvider>
              <SidebarMenu>
                <BotSidebar close={() => {}} />
              </SidebarMenu>
            </SidebarProvider>
            <BotHost />
          </RegistryContext>,
        );
        await expect.element(button("Bots, 2 pending")).toBeVisible();
        expect(h.subscriptions).toEqual(["counts"]);
        await button("Bots, 2 pending").click();
        await expect.element(page.getByRole("dialog", { name: "Bots" })).toBeVisible();
        await vi.waitFor(() =>
          expect(page.getByRole("dialog").element().contains(document.activeElement)).toBe(true),
        );
        await createAndActivate();
        await button("Edit").click();
        await field("Bot name").fill("Office update");
        await button("Save changes").click();
        await expect.element(page.getByText(/Another device changed/).first()).toBeVisible();
        await expect.element(button("Pause")).toBeEnabled();
        await button("Chat").click();
        await field("Private message").fill("private text");
        await button("Send").click();
        await expect.element(button("Stop")).toBeEnabled();
        await field("Private message").fill("unsent draft");
        await userEvent.keyboard("{Control>}{Shift>}.{/Shift}{/Control}");
        await expect.element(page.getByText(/Stop requested/)).toBeVisible();
        h.connect(false);
        await expect.element(page.getByText("private text")).not.toBeInTheDocument();
        h.connect(true);
        await expect.element(page.getByText("private text")).toBeVisible();
        await expect.element(field("Private message")).toHaveValue("unsent draft");
        await button("Check receipt").click();
        await vi.waitFor(() =>
          expect(h.receipt.mock.calls[0]?.[0]).toMatchObject({
            method: "bots.stop",
            commandId: h.stops[0]?.commandId,
          }),
        );
        expect(h.stops).toHaveLength(1);
        expect(h.sends).toHaveLength(1);
        expect(h.decisions).toHaveLength(0);
        expect(document.title).toBe(title);
        await screen.unmount();
      });
    }),
);
it.live("keeps private facts in the renderer and binds each confirmation to its own scope", () =>
  Effect.gen(function* () {
    using h = yield* setup();
    yield* Effect.promise(async () => {
      const title = document.title;
      const url = location.href;
      const { memory } = h;
      await using _screen = await render(
        <RegistryContext value={h.registry}>
          <SidebarProvider>
            <SidebarMenu>
              <BotSidebar close={() => {}} />
            </SidebarMenu>
          </SidebarProvider>
          <BotHost />
        </RegistryContext>,
      );
      await button("Bots, 2 pending").click();
      await createAndActivate();
      const press = async (name: string) => button(name).click();
      await press("Chat");
      await field("Private message").fill("Prefer short answers");
      await press("Send");
      await expect.element(button("Stop")).toBeVisible();
      expect(memory.reads).toEqual([]);
      await press("Activity");
      await button("Details").last().click();
      await expect.element(page.getByText("Source message revision 3")).toBeVisible();
      await expect.element(page.getByText(/could not save a fact/)).toBeVisible();
      expect(memory.reads.at(-1)?.sourceRunId).toBe("source");
      await press("Memory");
      await press("Load more");
      await press("Inspect fact");
      expect(memory.reads.slice(-2).map((r) => r.cursor)).toEqual(["old", undefined]);
      await expect.element(field("Correct fact")).toHaveValue("Prefer short answers");
      await field("Correct fact").fill("Too late");
      memory.concurrentEdit();
      await press("Save correction");
      await expect.element(page.getByText(/Another device changed/)).toBeVisible();
      await press("Inspect fact");
      await expect.element(field("Correct fact")).toHaveValue("Another preference");
      await field("Correct fact").fill("Prefer summaries");
      await press("Save correction");
      await expect.element(page.getByText(/Revision 3$/)).toBeVisible();
      expect(memory.edits.map((e) => e.factRevision)).toEqual([1, 2]);
      await press("Retire fact");
      await expect.element(button("Reactivate fact")).toBeEnabled();
      await expect.element(button("Inspect fact")).not.toBeInTheDocument();
      await press("Reactivate fact");
      await press("Stop learning");
      await expect.element(page.getByText(/Automatic learning off.*Recall on/)).toBeVisible();
      await press("Pause recall");
      await expect.element(page.getByText(/Automatic learning off.*Recall off/)).toBeVisible();
      await press("Preview clear");
      await expect.element(page.getByRole("dialog", { name: "Confirm clear" })).toBeVisible();
      await vi.waitFor(() => expect(button("Cancel").element()).toBe(document.activeElement));
      await userEvent.keyboard("{Escape}");
      await expect.element(button("Clear memory")).not.toBeInTheDocument();
      await press("Preview purge");
      await expect.element(page.getByText("Managed backups: copy")).toBeVisible();
      await press("Cancel");
      expect(memory.clears).toEqual([]);
      expect(memory.purges).toEqual([]);
      await press("Export memory");
      await expect.element(field("Archive ID")).toHaveValue("copy");
      expect(memory.exports).toEqual([
        { commandId: expect.any(String), botId: "office", generation: 1, expectedRevision: 3 },
      ]);
      await press("Preview restore");
      await expect.element(page.getByText("Source copy: copy")).toBeVisible();
      expect(memory.restores).toEqual([]);
      await press("Restore memory");
      await expect.element(page.getByText(/Generation 2 .*Memory revision 4/)).toBeVisible();
      expect(memory.restores).toEqual([
        {
          commandId: expect.any(String),
          botId: "office",
          generation: 1,
          expectedRevision: 3,
          archiveId: "copy",
          confirmationDigest: "scope-3",
        },
      ]);
      expect(memory.restores[0]).toEqual({ ...memory.previews[2], confirmationDigest: "scope-3" });
      await press("Preview clear");
      await press("Clear memory");
      await expect.element(page.getByText("No visible facts")).toBeVisible();
      expect(memory.clears).toEqual([{ ...memory.previews[3], confirmationDigest: "scope-4" }]);
      await field("New fact").fill("Plan weekly");
      await press("Save fact");
      await press("Inspect fact");
      await expect.element(field("Correct fact")).toHaveValue("Plan weekly");
      await press("Preview purge");
      await press("Purge memory");
      await expect.element(page.getByText(/Cleanup incomplete/)).toBeVisible();
      expect(memory.purges).toEqual([
        {
          ...memory.previews[4],
          generations: [3, 2, 1],
          managedBackups: true,
          confirmationDigest: "scope-5",
        },
      ]);
      await press("Create empty memory");
      await expect.element(page.getByText(/Generation 4 .*Memory revision 7/)).toBeVisible();
      expect(document.title).toBe(title);
      expect(location.href).toBe(url);
    });
  }),
);
