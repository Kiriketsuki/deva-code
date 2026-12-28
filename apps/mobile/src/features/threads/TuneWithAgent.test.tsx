import {
  EnvironmentId,
  ThreadConstitutionValidationError,
  ThreadId,
  type ServerConfig,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ run: vi.fn(), open: vi.fn(), alert: vi.fn() }));
const state = {
  config: Atom.make<ServerConfig | null>(null).pipe(Atom.keepAlive),
  connected: Atom.make(true).pipe(Atom.keepAlive),
  allowed: Atom.make(true).pipe(Atom.keepAlive),
  threads: Atom.make<ReadonlyArray<unknown>>([]).pipe(Atom.keepAlive),
};

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. Keep the real registry and command runner. */
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: (props: {
    children?: ReactNode;
    disabled?: boolean;
    accessibilityLabel?: string;
    onPress: () => void;
  }) => (
    <button
      type="button"
      disabled={props.disabled}
      aria-label={props.accessibilityLabel}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("./useOpenLinkedThread", () => ({ useOpenLinkedThread: () => mocks.open }));
vi.mock("../../components/ui/Dialog", () => ({ alert: mocks.alert }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../state/coordinatorQueues", () => ({ queueConnectedAtom: () => state.connected }));
vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: () => state.config },
}));
vi.mock("../../state/threadConstitution", () => ({
  threadConstitutionEnvironment: {
    answerer: { run: mocks.run, permissionAtom: () => state.allowed },
  },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: {
    get quietThreadShellsAtom() {
      return state.threads;
    },
  },
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { TuneWithAgent } from "./TuneWithAgent";

const ENV = EnvironmentId.make("env");
const TARGET = ThreadId.make("target");
const HELPER = ThreadId.make("helper");
const shell = (id: ThreadId, extra: object = {}) => ({
  environmentId: ENV,
  id,
  archivedAt: null,
  settledOverride: null,
  ...extra,
});
const helper = shell(HELPER, { constitutionSummary: { tunesThreadId: TARGET } });
const configWith = (capabilities: object) =>
  ({ environment: { capabilities } }) as unknown as ServerConfig;

async function setup(threads: ReadonlyArray<unknown> = [shell(TARGET)]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.run.mockReturnValue(Effect.succeed({ threadId: HELPER }));
  const registry = AtomRegistry.make();
  registry.set(state.config, configWith({ constitutionTune: true }));
  registry.set(state.threads, threads);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <TuneWithAgent environmentId={ENV} threadId={TARGET} />
      </RegistryContext.Provider>,
    ),
  );
  return {
    container,
    button: () => container.querySelector("button"),
    tap: () => act(async () => container.querySelector("button")!.click()),
    set: <A,>(atom: Atom.Writable<A, A>, value: A) => act(async () => registry.set(atom, value)),
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
}

describe("TuneWithAgent", () => {
  it("starts a helper and opens it, one time for a double tap", async () => {
    using page = await setup();
    const reply = Promise.withResolvers<{ threadId: ThreadId }>();
    mocks.run.mockReturnValue(Effect.promise(() => reply.promise));
    expect(page.button()!.textContent).toBe("Tune with an agent");
    await page.tap();
    await page.tap();
    expect(mocks.run).toHaveBeenCalledOnce();
    expect(mocks.run.mock.calls[0]![1]).toEqual({
      environmentId: ENV,
      input: { threadId: TARGET, action: "tune" },
    });
    await act(async () => reply.resolve({ threadId: HELPER }));
    expect(mocks.open).toHaveBeenCalledExactlyOnceWith({ environmentId: ENV, threadId: HELPER });
  });

  it("says that a helper is open", async () => {
    using page = await setup([shell(TARGET), helper]);
    expect(page.button()!.textContent).toBe("Open the helper thread");
    await page.tap();
    expect(mocks.open).toHaveBeenCalledOnce();
  });

  it("does not read a helper of another computer", async () => {
    using page = await setup([
      shell(TARGET),
      { ...helper, environmentId: EnvironmentId.make("other") },
    ]);
    expect(page.button()!.textContent).toBe("Tune with an agent");
  });

  it("hides without the flag, the connection or the right, and on a helper", async () => {
    using page = await setup();
    await page.set(state.config, configWith({}));
    expect(page.button()).toBeNull();
    await page.set(state.config, null);
    expect(page.button()).toBeNull();
    await page.set(state.config, configWith({ constitutionTune: true }));
    await page.set(state.connected, false);
    expect(page.button()).toBeNull();
    await page.set(state.connected, true);
    await page.set(state.allowed, false);
    expect(page.button()).toBeNull();
    await page.set(state.allowed, true);
    expect(page.button()).not.toBeNull();
    await page.set(state.threads, [{ ...helper, id: TARGET }]);
    expect(page.button()).toBeNull();
  });

  it("is off on a closed thread and says why", async () => {
    using page = await setup([shell(TARGET, { settledOverride: "settled" })]);
    expect(page.button()!.disabled).toBe(true);
    expect(page.container.textContent).toContain("This thread is closed.");
  });

  it("shows the reason of a refusal, and what to do after a lost reply", async () => {
    using page = await setup();
    const reason = "This thread is closed. Open it again first.";
    mocks.run.mockReturnValue(
      Effect.fail(new ThreadConstitutionValidationError({ threadId: TARGET, reason })),
    );
    await page.tap();
    expect(mocks.alert).toHaveBeenLastCalledWith("Could not open the helper", reason);
    mocks.run.mockReturnValue(Effect.interrupt);
    await page.tap();
    expect(mocks.alert).toHaveBeenLastCalledWith(
      "Connection lost",
      "The helper can be there already. Tap the button again after the app reconnects.",
    );
    expect(mocks.open).not.toHaveBeenCalled();
    expect(page.button()!.disabled).toBe(false);
  });
});
