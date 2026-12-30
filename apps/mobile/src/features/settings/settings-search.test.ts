import { describe, expect, it } from "vite-plus/test";

import { filterSettingsSections } from "./settings-search";

const SECTIONS = [
  { rows: [{ id: "usage", label: "Usage" }] },
  {
    title: "Connections",
    rows: [
      { id: "account", label: "Deva Account" },
      { id: "SettingsEnvironments", label: "Environments" },
      { id: "pair", label: "Add environment" },
    ],
  },
  {
    title: "Interface",
    rows: [
      { id: "SettingsAppearance", label: "Appearance" },
      { id: "SettingsFollowUp", label: "Chat" },
      { id: "SettingsKeyboard", label: "Keyboard" },
    ],
  },
  {
    title: "Code",
    rows: [
      { id: "SettingsProjectOverview", label: "Projects" },
      { id: "SettingsStorage", label: "Storage" },
    ],
  },
  {
    title: "Server settings",
    rows: [
      { id: "SettingsProviderAccounts", label: "Provider accounts" },
      { id: "SettingsTemplates", label: "Constitutions" },
      { id: "SettingsEnvironmentSourceControl", label: "Source control & issues" },
    ],
  },
];

function visible(query: string) {
  return filterSettingsSections(SECTIONS, query).map((section) => [
    section.title ?? null,
    section.rows.map((row) => row.label),
  ]);
}

describe("filterSettingsSections", () => {
  it.each([
    {
      query: "",
      expected: SECTIONS.map((section) => [
        section.title ?? null,
        section.rows.map((row) => row.label),
      ]),
    },
    { query: "appear", expected: [["Interface", ["Appearance"]]] },
    { query: "connect my phone", expected: [["Connections", ["Add environment"]]] },
    { query: "QR code", expected: [["Connections", ["Add environment"]]] },
    { query: "pairing link", expected: [["Connections", ["Add environment"]]] },
    { query: "same Wi-Fi", expected: [["Connections", ["Add environment"]]] },
    { query: "tailscale", expected: [["Connections", ["Environments"]]] },
    { query: "dark mode", expected: [["Interface", ["Appearance"]]] },
    { query: "vibration", expected: [["Interface", ["Chat"]]] },
    { query: "haptics", expected: [["Interface", ["Chat"]]] },
    {
      query: "server settings",
      expected: [
        ["Server settings", ["Provider accounts", "Constitutions", "Source control & issues"]],
      ],
    },
    {
      query: "template",
      expected: [["Server settings", ["Constitutions", "Source control & issues"]]],
    },
    { query: "review guide", expected: [["Server settings", ["Source control & issues"]]] },
    { query: "text generators", expected: [["Server settings", ["Provider accounts"]]] },
    { query: "toolkits", expected: [["Server settings", ["Constitutions"]]] },
    ...[
      "allowlist",
      "role",
      "prompt",
      "permission",
      "constitution",
      "Role defaults",
      "Base role",
      "custom roles",
      "thread roles",
    ].map((query) => ({ query, expected: [["Server settings", ["Constitutions"]]] })),
  ])("$query", ({ query, expected }) => {
    expect(visible(query)).toEqual(expected);
  });

  it.each([
    "storage",
    "worktree",
    "folder",
    "drive",
    "disk",
    "clean up",
    "cleanup",
    "delete",
    "logs",
    "Delete settled worktrees",
    "browser artifacts",
  ])("finds Storage with %s", (query) => {
    expect(visible(query)).toContainEqual(["Code", expect.arrayContaining(["Storage"])]);
  });
});
