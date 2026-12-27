import * as NodeFS from "node:fs";

import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () =>
    Object.fromEntries(
      Object.entries({
        APP_VARIANT: process.env.APP_VARIANT,
        EXPO_PUBLIC_HOSTED_APP_URL: process.env.EXPO_PUBLIC_HOSTED_APP_URL,
        EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY,
        EXPO_PUBLIC_CLERK_RELYING_PARTY: process.env.EXPO_PUBLIC_CLERK_RELYING_PARTY,
        DEVA_EAS_PROJECT_ID: process.env.DEVA_EAS_PROJECT_ID,
        DEVA_MOBILE_VERSION: process.env.DEVA_MOBILE_VERSION,
      }).filter(([, value]) => value !== undefined),
    ),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "dev.kiriketsuki.devacode"],
  ["production", "dev.kiriketsuki.devacode"],
])(
  "uses Deva Code identifiers for APP_VARIANT=%j without hardcoded upstream domains",
  async (value, identifier) => {
    const config = await loadConfig(value);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.ios?.associatedDomains).toBeUndefined();
    expect(config.android?.intentFilters).toBeUndefined();
    expect(
      appleAppSiteAssociation.applinks.details[0]?.appIDs.some((id) =>
        id.endsWith(`.${identifier}`),
      ),
    ).toBe(true);
    expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
  },
);

it("includes hosted app and Clerk domains only when explicitly configured", async () => {
  vi.stubEnv("EXPO_PUBLIC_HOSTED_APP_URL", "https://deva.example.com");
  vi.stubEnv("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_example");
  vi.stubEnv("EXPO_PUBLIC_CLERK_RELYING_PARTY", "clerk.deva.example.com");

  const config = await loadConfig("production");
  expect(config.ios?.associatedDomains).toEqual([
    "applinks:clerk.deva.example.com",
    "webcredentials:clerk.deva.example.com",
    "applinks:deva.example.com",
  ]);
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host: "deva.example.com", pathPrefix: "/threads/" },
  ]);
});

it.each([
  ["production", "0.45.0", true],
  ["production", undefined, false],
  ["preview", "0.45.0", false],
  ["development", "0.45.0", false],
])(
  "lets APP_VARIANT=%s with version %s install its own update: %s",
  async (variant, version, on) => {
    vi.stubEnv("DEVA_MOBILE_VERSION", version);
    const config = await loadConfig(variant);
    expect(config.extra?.githubUpdates === true).toBe(on);
    expect(config.android?.permissions ?? []).toEqual(
      on ? ["android.permission.REQUEST_INSTALL_PACKAGES"] : [],
    );
  },
);

it("trusts only system certificates for exactly the hosts that the update may open", async () => {
  vi.stubEnv("DEVA_MOBILE_VERSION", "0.45.0");
  const config = await loadConfig("production");
  const plugin = config.plugins?.find(
    (entry) => Array.isArray(entry) && entry[0]?.includes("withAndroidNetworkSecurityConfig"),
  );
  const client = NodeFS.readFileSync(
    new URL(
      "./modules/t3-app-update/android/src/main/java/expo/modules/t3appupdate/GitHubClient.kt",
      import.meta.url,
    ),
    "utf8",
  );
  const hosts = /GITHUB_HOSTS = setOf\(([^)]*)\)/.exec(client)?.[1]?.match(/[\w.-]+\.com/g);
  expect(hosts?.length).toBeGreaterThan(0);
  expect(plugin?.[1]).toEqual({ systemTrustHosts: hosts });
});

// expo-observe's Android module throws at startup without a project ID, which left a black screen (#78).
it.each(["development", "preview", "production"])(
  "always ships an EAS project ID for APP_VARIANT=%j",
  async (variant) => {
    const config = await loadConfig(variant);
    expect(config.extra?.eas?.projectId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  },
);

it("lets DEVA_EAS_PROJECT_ID replace the default EAS project ID", async () => {
  vi.stubEnv("DEVA_EAS_PROJECT_ID", " 11111111-2222-4333-8444-555555555555 ");
  const config = await loadConfig("production");
  expect(config.extra?.eas?.projectId).toBe("11111111-2222-4333-8444-555555555555");
});
