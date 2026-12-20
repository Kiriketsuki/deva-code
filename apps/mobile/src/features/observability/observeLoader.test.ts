import { describe, expect, it, vi } from "vite-plus/test";

import { hasEasProjectId, resolveObserve, type ObserveClient } from "./observeLoader";

const fakeObserve: ObserveClient = {
  configure: vi.fn(),
  dispatchEvents: vi.fn(async () => {}),
  reportError: vi.fn(),
};

describe("resolveObserve", () => {
  it.each([undefined, null, "", "   ", {}, 42])(
    "never loads expo-observe without an EAS project ID (%o)",
    (projectId) => {
      const load = vi.fn(() => fakeObserve);
      expect(resolveObserve(projectId, load)).toBeNull();
      expect(load).not.toHaveBeenCalled();
    },
  );

  it("loads expo-observe when the build has an EAS project ID", () => {
    const load = vi.fn(() => fakeObserve);
    expect(resolveObserve("1f0c6c8e-0000-4000-8000-000000000000", load)).toBe(fakeObserve);
    expect(load).toHaveBeenCalledOnce();
  });

  it("turns crash reports off when expo-observe throws while it starts", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const startupError = new Error("Project ID is required to send observability metrics.");
    const load = vi.fn((): ObserveClient => {
      throw startupError;
    });
    expect(resolveObserve("project", load)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[observe]"), startupError);
    warn.mockRestore();
  });
});

describe("hasEasProjectId", () => {
  it("accepts only a non-blank string", () => {
    expect(hasEasProjectId("abc")).toBe(true);
    expect(hasEasProjectId(" ")).toBe(false);
    expect(hasEasProjectId(undefined)).toBe(false);
  });
});
