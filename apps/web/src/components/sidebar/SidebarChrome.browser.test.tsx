import type { DesktopUpdateState } from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { useThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { environmentSummaries } from "../../state/presentation";
import { render, stubGlobal } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";

const UPDATE: DesktopUpdateState = {
  enabled: true,
  status: "available",
  channel: "nightly",
  currentVersion: "0.0.50-nightly.1",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  availableVersion: "0.0.50-nightly.2",
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

describe("SidebarChromeFooter", () => {
  it("keeps every footer control inside a 13rem sidebar with the update pill and undo shown", async () => {
    using stack = new DisposableStack();
    stack.use(
      stubGlobal("desktopBridge", {
        onUpdateState: () => () => {},
        getUpdateState: async () => UPDATE,
      }),
    );
    const registry = AtomRegistry.make({
      initialValues: [
        [environmentSummaries.pullRequestsSupportedAtom, true],
        [environmentSummaries.issuesSupportedAtom, true],
      ],
    });
    stack.defer(() => registry.dispose());
    await using screen = await render(
      <RegistryContext value={registry}>
        <SidebarProvider>
          <div data-testid="sidebar-edge" className="w-[13rem]">
            <SidebarChromeFooter isElectron={false} />
          </div>
        </SidebarProvider>
      </RegistryContext>,
    );
    useThreadUndoNotice.setState({ notice: { action: "Settled", count: 2, undo: async () => {} } });
    await expect.element(screen.getByRole("button", { name: /update/i })).toBeVisible();
    await expect.element(screen.getByText("Settled 2,")).toBeVisible();

    const edge = screen.getByTestId("sidebar-edge").element().getBoundingClientRect();
    const controls = [...screen.container.querySelectorAll("button")];
    for (const name of [
      "Settings",
      "Pull requests",
      "Issues",
      "Usage",
      "Coordinator queues",
      "Waiting For",
      "Memory mindmap",
    ]) {
      await expect.element(screen.getByRole("button", { name, exact: true })).toBeVisible();
    }
    expect(controls.length).toBeGreaterThanOrEqual(9);
    for (const control of controls) {
      const rect = control.getBoundingClientRect();
      const name = control.getAttribute("aria-label") ?? control.textContent ?? "";
      expect(name.trim(), control.outerHTML).not.toBe("");
      expect(rect.left, name).toBeGreaterThanOrEqual(edge.left - 0.5);
      expect(rect.right, name).toBeLessThanOrEqual(edge.right + 0.5);
      expect(rect.width, name).toBeGreaterThanOrEqual(16);
    }
    useThreadUndoNotice.setState({ notice: null });
  });

  it("keeps the footer on one row at the default 16rem width with the update pill shown", async () => {
    using stack = new DisposableStack();
    stack.use(
      stubGlobal("desktopBridge", {
        onUpdateState: () => () => {},
        getUpdateState: async () => UPDATE,
      }),
    );
    const registry = AtomRegistry.make({
      initialValues: [
        [environmentSummaries.pullRequestsSupportedAtom, true],
        [environmentSummaries.issuesSupportedAtom, true],
      ],
    });
    stack.defer(() => registry.dispose());
    await using screen = await render(
      <RegistryContext value={registry}>
        <SidebarProvider>
          <div className="w-[16rem]">
            <SidebarChromeFooter isElectron={false} />
          </div>
        </SidebarProvider>
      </RegistryContext>,
    );
    await expect.element(screen.getByRole("button", { name: /update/i })).toBeVisible();
    const tops = new Set(
      [...screen.container.querySelectorAll("button")].map((control) =>
        Math.round(control.getBoundingClientRect().top),
      ),
    );
    expect([...tops]).toHaveLength(1);
  });
});
