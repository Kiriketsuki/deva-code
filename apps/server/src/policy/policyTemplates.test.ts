import { assert, it } from "@effect/vitest";
import {
  WINDOWS_POLICY_GROUPS,
  WINDOWS_POLICY_LISTS,
  WINDOWS_POLICY_VALUES,
} from "@deva/shared/managedPolicyFile";

import { macosProfile, windowsAdml, windowsAdmx } from "./policyTemplates.ts";

it("gives every registry value the Windows reader accepts a Group Policy control", () => {
  const admx = windowsAdmx();
  assert.include(admx, 'prefix="devacode" namespace="Kiriketsuki.Policies.DevaCode"');
  for (const name of Object.keys(WINDOWS_POLICY_VALUES)) {
    assert.include(admx, `valueName="${name}"`);
  }
  for (const key of Object.keys(WINDOWS_POLICY_LISTS)) {
    assert.include(admx, `key="SOFTWARE\\Policies\\Kiriketsuki\\DevaCode\\${key}"`);
  }
  for (const name of Object.keys(WINDOWS_POLICY_GROUPS)) {
    assert.include(admx, `valueName="${name}"`);
  }
  const adml = windowsAdml();
  assert.include(adml, "<displayName>Deva Code</displayName>");
  assert.include(adml, "<description>Policies for Deva Code</description>");
  const profile = macosProfile(
    { schemaVersion: 1, organization: "Example Corp" },
    { profile: "p-1", payload: "p-2" },
  );
  assert.equal(profile._tag, "Valid");
  if (profile._tag === "Valid") {
    assert.include(profile.profile, "<string>dev.kiriketsuki.devacode</string>");
    assert.include(profile.profile, "<string>dev.kiriketsuki.devacode.policy</string>");
    assert.include(profile.profile, "<string>dev.kiriketsuki.devacode.policy.p-2</string>");
    assert.include(profile.profile, "<string>Deva Code policy</string>");
  }
});

// Shipped Group Policy registry keys: renaming or removing one breaks deployed GPOs.
it("keeps shipped Windows Group Policy registry names intact", () => {
  assert.includeMembers(Object.keys(WINDOWS_POLICY_VALUES), [
    "Organization",
    "SupportUrl",
    "Settings",
    "MaxRuntimeMode",
    "Connect",
    "WebhookTasks",
    "Telemetry",
    "BrowserCookieImport",
    "PreviewTunnel",
    "WorktreeLayoutCommands",
    "LinkedEnvironments",
    "ProviderInstances",
    "UpdatesMode",
    "UpdatesFeedUrl",
    "AllowNightly",
  ]);
  assert.includeMembers(Object.keys(WINDOWS_POLICY_LISTS), ["Clients", "AllowedDrivers"]);
  assert.includeMembers(Object.keys(WINDOWS_POLICY_GROUPS), [
    "Clients",
    "AllowedDrivers",
    "Updates",
  ]);
});
