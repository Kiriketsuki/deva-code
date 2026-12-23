import { expect, it } from "vite-plus/test";

import { resolveHomeView } from "./home-view";

const base = {
  loaded: true,
  stored: undefined,
  look: "dispatch",
  hasGroups: true,
  shelfRequested: false,
} as const;

it("starts in Groups, and in Nexus for the Atlas look", () => {
  expect(resolveHomeView(base)).toBe("groups");
  expect(resolveHomeView({ ...base, look: "proof" })).toBe("groups");
  expect(resolveHomeView({ ...base, look: "atlas" })).toBe("nexus");
});

it("keeps the stored view in every look", () => {
  for (const look of ["dispatch", "atlas", "proof"] as const) {
    for (const stored of ["groups", "threads", "nexus"] as const) {
      expect(resolveHomeView({ ...base, look, stored })).toBe(stored);
    }
  }
});

it("shows the list while there is no group, and leaves Nexus as it is", () => {
  expect(resolveHomeView({ ...base, hasGroups: false })).toBe("threads");
  expect(resolveHomeView({ ...base, stored: "groups", hasGroups: false })).toBe("threads");
  expect(resolveHomeView({ ...base, stored: "nexus", hasGroups: false })).toBe("nexus");
});

it("names no view until the device has read the stored one", () => {
  expect(resolveHomeView({ ...base, loaded: false })).toBeNull();
  expect(resolveHomeView({ ...base, loaded: false, look: "atlas" })).toBeNull();
  expect(resolveHomeView({ ...base, loaded: false, hasGroups: false })).toBeNull();
});

it("shows the list for a shelf that a group screen asked for", () => {
  expect(resolveHomeView({ ...base, stored: "nexus", shelfRequested: true })).toBe("threads");
});
