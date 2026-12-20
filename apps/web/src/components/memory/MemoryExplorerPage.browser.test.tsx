import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "@deva/client-runtime/connection";
import { layerRemoteHttpClient, type RpcSession } from "@deva/client-runtime/rpc";
import {
  createMemoryGraphState,
  createSampleMemoryGraphSnapshot,
  resetFallbackMemoryGraph,
  seedFallbackMemoryGraph,
} from "@deva/client-runtime/state/memoryGraph";
import { awaitAtomResult } from "@deva/client-runtime/state/runtime";
import { createEnvironmentSessionAtoms } from "@deva/client-runtime/state/session";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
  EnvironmentId,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";
import { page as browserPage, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { MemoryExplorerPage } from "./MemoryExplorerPage";

function makeConnectedState(): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
}

function makeSessionResponse(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes,
  };
}

const makeMemoryHarness = Effect.fn("MemoryExplorerBrowserTest.makeHarness")(function* (options: {
  readonly environmentId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}) {
  const envId = EnvironmentId.make(options.environmentId);
  resetFallbackMemoryGraph(envId);
  seedFallbackMemoryGraph(envId, createSampleMemoryGraphSnapshot());
  yield* Effect.addFinalizer(() => Effect.sync(() => resetFallbackMemoryGraph(envId)));

  const target = new PrimaryConnectionTarget({
    environmentId: envId,
    label: "Local",
    httpBaseUrl: "https://memory.example.test",
    wsBaseUrl: "wss://memory.example.test",
  });
  const prepared: PreparedConnection = {
    environmentId: envId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: "wss://memory.example.test/ws",
    httpAuthorization: { _tag: "Bearer", token: "test-token" },
    target,
  };

  const rpcSession = {
    client: {} as RpcSession["client"],
    initialConfig: Effect.succeed({
      environment: {
        capabilities: {
          repositoryIdentity: false,
        },
      },
    }),
    closed: Effect.never,
  } as unknown as RpcSession;

  const stateRef = yield* SubscriptionRef.make(makeConnectedState());
  const sessionRef = yield* SubscriptionRef.make(Option.some(rpcSession));
  const preparedRef = yield* SubscriptionRef.make(Option.some(prepared));

  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state: stateRef,
    session: sessionRef,
    prepared: preparedRef,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _id,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);

  const envRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
    stateChanges: () => SubscriptionRef.changes(stateRef),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, envRegistry),
      layerRemoteHttpClient(() =>
        Promise.resolve(Response.json(makeSessionResponse(options.scopes))),
      ),
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );

  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (reg) =>
    Effect.sync(() => reg.dispose()),
  );
  const sessionAtoms = createEnvironmentSessionAtoms(runtime);
  yield* awaitAtomResult(registry, sessionAtoms.sessionStateAtom(envId));
  const memoryState = createMemoryGraphState(runtime);

  return {
    envId,
    registry,
    memoryState,
    environments: [{ environmentId: envId, label: "Local" }] as const,
  };
});

async function desktopViewport() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  await browserPage.viewport(1280, 820);
  return { [Symbol.asyncDispose]: () => browserPage.viewport(width, height) };
}

