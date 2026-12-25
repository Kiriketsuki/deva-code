import { EnvironmentId } from "@deva/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs stubs for mobile environment, entity, and preference stores; the filter provider and hooks are real. */
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: [] }),
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [],
}));
vi.mock("../../state/project-grouping", () => ({
  useMobileProjectGroupingSettings: () => ({
    sidebarProjectGroupingMode: "repository" as const,
  }),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import {
  SettingsEnvironmentFilterProvider,
  useSelectSettingsEnvironment,
  useSettingsEnvironmentFilter,
} from "./settings-environment-filter";

const ENV_A = EnvironmentId.make("env-a");

function Probe(props: { readonly environmentId: EnvironmentId }) {
  const { selectedIds, selectEnvironment } = useSettingsEnvironmentFilter();
  const selectStandalone = useSelectSettingsEnvironment();
  return (
    <div>
      <span data-selected>{selectedIds === null ? "all" : [...selectedIds].join(",")}</span>
      <button type="button" data-pin onClick={() => selectEnvironment(props.environmentId)}>
        Pin
      </button>
      <button
        type="button"
        data-pin-standalone
        onClick={() => selectStandalone?.(props.environmentId)}
      >
        Pin standalone
      </button>
    </div>
  );
}

describe("SettingsEnvironmentFilterProvider", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const selectedText = () => container.querySelector("[data-selected]")?.textContent;

  it("clears a pinned machine when open flips to false and stays empty when open flips back to true", () => {
    act(() =>
      root.render(
        <SettingsEnvironmentFilterProvider open>
          <Probe environmentId={ENV_A} />
        </SettingsEnvironmentFilterProvider>,
      ),
    );
    expect(selectedText()).toBe("all");

    act(() => container.querySelector<HTMLButtonElement>("[data-pin]")!.click());
    expect(selectedText()).toBe(ENV_A);

    act(() =>
      root.render(
        <SettingsEnvironmentFilterProvider open={false}>
          <Probe environmentId={ENV_A} />
        </SettingsEnvironmentFilterProvider>,
      ),
    );
    expect(selectedText()).toBe("all");

    act(() =>
      root.render(
        <SettingsEnvironmentFilterProvider open>
          <Probe environmentId={ENV_A} />
        </SettingsEnvironmentFilterProvider>,
      ),
    );
    expect(selectedText()).toBe("all");
  });

  it("clears a selection set while open is false so standalone routes never leak a machine choice", () => {
    act(() =>
      root.render(
        <SettingsEnvironmentFilterProvider open={false}>
          <Probe environmentId={ENV_A} />
        </SettingsEnvironmentFilterProvider>,
      ),
    );
    expect(selectedText()).toBe("all");

    act(() => container.querySelector<HTMLButtonElement>("[data-pin-standalone]")!.click());
    expect(selectedText()).toBe("all");

    act(() =>
      root.render(
        <SettingsEnvironmentFilterProvider open>
          <Probe environmentId={ENV_A} />
        </SettingsEnvironmentFilterProvider>,
      ),
    );
    expect(selectedText()).toBe("all");
  });
});
