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
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentSession } from "../../state/session";
import { BotHost, BotRow } from "./BotEntry";
import BotRequest from "./BotRequest";
import { active, botHomeAtom } from "./botState";

type Children = { children?: ReactNode };
const phone = vi.hoisted(() => ({ listeners: new Set<(state: string) => void>() }));
/* oxlint-disable deva/no-mock-soup-in-tests -- Substitute the native controls and the phone connection. Exercise real Bot atoms, permission checks and commands. */
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: (_event: string, listener: (state: string) => void) => {
      phone.listeners.add(listener);
      return { remove: () => phone.listeners.delete(listener) };
    },
  },
  View: ({ children }: Children) => {
    for (const child of [children].flat()) {
      if (typeof child === "string" || typeof child === "number")
        throw new Error("Text outside a native Text element");
    }
    return <div>{children}</div>;
  },
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Modal: ({ children, onRequestClose }: Children & { onRequestClose: () => void }) => (
    <div role="dialog">
      <button onClick={onRequestClose}>Hardware back</button>
      {children}
    </div>
  ),
  Pressable: (
    props: Children & {
      accessibilityLabel: string;
      accessibilityRole: string;
      accessibilityState?: { checked?: boolean };
      disabled?: boolean;
      onPress: () => void;
    },
  ) => (
    <button
      role={props.accessibilityRole}
      aria-label={props.accessibilityLabel}
      aria-checked={props.accessibilityState?.checked}
      onClick={props.onPress}
      disabled={props.disabled}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: Children) => <div>{children}</div>,
  SafeAreaView: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
  AppTextInput: (p: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (s: string) => void;
  }) => (
    <input
      aria-label={p.accessibilityLabel}
      value={p.value}
      onInput={(e) => p.onChangeText(e.currentTarget.value)}
      readOnly
    />
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../lib/uuid", () => {
  let serial = 0;
  return { uuidv4: () => "command-" + String(++serial) };
});
vi.mock("../../connection/runtime", async () => {
  const { Atom } = await import("effect/reactivity");
  const layer = await import("effect/Layer");
  return { connectionAtomRuntime: Atom.runtime(layer.empty) };
});
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make([
    { enabled: true, instanceId: "devReplay", models: [{ slug: "sample" }] },
  ]);
  return { serverEnvironment: { providersValueAtom: () => providers } };
});
vi.mock("../../state/entities", () => {
  const projects = [
    { id: "alpha", title: "Alpha", environmentId: "home" },
    { id: "beta", title: "Beta", environmentId: "home" },
  ];
  return {
    useProjects: () => projects,
    useVisibleThreadShells: () =>
      projects.map((p, i) => ({
        environmentId: "home",
        id: i ? "second" : "first",
        projectId: p.id,
        title: "Owner",
        constitutionSummary: { revision: 4, threadRole: "owner" },
      })),
  };
});
/* oxlint-enable deva/no-mock-soup-in-tests */

