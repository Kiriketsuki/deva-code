import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { ServerSettings } from "@deva/contracts";
import { expect, it } from "vite-plus/test";

// Count patch keys, shorthand fields and setting paths. A read like settings.secretProviders
// alone does not count. Dedicated commands and controls outside Settings need explicit decisions.
function settingKeys(root: string) {
  const keys = new Set<string>();
  for (const file of NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file) || file.includes(".test.")) continue;
    const source = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
    for (const match of source.matchAll(/(?<=[{,])\s*(\w+)\s*(?=[:,}])|["'](\w+)["']/g)) {
      keys.add(match[1] ?? match[2]!);
    }
  }
  return Object.keys(ServerSettings.fields)
    .filter((key) => keys.has(key))
    .sort();
}

it("requires a decision for each difference between web and mobile settings", () => {
  const web = settingKeys(NodePath.resolve(__dirname, "../../../../web/src/components/settings"));
  const mobile = settingKeys(__dirname);
  expect(web.filter((key) => !mobile.includes(key))).toEqual([
    "defaultModelSelection",
    "disabledAgentMcpServers",
    "enableAgentBrowserAccess", // Web reset only.
    "fallbackModelSelection",
    "favorites",
    "observability",
    "pullRequestMergeMethod",
    "secretProviders", // Only web removes a source.
    "snoozePresets",
    "usageLimitSources",
  ]);
  expect(mobile.filter((key) => !web.includes(key))).toEqual(["projectScriptOverrides"]);
  // Also flag a new schema key if neither page names it directly.
  expect(
    Object.keys(ServerSettings.fields)
      .filter((key) => !web.includes(key) && !mobile.includes(key))
      .sort(),
  ).toEqual([
    "centralSkillRoots",
    "codexMcpToolApprovals",
    "defaultAppearance",
    "defaultAppearanceSetAt",
    "defaultSidebarRowLayout",
    "defaultSidebarRowLayoutSetAt",
    "defaultTheme",
    "defaultThemeSetAt",
    "dismissedMcpSignIns",
    "githubStarPromptDismissed",
    "hiddenThreadTags",
    "hideTaggedThreads",
    "humanPresenceAutoAwayMinutes",
    "humanPresenceMode",
    "needsYouGateEnabled",
    "pollProviderBalances",
    "previousWorktreesDirectories",
    "projectAgentBrowserAccessOverrides",
    "projectAutoPullOverrides",
    "projectSettingsFolded",
    "providerDisplayNamesMigrated",
    "providerFallbackChains",
    "providerModelPreferences",
    "quotaCrunchPolicy",
    "spendBudgets",
    "usageHistoryRetentionDays",
    "usageModelAliases",
    "usageModelFilter",
    "usagePriceOverrides",
  ]);
  // Losing both controls must not make the comparison pass.
  for (const key of [
    "textGenerationModelSelection",
    "textGenerators",
    "sourceControlWritingStyle",
    "sourceControlWriterModelSelection",
    "reviewGuideModelSelection",
    "reviewGuideInstructions",
    "reviewGuidesEnabled",
    "addProjectBaseDirectory",
    "mcpGatewayEnabled",
  ]) {
    expect(web).toContain(key);
    expect(mobile).toContain(key);
  }
});
