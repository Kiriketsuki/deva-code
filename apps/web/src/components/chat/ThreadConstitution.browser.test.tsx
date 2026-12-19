import "~/index.css";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  THREAD_ROLE_IDS,
  ThreadConstitutionRevisionConflictError,
  ThreadId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type ThreadConstitution,
  type ThreadConstitutionError,
  type ThreadConstitutionGetInput,
  type ThreadConstitutionGetResult,
  type ThreadConstitutionUpdateInput,
  type ThreadConstitutionUpdateResult,
  type ThreadRoleId,
} from "@deva/contracts";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "@deva/client-runtime/connection";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import { layerRemoteHttpClient, type RpcSession } from "@deva/client-runtime/rpc";
import { executeAtomQuery } from "@deva/client-runtime/state/runtime";
import { createEnvironmentSessionAtoms } from "@deva/client-runtime/state/session";
import { createThreadConstitutionEnvironmentAtoms } from "@deva/client-runtime/state/thread-constitution";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadConstitutionBadge } from "./ThreadConstitutionBadge";
import { ThreadConstitutionDrawer } from "./ThreadConstitutionDrawer";
import { ThreadRolePicker } from "./ThreadRolePicker";

const ENVIRONMENT_ID = EnvironmentId.make("env-web-constitution");
const THREAD_ID = ThreadId.make("thread-web-constitution");
const THREAD_REF = scopeThreadRef(ENVIRONMENT_ID, THREAD_ID);

const TARGET = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Web constitution test environment",
  httpBaseUrl: "https://constitution.example.test",
  wsBaseUrl: "wss://constitution.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: "https://constitution.example.test",
  socketUrl: "wss://constitution.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "bearer-token" },
  target: TARGET,
};

function makeConstitution(overrides: Partial<ThreadConstitution> = {}): ThreadConstitution {
  return {
    threadId: THREAD_ID,
    role: "build",
    threadDoc: "Write tests first.",
    revision: NonNegativeInt.make(1),
    updatedAt: IsoDateTime.make("2026-12-19T00:00:00.000Z"),
    ...overrides,
  };
}

function makeSessionState(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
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

async function createConstitutionHarness(options: {
  readonly canEdit?: boolean;
  readonly initial?: ThreadConstitution | null;
  readonly onGet?: (
    input: ThreadConstitutionGetInput,
  ) => Effect.Effect<ThreadConstitutionGetResult, ThreadConstitutionError>;
  readonly onUpdate?: (
    input: ThreadConstitutionUpdateInput,
  ) => Effect.Effect<ThreadConstitutionUpdateResult, ThreadConstitutionError>;
}) {
  const scopes: ReadonlyArray<AuthEnvironmentScope> =
    options.canEdit === false
      ? [AuthOrchestrationReadScope]
      : [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];

  const rpcSession = {
    closed: Effect.never,
    client: {
      [WS_METHODS.threadConstitutionGet]: (input: ThreadConstitutionGetInput) =>
        options.onGet?.(input) ??
        Effect.succeed({ constitution: makeConstitution() } satisfies ThreadConstitutionGetResult),
      [WS_METHODS.threadConstitutionUpdate]: (input: ThreadConstitutionUpdateInput) =>
        options.onUpdate?.(input) ??
        Effect.succeed({
          constitution: makeConstitution({
            role: input.role ?? "build",
            threadDoc: input.threadDoc ?? "",
            revision: NonNegativeInt.make((input.expectedRevision ?? 0) + 1),
          }),
        } satisfies ThreadConstitutionUpdateResult),
    },
  } as unknown as RpcSession;

  const envRegistryLayer = Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make<SupervisorConnectionState>({
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          network: "online",
          phase: "connected",
          attempt: 1,
          generation: 1,
        }),
        session: yield* SubscriptionRef.make(Option.some(rpcSession)),
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

      const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
        _environmentId,
        effect,
      ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
        _environmentId,
        stream,
      ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      return EnvironmentRegistry.EnvironmentRegistry.of({
        run,
        followStream,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    }),
  );

  const runtime = Atom.runtime(
    Layer.mergeAll(
      envRegistryLayer,
      layerRemoteHttpClient(async () => Response.json(makeSessionState(scopes))),
    ),
  );
  const registry = AtomRegistry.make();
  const sessionAtom = createEnvironmentSessionAtoms(runtime).sessionStateAtom(ENVIRONMENT_ID);
  const unmountSession = registry.mount(sessionAtom);
  const sessionResult = await executeAtomQuery(registry, sessionAtom);
  expect(sessionResult._tag).toBe("Success");

  const constitutionEnvironment = createThreadConstitutionEnvironmentAtoms(runtime);
  if (options.initial !== undefined && options.initial !== null) {
    registry.set(constitutionEnvironment.cachedAtom(THREAD_REF), options.initial);
  }

  return {
    registry,
    constitutionEnvironment,
    [Symbol.dispose]: () => {
      unmountSession();
      registry.dispose();
    },
  };
}

