import * as NodeModule from "node:module";
import { describe, expect, it, vi } from "vite-plus/test";

import type { NavigationState } from "@react-navigation/native";
import { APP_SCHEMES } from "./appSchemes";
import {
  APP_LINK_PREFIXES,
  consumeInitialAppURL,
  FILE_PATH_LINK_PARAM,
  findLinkedRoute,
  findStackRoute,
  restoreDraftLinkState,
  resolvePairingLinkPath,
  shouldHandleAppLink,
  updateLinkedRoute,
} from "./appLinking";

const { getStateFromPath } = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
)("@react-navigation/core") as {
  readonly getStateFromPath: typeof import("@react-navigation/native").getStateFromPath;
};

describe("shouldHandleAppLink", () => {
  it.each(["t3code://", "devacode://", "devacode-dev:/", "devacode-preview:"])(
    "ignores scheme-only URL %s",
    (url) => {
      expect(shouldHandleAppLink(url, true)).toBe(false);
    },
  );

  it.each([
    "t3code://threads/env-1/thread-1",
    "t3code://pair?pairingUrl=x",
    "devacode://pair?pairingUrl=x",
  ])("handles path-bearing URL %s", (url) => {
    expect(shouldHandleAppLink(url, true)).toBe(true);
  });

  it.each(["t3code://expo-sharing/anything"])("ignores lifecycle URL %s", (url) => {
    expect(shouldHandleAppLink(url, true)).toBe(false);
  });
});

describe("pairing app links", () => {
  it.each([
    ["production", "t3code", "devacode"],
    ["preview", "t3code-preview", "devacode-preview"],
    ["development", "t3code-dev", "devacode-dev"],
  ] as const)(
    "keeps generated %s links stable and accepts both prefixes",
    (variant, legacy, current) => {
      expect(APP_SCHEMES[variant]).toEqual([legacy, current]);
      expect(APP_LINK_PREFIXES).toEqual(expect.arrayContaining([`${legacy}://`, `${current}://`]));
    },
  );

  it.each(["pair", "/pair/"])(
    "opens the direct form without forwarding external parameters from %s",
    (path) => {
      const link = `${path}?pairingUrl=sample&autoConnect=1&routeFor=other&linked=another#token=test`;
      const state = getStateFromPath(resolvePairingLinkPath(link), {
        initialRouteName: "Home",
        screens: { Home: "", ConnectionsNew: "connections/new", NotFound: "*" },
      });
      expect(state?.routes).toEqual([
        { name: "Home" },
        {
          name: "ConnectionsNew",
          params: { mode: "direct", freshPairing: "1" },
          path: "connections/new?mode=direct&freshPairing=1",
        },
      ]);
    },
  );

  it.each([
    "pair/other?pairingUrl=x",
    "connections/new?autoConnect=1&pairingUrl=dev",
    "threads/env/pair",
  ])("preserves %s", (path) => {
    expect(resolvePairingLinkPath(path)).toBe(path);
  });
});