const environmentId = EnvironmentId.make("home");
const ref = { homeEnvironmentId: environmentId, botId: "office" };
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
  let lostRace = false;
  let settings: BotCreateInput["settings"] | undefined;
  const decisionId = "bot-decision:offer";
  const applied = ({ commandId }: { commandId: string }) =>
    Effect.succeed({ outcome: "applied", commandId });
  const fail = (reason: string) => Effect.fail({ _tag: "BotError", reason });
  const receipt = vi.fn(applied);
  const approval = Promise.withResolvers<void>();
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
      "bots.inbox": () =>
        Effect.succeed({ items: status === "pending" ? [{ ref, decisionId }] : [] }),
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
        if (lostRace) {
          status = "declined";
          return fail("approval_stale");
        }
        status = "approved";
        return Effect.promise(() => approval.promise).pipe(Effect.andThen(applied(input)));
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
        if (stops.length === 1)
          return Effect.succeed({ commandId: input.commandId, outcome: "rejected" });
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
  ];
  const registry = AtomRegistry.make({
    initialValues: seeds.map(([atom, value]) => [atom, value, { skipInitialRun: true }] as const),
  });
  for (const [atom] of seeds) registry.mount(atom);

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const control = (name: string, last = false) => {
    const buttons = [...container.querySelectorAll("button")];
    return (last ? buttons.reverse() : buttons).find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
    );
  };
  const press = async (name: string, last = false) => {
    const target = control(name, last);
    expect(target?.disabled, name + " in " + container.textContent).toBe(false);
    await act(async () => {
      target!.click();
      await import("./BotWorkspace");
    });
  };
  const field = (name: string) =>
    container.querySelector<HTMLInputElement>('input[aria-label="' + name + '"]')!;
  const fill = async (name: string, value: string) =>
    act(async () => {
      const input = field(name);
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  return {
    registry,
    memory,
    rotate: () => {
      memory.resource.generation++;
      registry.get(botHomeAtom(environmentId))!.atoms.invalidate(registry);
    },
    control,
    press,
    field,
    fill,
    text: () => container.textContent,
    render: () =>
      act(async () =>
        root.render(
          <RegistryContext value={registry}>
            <BotRow environmentId={environmentId} label="Office" />
            <BotHost />
            <BotRequest environmentId={environmentId} id={decisionId} />
          </RegistryContext>,
        ),
      ),
    phase: (state: string) =>
      act(async () => {
        for (const listener of phone.listeners) listener(state);
      }),
    subscriptions,
    owners,
    directives,
    decisions,
    sends,
    stops,
    receipt,
    approval,
    race: () => {
      lostRace = true;
    },
    connect: (online: boolean) =>
      registry.set(
        Atom.subscriptionRef(session),
        online ? Option.some({ ...current }) : Option.none(),
      ),
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
});
type Screen = Effect.Success<ReturnType<typeof setup>>;
async function activate(h: Screen) {
  await h.render();
  expect(h.subscriptions).toEqual(["counts"]);
  await h.press("Bots on Office, 2 pending");
  await h.press("Create Bot");
  await h.fill("Bot name", "Office");
  await h.fill("Purpose", "Report");
  await h.fill("Instructions", "Check status");
  await h.press("Alpha");
  await h.press("Beta");
  await h.press("Send reviewed briefs");
  expect(h.control("Send reviewed briefs")?.getAttribute("aria-checked")).toBe("true");
  await h.press("Save draft");
  expect(h.control("Activate")).toBeUndefined();
  await h.press("Preview access");
  expect(h.text()).toContain("Trusted host");
  expect(h.text()).toContain("Send reviewed briefs");
  await h.press("Activate");
}

it.live("hides both entry points without a Bot capability and makes no subscriptions", () =>
  Effect.gen(function* () {
    using h = yield* setup(false);
    yield* Effect.promise(async () => {
      await h.render();
      expect(h.text()).toBe("");
      expect(h.registry.get(botHomeAtom(environmentId))).toBeNull();
      expect(h.subscriptions).toEqual([]);
    });
  }),
);
it.live("reviews an exact Owner brief once across suspension and a replacement connection", () =>
  Effect.gen(function* () {
    using h = yield* setup();
    yield* Effect.promise(async () => {
      await activate(h);
      await h.press("Owners");
      await h.press("Link Alpha / Owner");
      await h.press("Send reviewed briefs");
      await h.press("Link Beta / Owner");
      expect(h.owners.map((o) => [o.projectId, o.ownerThreadId, o.rights])).toEqual([
        ["alpha", "first", ["status"]],
        ["beta", "second", ["status", "direct"]],
      ]);
      await h.press("Request status");
      const brief = "Custom brief (1,024 bytes maximum)";
      await h.fill(brief, "é".repeat(513));
      expect(h.control("Review brief")?.disabled).toBe(true);
      await h.fill(brief, "Review the weekly report");
      await h.press("Review brief");
      expect(h.directives.map((d) => [d.linkId, d.brief])).toEqual([
        ["first", "status"],
        ["second", "Review the weekly report"],
      ]);
      expect(h.text()).toContain("ProjectbetaOwnersecond");
      expect(h.text()).toContain("Review the weekly report");
      await h.press("Approve");
      await h.phase("background");
      expect(h.registry.get(active)).toBe(false);
      expect(h.text()).toBe("");
      await act(async () => {
        h.connect(false);
        h.approval.resolve();
      });
      await act(async () => h.connect(true));
      await h.phase("active");
      expect(h.text()).toContain("Approved");
      expect(h.text()).not.toContain("Outcome unknown");
      expect(h.control("Approve")).toBeUndefined();
      expect(h.decisions).toEqual([
        {
          commandId: expect.any(String),
          decisionId: "bot-decision:offer",
          expectedRevision: 3,
          digest: "exact",
          optionId: "allow",
        },
      ]);
      await h.press("Activity");
      await h.press("Details");
      expect(h.text()).toContain("server held this target");
      expect(h.text()).toContain("lacks permission to read results");
      await h.press("Pause");
      await h.press("Owners");
      await h.press("Unlink");
      expect(h.text()).toContain("Stops that still need confirmation: 2");
      await h.press("Archive");
      await h.press("Restore to paused");
      await h.press("Profile");
      expect(h.control("Resume")).toBeUndefined();
      await h.press("Preview access");
      await h.press("Resume");
    });
  }),
);
it.live("keeps a private draft, receipt lookup and safety controls after a concurrent edit", () =>
  Effect.gen(function* () {
    using h = yield* setup();
    yield* Effect.promise(async () => {
      await activate(h);
      await h.press("Chat");
      await h.fill("Private message", "Report today");
      await h.press("Send");
      await h.fill("Private message", "Draft");
      await act(async () => h.connect(false));
      expect(h.text()).not.toContain("Report today");
      await act(async () => h.connect(true));
      expect(h.field("Private message").value).toBe("Draft");
      expect(h.sends).toHaveLength(1);
      await act(async () => h.rotate());
      expect(h.field("Private message").value).toBe("");
      expect(h.sends).toHaveLength(1);
      await h.press("Edit");
      await h.press("Save changes");
      expect(h.text()).toContain("Another device changed");
      expect(h.control("Pause")?.disabled).toBe(false);
      await h.press("Activity");
      await h.press("Stop");
      expect(h.text()).toContain("server rejected this request");
      expect(h.text()).not.toContain("Stop requested");
      await h.press("Stop");
      expect(h.text()).toContain("Stop requested");
      await h.press("Check receipt");
      expect(h.text()).not.toContain("Outcome unknown");
      expect(h.receipt).toHaveBeenCalledWith(
        expect.objectContaining({ method: "bots.stop", commandId: h.stops[1]?.commandId }),
      );
      await h.press("Hardware back");
      expect(h.text()).toContain("Staged access");
      await h.press("Pause all");
      await h.press("Hardware back");
      expect(h.control("Pause all Bots")).toBeUndefined();
      expect(h.text()).toContain("Staged access");
      await h.press("Pause all");
      await h.press("Pause all Bots");
      await h.press("Hardware back");
      expect(h.control("Create Bot")).toBeUndefined();
    });
  }),
);
it.live(
  "opens a queue reference in native review and keeps the winner when the inbox empties",
  () =>
    Effect.gen(function* () {
      using h = yield* setup();
      yield* Effect.promise(async () => {
        await activate(h);
        await h.press("Hardware back");
        await h.press("Hardware back");
        await h.press("Review Bot request");
        h.race();
        await h.press("Approve");
        expect(h.text()).toContain("Declined");
        expect(h.text()).toContain("another device already decided");
        expect(h.decisions).toHaveLength(1);
        expect(h.control("Approve")).toBeUndefined();
      });
    }),
);
it.live(
  "inspects private learning, rejects stale edits and confirms storage operations on the phone",
  () =>
    Effect.gen(function* () {
      using h = yield* setup();
      yield* Effect.promise(async () => {
        const { press, fill, memory } = h;
        await activate(h);
        await press("Chat");
        await fill("Private message", "Prefer short answers");
        await press("Send");
        expect(memory.reads).toEqual([]);
        await press("Activity");
        await press("Details", true);
        expect(h.text()).toContain("Source message revision 3");
        expect(h.text()).toContain("could not save a fact");
        expect(memory.reads.at(-1)?.sourceRunId).toBe("source");
        await press("Memory");
        await press("Load more");
        expect(memory.reads.slice(-2).map((r) => r.cursor)).toEqual(["old", undefined]);
        await press("Inspect fact");
        expect(h.field("Correct fact").value).toBe("Prefer short answers");
        await fill("Correct fact", "Too late");
        memory.concurrentEdit();
        await press("Save correction");
        expect(h.text()).toContain("Another device changed");
        await press("Inspect fact");
        expect(h.field("Correct fact").value).toBe("Another preference");
        await fill("Correct fact", "Prefer summaries");
        await press("Save correction");
        expect(memory.edits.map((e) => e.factRevision)).toEqual([1, 2]);
        await press("Retire fact");
        expect(h.control("Inspect fact")).toBeUndefined();
        await press("Reactivate fact");
        await press("Stop learning");
        expect(memory.resource).toMatchObject({ learning: "off", recall: true });
        await press("Pause recall");
        expect(memory.resource.recall).toBe(false);
        await press("Preview clear");
        expect(h.text()).toContain("previous chat transcripts");
        await press("Hardware back", true);
        expect(h.control("Clear memory")).toBeUndefined();
        await press("Preview purge");
        expect(h.text()).toContain("Managed backups: copy");
        await press("Cancel");
        expect(memory.clears).toEqual([]);
        expect(memory.purges).toEqual([]);
        await press("Export memory");
        expect(h.field("Archive ID").value).toBe("copy");
        await press("Preview restore");
        expect(memory.restores).toEqual([]);
        expect(h.text()).toContain("Source copy: copy");
        await press("Restore memory");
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
        expect(memory.restores[0]).toEqual({
          ...memory.previews[2],
          confirmationDigest: "scope-3",
        });
        expect(memory.reads.at(-1)).toMatchObject({ generation: 2, expectedRevision: 4 });
        await press("Preview purge");
        await press("Purge memory");
        expect(h.text()).toContain("Cleanup incomplete");
        expect(memory.purges).toEqual([{ ...memory.previews[3], confirmationDigest: "scope-4" }]);
        await h.phase("background");
        await h.phase("active");
        expect(memory.purges).toHaveLength(1);
        await press("Create empty memory");
        expect(h.text()).toContain("No visible facts");
        await fill("New fact", "Plan weekly");
        await press("Save fact");
        await press("Inspect fact");
        expect(h.text()).toContain("Plan weekly");
      });
    }),
);
