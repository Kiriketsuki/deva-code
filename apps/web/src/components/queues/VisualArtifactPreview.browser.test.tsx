import { RegistryContext } from "@effect/atom-react";
import { PrimaryConnectionTarget, type PreparedConnection } from "@deva/client-runtime/connection";
import {
  EnvironmentId,
  ThreadId,
  type AssetResource,
  type AuthSessionState,
} from "@deva/contracts";
import { htmlRenderFileName } from "@deva/shared/htmlRender";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { assetEnvironment } from "~/state/assets";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { environmentSession } from "~/state/session";
import { act, render } from "../../../test/render";
import { VisualArtifactPreview } from "./VisualArtifactPreview";

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const AUTH_SESSION: AuthSessionState = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "t3_session",
  },
  scopes: ["orchestration:read", "orchestration:operate"],
};

function captureWorkerPools() {
  const pools = new Map<WorkerPoolManager, Promise<void>>();
  const initialize = WorkerPoolManager.prototype.initialize;
  const spy = vi.spyOn(WorkerPoolManager.prototype, "initialize").mockImplementation(function (
    this: WorkerPoolManager,
    ...args
  ) {
    const pending = initialize.apply(this, args);
    pools.set(this, pending);
    return pending;
  });
  return { pools, [Symbol.dispose]: () => spy.mockRestore() };
}

function createSeededVisualRegistry(input: {
  readonly environmentId: EnvironmentId;
  readonly resource?: AssetResource;
  readonly relativeUrl?: string;
}) {
  const target = new PrimaryConnectionTarget({
    environmentId: input.environmentId,
    label: "Visual test host",
    httpBaseUrl: "https://host.example.test",
    wsBaseUrl: "wss://host.example.test",
  });
  const prepared: PreparedConnection = {
    environmentId: input.environmentId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: "wss://host.example.test/ws",
    httpAuthorization: { _tag: "Bearer", token: "test-token" },
    target,
  };

  const mountedAtoms: Array<Atom.Atom<unknown>> = [];
  const seed = <A,>(atom: Atom.Atom<A>, value: A) => {
    mountedAtoms.push(atom);
    // Without this option the real atom runs on mount and replaces the seed.
    return Atom.initialValue(atom, value, { skipInitialRun: true });
  };

  const initialValues = [
    seed(primaryServerKeybindingsAtom, []),
    seed(
      environmentSession.sessionStateAtom(input.environmentId),
      AsyncResult.success(AUTH_SESSION),
    ),
    // The value atom derives from this one and has no effect to skip, so the seed goes here.
    seed(
      environmentSession.preparedConnectionAtom(input.environmentId),
      AsyncResult.success(Option.some(prepared)),
    ),
    ...(input.resource !== undefined && input.relativeUrl !== undefined
      ? [
          seed(
            assetEnvironment.createUrl({
              environmentId: input.environmentId,
              input: { resource: input.resource },
            }),
            AsyncResult.success({
              relativeUrl: input.relativeUrl,
              expiresAt: Number.POSITIVE_INFINITY,
            }),
          ),
        ]
      : []),
  ];

  const registry = AtomRegistry.make({ initialValues });
  for (const atom of mountedAtoms) registry.mount(atom);

  return {
    registry,
    [Symbol.dispose]() {
      registry.dispose();
    },
  };
}