describe("MemoryExplorerPage", () => {
  it.live(
    "switches layers, filters by search/type/retired, focuses neighbors on hover, and settles the canvas",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeMemoryHarness({
          environmentId: "mem-web-layer-test",
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        });

        yield* Effect.promise(async () => {
          await using _viewport = await desktopViewport();
          await using screen = await render(
            <RegistryContext value={harness.registry}>
              <MemoryExplorerPage
                environments={harness.environments}
                primaryEnvironmentId={harness.envId}
                memoryState={harness.memoryState}
              />
            </RegistryContext>,
          );

          const canvas = screen.getByTestId("memory-graph-canvas");
          await expect.element(canvas).toHaveAttribute("data-settled", "true");
          await expect.element(canvas).toHaveAttribute("data-layer", "facts");

          const fact1 = screen.getByTestId("memory-node-F-001");
          const fact4 = screen.getByTestId("memory-node-F-004");
          const fact5 = screen.getByTestId("memory-node-F-005");
          await expect.element(fact1).toBeVisible();
          await expect.element(fact5).toBeVisible();
          expect(screen.container.querySelector('[data-testid="memory-node-F-006"]')).toBeNull();
          expect(screen.container.querySelector('[data-testid="memory-node-P-001"]')).toBeNull();

          // Hovering F-005 focuses it, highlights 1-hop neighbor F-001, and dims unrelated F-004.
          await userEvent.hover(fact5);
          await expect.element(fact5).toHaveAttribute("data-focus-state", "focused");
          await expect.element(fact1).toHaveAttribute("data-focus-state", "neighbor");
          await expect.element(fact4).toHaveAttribute("data-focus-state", "dimmed");
          await userEvent.unhover(fact5);

          // Show retired toggle brings F-006 into the facts graph.
          await userEvent.click(screen.getByRole("switch", { name: "Show retired" }));
          await expect.element(screen.getByTestId("memory-node-F-006")).toBeVisible();
          await expect
            .element(screen.getByTestId("memory-node-F-006"))
            .toHaveAttribute("data-retired", "true");

          // Search filters to matching facts and resets cleanly.
          const searchInput = screen.getByRole("searchbox", { name: "Search memory" });
          await userEvent.fill(searchInput, "Independent judge");
          await expect.element(screen.getByTestId("memory-node-F-003")).toBeVisible();
          expect(screen.container.querySelector('[data-testid="memory-node-F-001"]')).toBeNull();

          await userEvent.click(screen.getByRole("button", { name: "Reset" }));
          await expect.element(screen.getByTestId("memory-node-F-001")).toBeVisible();

          // Switch to Attempts & Sirke Tree layer.
          await userEvent.click(screen.getByRole("button", { name: "Attempts & Sirke Tree" }));
          await expect.element(canvas).toHaveAttribute("data-layer", "attempts");
          await expect.element(canvas).toHaveAttribute("data-settled", "true");
          await expect.element(screen.getByTestId("memory-node-P-001")).toBeVisible();
          await expect.element(screen.getByTestId("memory-node-A-003")).toBeVisible();
          await expect.element(screen.getByTestId("memory-node-S-001")).toBeVisible();
          await expect.element(screen.getByTestId("memory-node-R-003")).toBeVisible();
          expect(screen.container.querySelector('[data-testid="memory-node-F-001"]')).toBeNull();

          // Switch to Combined layer: facts and problems appear together.
          await userEvent.click(screen.getByRole("button", { name: "Combined" }));
          await expect.element(canvas).toHaveAttribute("data-layer", "combined");
          await expect.element(canvas).toHaveAttribute("data-settled", "true");
          await expect.element(screen.getByTestId("memory-node-F-002")).toBeVisible();
          await expect.element(screen.getByTestId("memory-node-P-001")).toBeVisible();
        });
      }),
  );

  it.live("creates and edits a fact, adds and removes links, and toggles retire/unretire", () =>
    Effect.gen(function* () {
      const harness = yield* makeMemoryHarness({
        environmentId: "mem-web-crud-test",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });

      yield* Effect.promise(async () => {
        await using _viewport = await desktopViewport();
        await using screen = await render(
          <RegistryContext value={harness.registry}>
            <MemoryExplorerPage
              environments={harness.environments}
              primaryEnvironmentId={harness.envId}
              memoryState={harness.memoryState}
            />
          </RegistryContext>,
        );

        await expect
          .element(screen.getByTestId("memory-graph-canvas"))
          .toHaveAttribute("data-settled", "true");

        // Create a new fact from the top bar.
        await userEvent.click(screen.getByRole("button", { name: "New Fact" }));
        const drawer = screen.getByTestId("memory-editor-drawer");
        await expect.element(drawer).toBeVisible();

        await userEvent.fill(drawer.getByLabelText("Name"), "Keep mindmap layouts deterministic");
        await userEvent.fill(drawer.getByLabelText("Body (Markdown)"), "**Deterministic** anchors");

        // Verify Write / Preview Markdown toggle renders bold Markdown.
        await userEvent.click(drawer.getByRole("button", { name: "Preview" }));
        await expect.element(drawer.getByText("Deterministic")).toBeVisible();
        await userEvent.click(drawer.getByRole("button", { name: "Write" }));

        await userEvent.click(drawer.getByRole("button", { name: "Create fact" }));
        await expect.element(screen.getByTestId("memory-node-F-007")).toBeVisible();
        await expect.element(drawer.getByText("F-007")).toBeVisible();
        expect(drawer.element().textContent).not.toContain("no longer in the current snapshot");

        // Edit the saved fact's name.
        const nameInput = drawer.getByLabelText("Name");
        await userEvent.clear(nameInput);
        await userEvent.fill(nameInput, "Keep mindmap layouts deterministic v2");
        await userEvent.click(drawer.getByRole("button", { name: "Save changes" }));
        await expect.element(drawer.getByText("Changes saved.")).toBeVisible();

        // Add an explicit link to the first candidate (F-001) and then remove it.
        await userEvent.click(drawer.getByRole("button", { name: "Add link" }));
        const linkRow = drawer.getByTestId("fact-link-row-F-001-relates_to");
        await expect.element(linkRow).toBeVisible();

        await userEvent.click(drawer.getByRole("button", { name: "Remove link to F-001" }));
        await vi.waitFor(() => {
          expect(
            screen.container.querySelector('[data-testid="fact-link-row-F-001-relates_to"]'),
          ).toBeNull();
        });

        // Retire needs a reason. Unretire is the inverse transition.
        await userEvent.fill(drawer.getByLabelText("Retire reason"), "Superseded by a newer rule");
        await userEvent.click(drawer.getByRole("button", { name: "Retire fact" }));
        await expect.element(drawer.getByText("Retired", { exact: true })).toBeVisible();
        await expect.element(drawer.getByRole("button", { name: "Unretire fact" })).toBeVisible();

        await userEvent.click(drawer.getByRole("button", { name: "Unretire fact" }));
        await expect.element(drawer.getByRole("button", { name: "Retire fact" })).toBeVisible();
        await expect.element(drawer.getByText("Fact restored.")).toBeVisible();
      });
    }),
  );

  it.live("creates a fact when the account and repo fields are blank", () =>
    Effect.gen(function* () {
      const harness = yield* makeMemoryHarness({
        environmentId: "mem-web-blank-scope-test",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });

      yield* Effect.promise(async () => {
        await using _viewport = await desktopViewport();
        await using screen = await render(
          <RegistryContext value={harness.registry}>
            <MemoryExplorerPage
              environments={harness.environments}
              primaryEnvironmentId={harness.envId}
              memoryState={harness.memoryState}
            />
          </RegistryContext>,
        );

        await userEvent.click(screen.getByRole("button", { name: "New Fact" }));
        const drawer = screen.getByTestId("memory-editor-drawer");
        await userEvent.fill(drawer.getByLabelText("Name"), "Blank scope fact");
        await userEvent.fill(drawer.getByLabelText("Body (Markdown)"), "No repo");
        await userEvent.clear(drawer.getByLabelText("Account"));
        await userEvent.clear(drawer.getByLabelText("Repo"));
        await userEvent.click(drawer.getByRole("button", { name: "Create fact" }));

        await expect.element(screen.getByTestId("memory-node-F-007")).toBeVisible();
        expect(drawer.element().querySelector('[role="alert"]')).toBeNull();
      });
    }),
  );

  it.live("submits human judgment on pending attempts and gates mutations when read-only", () =>
    Effect.gen(function* () {
      const writableHarness = yield* makeMemoryHarness({
        environmentId: "mem-web-judge-test",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      const readOnlyHarness = yield* makeMemoryHarness({
        environmentId: "mem-web-readonly-test",
        scopes: [AuthOrchestrationReadScope],
      });

      yield* Effect.promise(async () => {
        await using _viewport = await desktopViewport();
        await using screen = await render(
          <RegistryContext value={writableHarness.registry}>
            <MemoryExplorerPage
              environments={writableHarness.environments}
              primaryEnvironmentId={writableHarness.envId}
              memoryState={writableHarness.memoryState}
            />
          </RegistryContext>,
        );

        // Switch to Attempts & Sirke Tree and inspect pending attempt A-003.
        await userEvent.click(screen.getByRole("button", { name: "Attempts & Sirke Tree" }));
        await expect
          .element(screen.getByTestId("memory-graph-canvas"))
          .toHaveAttribute("data-settled", "true");

        await userEvent.click(screen.getByTestId("memory-node-A-003"));
        const drawer = screen.getByTestId("memory-editor-drawer");
        const judgeForm = drawer.getByTestId("human-judge-form-A-003");
        await expect.element(judgeForm).toBeVisible();

        // Self-judge is rejected with a clear alert.
        const judgeInput = judgeForm.getByLabelText("Judge");
        await userEvent.clear(judgeInput);
        await userEvent.fill(judgeInput, "agent-gamma");
        await userEvent.fill(
          judgeForm.getByLabelText("Evidence"),
          "Attempted self-observation should be blocked.",
        );
        await userEvent.click(judgeForm.getByRole("button", { name: "Submit judgment" }));
        await expect
          .element(judgeForm.getByRole("alert"))
          .toHaveTextContent("The judge cannot be the same as the attempt author.");

        // Independent human judge succeeds and records the observation.
        await userEvent.clear(judgeInput);
        await userEvent.fill(judgeInput, "human");
        await userEvent.clear(judgeForm.getByLabelText("Evidence"));
        await userEvent.fill(
          judgeForm.getByLabelText("Evidence"),
          "Verified 250-node graph settles cleanly with 0 post-settle ticks.",
        );
        await userEvent.fill(judgeForm.getByLabelText("Passed", { exact: true }), "5");
        await userEvent.fill(judgeForm.getByLabelText("Total", { exact: true }), "5");
        await userEvent.click(judgeForm.getByRole("button", { name: "Submit judgment" }));

        await expect.element(drawer.getByText("Observed", { exact: true })).toBeVisible();
        await expect.element(drawer.getByText("5/5", { exact: true })).toBeVisible();
        await expect
          .element(
            drawer.getByText("Verified 250-node graph settles cleanly with 0 post-settle ticks."),
          )
          .toBeVisible();
        expect(screen.container.querySelector('[data-testid="human-judge-form-A-003"]')).toBeNull();

        // Read-only session (no AuthOrchestrationOperateScope) disables write buttons.
        await screen.rerender(
          <RegistryContext value={readOnlyHarness.registry}>
            <MemoryExplorerPage
              environments={readOnlyHarness.environments}
              primaryEnvironmentId={readOnlyHarness.envId}
              memoryState={readOnlyHarness.memoryState}
            />
          </RegistryContext>,
        );

        await expect.element(screen.getByTestId("memory-readonly-badge")).toBeVisible();
        await expect.element(screen.getByRole("button", { name: "New Fact" })).toBeDisabled();
        await expect.element(screen.getByRole("button", { name: "Sync" })).toBeDisabled();

        await userEvent.click(screen.getByRole("button", { name: "Facts Mindmap" }));
        await expect
          .element(screen.getByTestId("memory-graph-canvas"))
          .toHaveAttribute("data-settled", "true");
        await userEvent.click(screen.getByTestId("memory-node-F-001"));
        await expect.element(drawer.getByRole("button", { name: "Save changes" })).toBeDisabled();
        await expect.element(drawer.getByRole("button", { name: "Retire fact" })).toBeDisabled();
        await expect.element(drawer.getByRole("button", { name: "Add link" })).toBeDisabled();
      });
    }),
  );
});
