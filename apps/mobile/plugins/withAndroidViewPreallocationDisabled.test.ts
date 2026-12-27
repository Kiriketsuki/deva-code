import * as NodeModule from "node:module";

import { expect, it } from "vite-plus/test";

const plugin = NodeModule.createRequire(import.meta.url)(
  "./withAndroidViewPreallocationDisabled.cjs",
);

// The parts of the Expo 58 template that the plugin uses.
const TEMPLATE = `package com.sample

import android.app.Application

import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint

class MainApplication : Application(), ReactApplication {

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }
}
`;

async function apply(contents: string): Promise<string> {
  const config = plugin({ name: "Sample", slug: "sample" });
  const result = await config.mods.android.mainApplication({
    ...config,
    modRequest: {},
    modResults: { language: "kt", contents },
  });
  return result.modResults.contents;
}

it("turns view preallocation off directly after React Native loads its flags", async () => {
  const contents = await apply(TEMPLATE);

  expect(contents).toContain(
    "    loadReactNative(this)\n    disableViewPreallocation()\n    ApplicationLifecycleDispatcher",
  );
  expect(contents).toContain(
    `ReactNativeFeatureFlags.dangerouslyForceOverride(
      object : ReactNativeFeatureFlagsProvider by releaseFlags {
        override fun disableViewPreallocationAndroid(): Boolean = true`,
  );
});

it("changes MainApplication only once", async () => {
  const contents = await apply(TEMPLATE);

  expect(await apply(contents)).toBe(contents);
});

it.each([
  ["call", "\n    disableViewPreallocation()"],
  ["helper", "private fun disableViewPreallocation()"],
])("refuses a MainApplication without the %s", async (_part, code) => {
  const contents = (await apply(TEMPLATE)).replace(code, "");

  await expect(apply(contents)).rejects.toThrow("only a part of this plugin's code");
});

it.each([
  "import android.app.Application",
  "import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint",
  "class MainApplication : Application(), ReactApplication {",
  "loadReactNative(this)",
])("names the missing anchor %j", async (anchor) => {
  await expect(apply(TEMPLATE.replace(anchor, "changed"))).rejects.toThrow(anchor);
});