describe("VisualArtifactPreview", () => {
  it("renders HTML artifacts in a sandboxed HtmlRenderFrame iframe without allow-same-origin", async () => {
    const envId = EnvironmentId.make("env-visual-html");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("thread-visual-html") };
    using harness = createSeededVisualRegistry({
      environmentId: envId,
      resource: {
        _tag: "attachment",
        attachmentId: "att-html-1",
        fileName: htmlRenderFileName("Layout comparison"),
        mimeType: "text/html",
        disposition: "inline",
      },
      relativeUrl: "/api/assets/signed-token-1/layout.html",
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <VisualArtifactPreview
          environmentId={envId}
          threadRef={threadRef}
          artifact={{
            kind: "html",
            attachmentId: "att-html-1",
            title: "Layout comparison",
            height: 280,
          }}
        />
      </RegistryContext>,
    );

    await vi.waitFor(() => {
      const iframe = screen.container.querySelector("iframe");
      expect(iframe).not.toBeNull();
      expect(iframe?.getAttribute("title")).toBe("Layout comparison");
      expect(iframe?.getAttribute("src")).toContain("/api/assets/signed-token-1/layout.html");

      const sandbox = (iframe?.getAttribute("sandbox") ?? "").split(/\s+/).filter(Boolean);
      expect(iframe?.getAttribute("sandbox")).toBe("");
      expect(iframe?.hasAttribute("inert")).toBe(true);
      expect(sandbox).not.toContain("allow-scripts");
      expect(sandbox).not.toContain("allow-forms");
      expect(sandbox).not.toContain("allow-same-origin");
      expect(sandbox).not.toContain("allow-top-navigation");
      expect(sandbox).not.toContain("allow-popups");
    });
  });

  it("renders image artifacts via AttachmentImage without inline SVG and expands via ZoomableImage", async () => {
    const envId = EnvironmentId.make("env-visual-image");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("thread-visual-image") };
    using harness = createSeededVisualRegistry({
      environmentId: envId,
      resource: {
        _tag: "attachment",
        attachmentId: "att-img-1",
        fileName: "Architecture diagram",
        mimeType: "image/svg+xml",
        disposition: "inline",
      },
      relativeUrl: TINY_PNG_DATA_URL,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <VisualArtifactPreview
          environmentId={envId}
          threadRef={threadRef}
          artifact={{
            kind: "image",
            attachmentId: "att-img-1",
            mimeType: "image/svg+xml",
            alt: "Architecture diagram",
            caption: "Proposed topology",
          }}
        />
      </RegistryContext>,
    );

    await vi.waitFor(() => {
      const img = screen.container.querySelector("img");
      expect(img).not.toBeNull();
      expect(img?.getAttribute("src")).toBe(TINY_PNG_DATA_URL);
      expect(img?.getAttribute("alt")).toBe("Architecture diagram");
    });
    expect(screen.container.querySelector("svg[data-artifact-inline]")).toBeNull();
    await expect.element(screen.getByText("Proposed topology")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Expand Architecture diagram" }));
    await expect
      .element(page.getByRole("region", { name: "Architecture diagram, zoomable image" }))
      .toBeVisible();
  });

  it("renders diff artifacts via StyledDiffCodeView inside Pierre shadow DOM", async () => {
    const envId = EnvironmentId.make("env-visual-diff");
    const threadRef = { environmentId: envId, threadId: ThreadId.make("thread-visual-diff") };
    using harness = createSeededVisualRegistry({ environmentId: envId });
    using captured = captureWorkerPools();

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <VisualArtifactPreview
          environmentId={envId}
          threadRef={threadRef}
          artifact={{
            kind: "diff",
            title: "Plan diff",
            filePath: "src/config.ts",
            diff: [
              "diff --git a/src/config.ts b/src/config.ts",
              "--- a/src/config.ts",
              "+++ b/src/config.ts",
              "@@ -1 +1 @@",
              "-const mode = 'legacy';",
              "+const mode = 'visual-first';",
              "",
            ].join("\n"),
          }}
        />
      </RegistryContext>,
    );

    await expect.element(screen.getByText("Plan diff")).toBeVisible();
    await vi.waitFor(() => {
      expect(captured.pools.size).toBeGreaterThan(0);
    });
    const pool = [...captured.pools.keys()][0]!;
    await act(async () => {
      await captured.pools.get(pool);
    });

    await vi.waitFor(() => {
      const diffHost = screen.container.querySelector("diffs-container");
      expect(diffHost).not.toBeNull();
      const shadowText = diffHost?.shadowRoot?.textContent ?? "";
      expect(shadowText).toContain("visual-first");
    });
  });
});
