import { RegistryProvider } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderThreadId,
  ThreadId,
  type AuthSessionState,
} from "@deva/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { McpSignInAction } from "./McpSignInAction";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_ID = ThreadId.make("thread-1");
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread-1");

function spyMcpSignInEnvironment() {
  const stack = new DisposableStack();
  const settingsAtom = Atom.make<typeof DEFAULT_SERVER_SETTINGS | null>({
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      linear: {
        enabled: true,
        transport: { type: "http", url: "https://tracker.example/mcp", headers: [] },
      },
    },
    dismissedMcpSignIns: [],
  });
  const sessionAtom = Atom.make(
    AsyncResult.success<AuthSessionState>({
      authenticated: true,
      scopes: [AuthSettingsWriteScope],
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
    }),
  ) as ReturnType<typeof environmentSession.sessionStateAtom>;

  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(settingsAtom));
  stack.use(vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(sessionAtom));
  stack.use(
    vi.spyOn(threadEnvironment.mcpSignInStart, "permissionAtom").mockReturnValue(Atom.make(true)),
  );
  stack.use(vi.spyOn(threadEnvironment, "mcpSignedInAtom").mockReturnValue(Atom.make(false)));

  return { [Symbol.dispose]: () => stack.dispose() };
}

it("includes the visible label in the opt-out button accessible name", async () => {
  using _env = spyMcpSignInEnvironment();
  await using screen = await render(
    <RegistryProvider>
      <McpSignInAction
        environmentId={ENV_ID}
        threadId={THREAD_ID}
        providerThreadId={PROVIDER_THREAD_ID}
        server="linear"
        noticeAt={1}
      />
    </RegistryProvider>,
  );

  const visibleNode = screen.getByText("Don't ask again", { exact: true });
  await expect.element(visibleNode).toBeVisible();
  const visibleLabel = visibleNode.element().textContent?.trim() ?? "";
  const button = visibleNode.element().closest("button")!;
  const accessibleName = button.getAttribute("aria-label") ?? "";
  expect(visibleLabel).toBe("Don't ask again");
  expect(accessibleName).toBe("Don't ask again for linear");
  expect(accessibleName).toContain(visibleLabel);
  await expect.element(screen.getByRole("button", { name: accessibleName })).toBeVisible();
});