describe("consumeInitialAppURL", () => {
  it("clears a handled Android launch URL once consumed so a later reload does not reopen it", async () => {
    let activityUrl: string | null = "t3code://threads/env-1/settled-thread";
    const clearInitialURL = vi.fn();
    const consumeNativeLaunchIntent = vi.fn(async () => {
      if (activityUrl === null) return false;
      activityUrl = null;
      return true;
    });
    const read = () =>
      consumeInitialAppURL({
        getInitialURL: async () => activityUrl,
        clearInitialURL,
        consumeNativeLaunchIntent,
        cloudConfigured: true,
        isAndroid: true,
      });

    await expect(read()).resolves.toBe("t3code://threads/env-1/settled-thread");
    expect(clearInitialURL).toHaveBeenCalledTimes(1);
    expect(consumeNativeLaunchIntent).toHaveBeenCalledTimes(1);

    await expect(read()).resolves.toBeNull();
    expect(clearInitialURL).toHaveBeenCalledTimes(1);
    expect(consumeNativeLaunchIntent).toHaveBeenCalledTimes(1);
  });

  it("leaves non-Android, dev-client, and expo-sharing launch URLs untouched", async () => {
    const clearInitialURL = vi.fn();
    const consumeNativeLaunchIntent = vi.fn(async () => true);

    await expect(
      consumeInitialAppURL({
        getInitialURL: async () =>
          "t3code-dev://expo-development-client/?url=http%3A%2F%2F127.0.0.1",
        clearInitialURL,
        consumeNativeLaunchIntent,
        cloudConfigured: true,
        isAndroid: true,
      }),
    ).resolves.toBe("t3code-dev://expo-development-client/?url=http%3A%2F%2F127.0.0.1");

    await expect(
      consumeInitialAppURL({
        getInitialURL: async () => "t3code://expo-sharing/anything",
        clearInitialURL,
        consumeNativeLaunchIntent,
        cloudConfigured: true,
        isAndroid: true,
      }),
    ).resolves.toBe("t3code://expo-sharing/anything");

    await expect(
      consumeInitialAppURL({
        getInitialURL: async () => "t3code://threads/env-1/thread-1",
        clearInitialURL,
        consumeNativeLaunchIntent,
        cloudConfigured: true,
        isAndroid: false,
      }),
    ).resolves.toBe("t3code://threads/env-1/thread-1");

    expect(clearInitialURL).not.toHaveBeenCalled();
    expect(consumeNativeLaunchIntent).not.toHaveBeenCalled();
  });

  it("still returns a valid cold-start link when cleanup hooks throw", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const clearInitialURL = vi.fn(() => {
      throw new Error("clear failed");
    });
    const consumeNativeLaunchIntent = vi.fn(async () => {
      throw new Error("native consume failed");
    });

    try {
      await expect(
        consumeInitialAppURL({
          getInitialURL: async () => "t3code://threads/env-1/thread-1",
          clearInitialURL,
          consumeNativeLaunchIntent,
          cloudConfigured: true,
          isAndroid: true,
        }),
      ).resolves.toBe("t3code://threads/env-1/thread-1");

      expect(clearInitialURL).toHaveBeenCalledTimes(1);
      expect(consumeNativeLaunchIntent).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("file deep links", () => {
  const screens = {
    ThreadFiles: "threads/:environmentId/:threadId/files",
    ThreadFile: `threads/:environmentId/:threadId/files/${FILE_PATH_LINK_PARAM}`,
    NotFound: "*",
  };

  it.each(["packages/expo-development-client.ts"])("opens the file %s", (path) => {
    expect(getStateFromPath(`threads/env-1/thread-1/files/${path}`, { screens })?.routes).toEqual([
      expect.objectContaining({
        name: "ThreadFile",
        params: {
          environmentId: "env-1",
          threadId: "thread-1",
          path: decodeURIComponent(path),
        },
      }),
    ]);
  });
});

describe("cloud-only deep links", () => {
  it.each(["t3code://connect-onboarding"])("ignores %s without cloud config", (url) => {
    expect(shouldHandleAppLink(url, false)).toBe(false);
    expect(shouldHandleAppLink(url, true)).toBe(true);
  });

  it.each(["t3code://settings"])("still handles %s without cloud config", (url) => {
    expect(shouldHandleAppLink(url, false)).toBe(true);
  });
});

describe("draft deep links", () => {
  it("opens the old draft URL on the thread screen with its draft identity", () => {
    const draft = { projectId: "project-1", environmentId: "env-1", draftId: "draft-1" };
    expect(
      restoreDraftLinkState(
        { routes: [{ name: "Home" }, { name: "Thread", params: draft }] },
        "/new/draft?draftId=draft-1",
      ),
    ).toEqual({
      index: 1,
      routes: [{ name: "Home" }, { name: "Thread", params: { draft } }],
    });
  });

  it.each([["environment", "NewTaskEnvironment"]])(
    "restores a draft beneath its %s screen",
    (path, name) => {
      const params = { environmentId: "env-1", projectId: "project-1" };
      const target = { name, params };
      expect(
        restoreDraftLinkState({ routes: [{ name: "Home" }, target] }, `/new/draft/${path}`),
      ).toEqual({
        index: 2,
        routes: [{ name: "Home" }, { name: "Thread", params: { draft: params } }, target],
      });
    },
  );

  it.each(["/new/draft"])("drops the checkout a %s link names", (path) => {
    const project = { environmentId: "env-1", projectId: "project-1" };
    const linked = { ...project, branch: "other", worktreePath: "/elsewhere" };
    const name = path === "/new/draft" ? "Thread" : "NewTaskBranch";
    expect(restoreDraftLinkState({ routes: [{ name, params: linked }] }, path)?.routes[0]).toEqual({
      name: "Thread",
      params: { draft: project },
    });
  });

  it("leaves live-thread and project-selection links unchanged", () => {
    const state = { routes: [{ name: "Thread", params: { threadId: "thread-1" } }] };
    expect(restoreDraftLinkState(state, "/threads/env-1/thread-1")).toBe(state);
    expect(restoreDraftLinkState(state, "/new")).toBe(state);
    expect(restoreDraftLinkState(undefined, "/new/draft")).toBeUndefined();
  });
});

describe("nested link routes", () => {
  const settingsLink = {
    routes: [
      { name: "Home" },
      {
        name: "SettingsSheet",
        state: {
          routes: [
            { name: "Settings" },
            { name: "SettingsEnvironmentNew", params: { pairingUrl: "x", autoConnect: "1" } },
          ],
        },
      },
    ],
  };

  it("rewrites a nested route without touching the rest of the state", () => {
    const next = updateLinkedRoute(settingsLink, ["SettingsEnvironmentNew"], (route) => ({
      ...route,
      params: { pairingUrl: "x" },
    }));
    expect(findLinkedRoute(next, ["SettingsEnvironmentNew"])?.params).toEqual({ pairingUrl: "x" });
    expect(next?.routes[0]).toBe(settingsLink.routes[0]);
    expect(updateLinkedRoute(settingsLink, ["ConnectionsNew"], (route) => route)).toBe(
      settingsLink,
    );
  });
});

describe("findStackRoute", () => {
  const stack = (key: string, routes: NavigationState["routes"]) =>
    ({
      key,
      index: routes.length - 1,
      routeNames: routes.map((route) => route.name),
      routes,
      stale: false,
      type: "stack",
    }) as NavigationState;

  it("finds a nested screen with the navigator that holds it", () => {
    const root = stack("root", [
      { key: "home", name: "Home" },
      {
        key: "settings",
        name: "Settings",
        state: stack("settings-stack", [{ key: "new-task", name: "NewTaskProject" }]),
      },
    ]);
    expect(findStackRoute(root, "NewTaskProject")).toEqual({
      navigatorKey: "settings-stack",
      routeKey: "new-task",
      focused: true,
    });
  });
});
