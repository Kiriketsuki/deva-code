import { assert, it } from "@effect/vitest";
import {
  WINDOWS_POLICY_GROUPS,
  WINDOWS_POLICY_LISTS,
  WINDOWS_POLICY_VALUES,
} from "@t3tools/shared/managedPolicyFile";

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
