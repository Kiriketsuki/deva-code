import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native views and navigation. */
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/FloatingActionButton", () => ({ FloatingActionButton: () => null }));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: ({ title }: { title: string }) => <h2>{title}</h2>,
}));
vi.mock("../queues/useOpenQueues", () => ({ useOpenQueues: () => vi.fn() }));
vi.mock("../queues/QueueControls", () => ({ QueueControls: () => <nav>controls</nav> }));

/* oxlint-enable deva/no-mock-soup-in-tests */
import { HomeEmpty } from "./HomeEmpty";

const draw = (props: { hasConnections: boolean; showsQueueControls: boolean }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <HomeEmpty
        {...props}
        state={{ title: "No threads yet", detail: "", loading: false, showsAddEnvironment: false }}
        insets={{ top: 0, bottom: 0, left: 0, right: 0 }}
        onAddConnection={vi.fn()}
      />,
    ),
  );
  const text = container.textContent;
  act(() => root.unmount());
  vi.unstubAllGlobals();
  return text;
};

it("shows the queue controls on an empty iOS Home", () => {
  const paired = { hasConnections: true, showsQueueControls: true };
  expect(draw(paired)).toBe("controlsNo threads yet");
  expect(draw({ ...paired, hasConnections: false })).toBe("No threads yet");
  expect(draw({ ...paired, showsQueueControls: false })).toBe("No threads yet");
});
