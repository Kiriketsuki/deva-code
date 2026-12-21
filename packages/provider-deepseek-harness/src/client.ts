import { ProviderDriverKind } from "@deva/contracts";
import { defineProviderClient } from "@deva/provider-core/client";
import { DeepSeekHarnessSettings } from "./settings.ts";

export const deepSeekHarnessClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("deepseekHarness"),
  label: "DeepSeek Harness",
  settingsSchema: DeepSeekHarnessSettings,
  icon: {
    viewBox: "0 0 32 32",
    fill: { light: "#3659e3", dark: "#839aff" },
    paths: [
      {
        d: "M2 11C7 6 13 7 18 12L23 17Q26 15 26 12Q21 11 21 5Q25 5 27 8Q29 5 32 6Q32 11 29 12C28 21 23 26 15 26C8 26 3 20 2 11ZM7 13C8 19 13 23 20 21L14 15Q10 11 7 13ZM10 14a1.5 1.5 0 1 0 .01 0Z",
      },
    ],
  },
});