function StatefulRolePicker({ onPick }: { readonly onPick: (role: ThreadRoleId) => void }) {
  const [role, setRole] = useState<ThreadRoleId>("none");
  return (
    <ThreadRolePicker
      value={role}
      onChange={(next) => {
        setRole(next);
        onPick(next);
      }}
    />
  );
}

describe("Thread constitution UI", () => {
  it("lists all 13 built-in roles in ThreadRolePicker and emits selection", async () => {
    const onPick = vi.fn();
    await using screen = await render(<StatefulRolePicker onPick={onPick} />);

    const trigger = screen.getByRole("combobox", { name: "Thread role" });
    await trigger.click();

    const options = page.getByRole("option");
    await expect.poll(() => options.elements().length).toBe(THREAD_ROLE_IDS.length);

    await page.getByRole("option", { name: /Review/ }).click();
    expect(onPick).toHaveBeenCalledWith("review");
    await expect.element(trigger).toHaveTextContent("Review (Review:)");
  });

  it("shows active role and THREAD.md indicator on ThreadConstitutionBadge", async () => {
    const onClick = vi.fn();
    await using screen = await render(<ThreadConstitutionBadge summary={null} onClick={onClick} />);

    const emptyTrigger = screen.getByRole("button", { name: "Thread constitution" });
    await expect.element(emptyTrigger).toHaveTextContent("Constitution");
    expect(screen.container.querySelector("[data-constitution-doc-indicator]")).toBeNull();
    await emptyTrigger.click();
    expect(onClick).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <ThreadConstitutionBadge
        summary={{
          role: "custom",
          customLabel: "Security Auditor",
          revision: NonNegativeInt.make(3),
          hasThreadDoc: true,
        }}
        onClick={onClick}
      />,
    );

    const activeTrigger = screen.getByRole("button", {
      name: "Thread constitution: Security Auditor",
    });
    await expect.element(activeTrigger).toHaveTextContent("Security Auditor");
    expect(screen.container.querySelector("[data-constitution-doc-indicator]")).not.toBeNull();
  });

  it("edits THREAD.md live, toggles preview, saves with expectedRevision, and updates revision", async () => {
    const updates: Array<ThreadConstitutionUpdateInput> = [];
    using env = await createConstitutionHarness({
      canEdit: true,
      onGet: () => Effect.succeed({ constitution: makeConstitution() }),
      onUpdate: (input) =>
        Effect.sync(() => {
          updates.push(input);
          return {
            constitution: makeConstitution({
              role: input.role ?? "build",
              ...(input.rolePresetOverrides
                ? { rolePresetOverrides: input.rolePresetOverrides }
                : {}),
              threadDoc: input.threadDoc ?? "",
              revision: NonNegativeInt.make(2),
              updatedAt: IsoDateTime.make("2026-12-19T00:05:00.000Z"),
            }),
          };
        }),
    });

    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ThreadConstitutionDrawer
          open
          onOpenChange={() => {}}
          environmentId={ENVIRONMENT_ID}
          threadId={THREAD_ID}
          constitutionEnvironment={env.constitutionEnvironment}
        />
      </RegistryContext.Provider>,
    );

    await expect.element(page.getByText("rev 1")).toBeVisible();
    await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();

    const editor = page.getByRole("textbox", { name: "THREAD.md directives" });
    await expect.element(editor).toHaveValue("Write tests first.");

    await editor.fill("## Directives\n\nKeep diffs minimal.");
    await expect.element(page.getByText("Unsaved changes")).toBeVisible();

    // Preview mode renders the edited Markdown.
    await page.getByRole("button", { name: "Preview" }).click();
    await expect.element(page.getByRole("heading", { name: "Directives" })).toBeVisible();
    await expect.element(page.getByText("Keep diffs minimal.")).toBeVisible();
    await page.getByRole("button", { name: "Edit" }).click();

    await page.getByRole("button", { name: "Save" }).click();

    await expect.element(page.getByText("rev 2")).toBeVisible();
    await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
    expect(updates).toEqual([
      {
        threadId: THREAD_ID,
        role: "build",
        rolePresetOverrides: null,
        threadDoc: "## Directives\n\nKeep diffs minimal.",
        expectedRevision: 1,
      },
    ]);
  });

  it("shows soft-limit and hard-truncation byte-budget warnings live", async () => {
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({ role: "none", threadDoc: "" }),
    });

    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ThreadConstitutionDrawer
          open
          onOpenChange={() => {}}
          environmentId={ENVIRONMENT_ID}
          threadId={THREAD_ID}
          constitutionEnvironment={env.constitutionEnvironment}
        />
      </RegistryContext.Provider>,
    );

    const editor = page.getByRole("textbox", { name: "THREAD.md directives" });
    await editor.fill("a".repeat(3_400));
    await expect.element(page.getByText("Approaching single-section size target")).toBeVisible();

    await editor.fill("b".repeat(16_500));
    await expect.element(page.getByText("Constitution exceeds hard limit")).toBeVisible();
  });

  it("handles ThreadConstitutionRevisionConflictError with Reload latest", async () => {
    const serverLatest = makeConstitution({
      role: "review",
      threadDoc: "Updated by MCP agent.",
      revision: NonNegativeInt.make(4),
      updatedAt: IsoDateTime.make("2026-12-19T00:10:00.000Z"),
    });
    let getCalls = 0;

    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({ revision: NonNegativeInt.make(1) }),
      onGet: () =>
        Effect.sync(() => {
          getCalls += 1;
          return { constitution: serverLatest };
        }),
      onUpdate: () =>
        Effect.fail(
          new ThreadConstitutionRevisionConflictError({
            threadId: THREAD_ID,
            expectedRevision: NonNegativeInt.make(1),
            actualRevision: NonNegativeInt.make(4),
          }),
        ),
    });

    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ThreadConstitutionDrawer
          open
          onOpenChange={() => {}}
          environmentId={ENVIRONMENT_ID}
          threadId={THREAD_ID}
          constitutionEnvironment={env.constitutionEnvironment}
        />
      </RegistryContext.Provider>,
    );

    const editor = page.getByRole("textbox", { name: "THREAD.md directives" });
    await editor.fill("Stale local edit");
    await page.getByRole("button", { name: "Save" }).click();

    await expect.element(page.getByText("Revision conflict")).toBeVisible();
    await page.getByRole("button", { name: "Reload latest" }).click();

    await expect.element(page.getByText("rev 4")).toBeVisible();
    await expect.element(editor).toHaveValue("Updated by MCP agent.");
    await expect.element(page.getByText("Revision conflict")).not.toBeInTheDocument();
    expect(getCalls).toBe(1);
  });

  it("gates editing cleanly when update permissionAtom is false", async () => {
    using env = await createConstitutionHarness({
      canEdit: false,
      initial: makeConstitution({ role: "diagnose", threadDoc: "Read-only directives." }),
    });

    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ThreadConstitutionDrawer
          open
          onOpenChange={() => {}}
          environmentId={ENVIRONMENT_ID}
          threadId={THREAD_ID}
          constitutionEnvironment={env.constitutionEnvironment}
        />
      </RegistryContext.Provider>,
    );

    await expect.element(page.getByText("Read-only access")).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "THREAD.md directives" }))
      .toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Revert" })).toBeDisabled();
  });

  it("shows custom promptOverride on unchanged role and clears stale overrides when switching roles or to none", async () => {
    const updates: Array<ThreadConstitutionUpdateInput> = [];
    const customPrompt = "Custom build prompt override strictly for benchmarking.";
    using env = await createConstitutionHarness({
      canEdit: true,
      initial: makeConstitution({
        role: "build",
        rolePresetOverrides: {
          promptOverride: customPrompt,
          titlePrefix: "Bench:",
          disableDefaultPrompt: true,
        },
        threadDoc: "Benchmark everything.",
        revision: NonNegativeInt.make(2),
      }),
      onUpdate: (input) =>
        Effect.sync(() => {
          updates.push(input);
          return {
            constitution: makeConstitution({
              role: input.role ?? "none",
              ...(input.rolePresetOverrides
                ? { rolePresetOverrides: input.rolePresetOverrides }
                : {}),
              threadDoc: input.threadDoc ?? "",
              revision: NonNegativeInt.make((input.expectedRevision ?? 0) + 1),
              updatedAt: IsoDateTime.make("2026-12-19T00:15:00.000Z"),
            }),
          };
        }),
    });

    await using _screen = await render(
      <RegistryContext.Provider value={env.registry}>
        <ThreadConstitutionDrawer
          open
          onOpenChange={() => {}}
          environmentId={ENVIRONMENT_ID}
          threadId={THREAD_ID}
          constitutionEnvironment={env.constitutionEnvironment}
        />
      </RegistryContext.Provider>,
    );

    // Viewing unchanged role with promptOverride shows the custom override accurately.
    await expect.element(page.getByText(customPrompt)).toBeVisible();

    // Switching role from build -> review clears stale promptOverride/titlePrefix/disableDefaultPrompt on save.
    const rolePicker = page.getByRole("combobox", { name: "Thread role" });
    await rolePicker.click();
    await page.getByRole("option", { name: /Review/ }).click();

    await expect.element(page.getByText(customPrompt)).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Save" }).click();
    await expect.element(page.getByText("rev 3")).toBeVisible();

    expect(updates[0]).toEqual({
      threadId: THREAD_ID,
      role: "review",
      rolePresetOverrides: null,
      threadDoc: "Benchmark everything.",
      expectedRevision: 2,
    });

    // Reload a constitution with role overrides on review, then switch to none and save.
    env.registry.set(
      env.constitutionEnvironment.cachedAtom(THREAD_REF),
      makeConstitution({
        role: "review",
        rolePresetOverrides: {
          promptOverride: "Custom review prompt.",
          titlePrefix: "Audit:",
          disableDefaultPrompt: true,
        },
        threadDoc: "",
        revision: NonNegativeInt.make(4),
        updatedAt: IsoDateTime.make("2026-12-19T00:20:00.000Z"),
      }),
    );
    await expect.element(page.getByText("Custom review prompt.")).toBeVisible();

    await rolePicker.click();
    await page.getByRole("option", { name: /None/ }).click();
    await expect.element(page.getByText("Custom review prompt.")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Save" }).click();
    await expect.element(page.getByText("rev 5")).toBeVisible();

    expect(updates[1]).toEqual({
      threadId: THREAD_ID,
      role: "none",
      rolePresetOverrides: null,
      threadDoc: "",
      expectedRevision: 4,
    });
  });
});
