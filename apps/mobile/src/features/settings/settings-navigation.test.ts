import { describe, expect, it } from "vite-plus/test";

import { settingsFilterActiveIn, settingsOpenIn } from "./settings-navigation";

describe("settingsFilterActiveIn", () => {
  it("stays active for Settings list, Settings pages, standalone Merge rules, and pages above Merge rules", () => {
    expect(settingsFilterActiveIn([{ name: "Home" }, { name: "Settings" }])).toBe(true);
    expect(
      settingsFilterActiveIn([
        { name: "Home" },
        { name: "Settings" },
        { name: "SettingsAppearance" },
      ]),
    ).toBe(true);
    expect(
      settingsFilterActiveIn([
        { name: "Home" },
        { name: "Thread" },
        { name: "SettingsGovernance" },
      ]),
    ).toBe(true);
    expect(
      settingsFilterActiveIn([
        { name: "Home" },
        { name: "Thread" },
        { name: "SettingsGovernance" },
        { name: "SettingsEnvironmentDetail" },
      ]),
    ).toBe(true);
  });

  it("stays inactive for standalone non-governance Settings pages and non-Settings routes on top", () => {
    expect(settingsFilterActiveIn([{ name: "Home" }, { name: "SettingsUsageAccount" }])).toBe(
      false,
    );
    expect(
      settingsFilterActiveIn([{ name: "Home" }, { name: "Settings" }, { name: "Thread" }]),
    ).toBe(false);
    expect(
      settingsFilterActiveIn([
        { name: "Home" },
        { name: "SettingsGovernance" },
        { name: "Thread" },
      ]),
    ).toBe(false);
    expect(
      settingsFilterActiveIn([
        { name: "Home" },
        { name: "SettingsGovernance" },
        { name: "SettingsLegal" },
      ]),
    ).toBe(false);
  });

  it("leaves settingsOpenIn false for standalone Merge rules", () => {
    expect(
      settingsOpenIn([{ name: "Home" }, { name: "Thread" }, { name: "SettingsGovernance" }]),
    ).toBe(false);
  });
});
