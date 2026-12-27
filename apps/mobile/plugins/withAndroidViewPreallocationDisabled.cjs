const { withMainApplication } = require("expo/config-plugins");

// React Native 0.88 can keep the number of a preallocated view that no longer exists. The next
// remove then throws "Unable to find parentView for tag" and the whole app turns blank.
// react/react-native#60019 repairs this. Delete this plugin with the first React Native version
// that contains it.
const FLAG_IMPORTS = [
  "ReactNativeFeatureFlags",
  "ReactNativeFeatureFlagsOverrides_RNOSS_Canary_Android",
  "ReactNativeFeatureFlagsOverrides_RNOSS_Experimental_Android",
  "ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android",
  "ReactNativeFeatureFlagsProvider",
]
  .map((name) => `\nimport com.facebook.react.internal.featureflags.${name}`)
  .join("");

// The override replaces the provider that loadReactNative installed, so it starts from the same one.
const FLAG_METHOD = `
  // Added by withAndroidViewPreallocationDisabled.
  private fun disableViewPreallocation() {
    val releaseFlags: ReactNativeFeatureFlagsProvider =
      when (DefaultNewArchitectureEntryPoint.releaseLevel) {
        ReleaseLevel.EXPERIMENTAL -> ReactNativeFeatureFlagsOverrides_RNOSS_Experimental_Android()
        ReleaseLevel.CANARY -> ReactNativeFeatureFlagsOverrides_RNOSS_Canary_Android()
        ReleaseLevel.STABLE -> ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android()
      }
    val readTooEarly = ReactNativeFeatureFlags.dangerouslyForceOverride(
      object : ReactNativeFeatureFlagsProvider by releaseFlags {
        override fun disableViewPreallocationAndroid(): Boolean = true
      },
    )
    if (readTooEarly != null) {
      Log.w("MainApplication", "React Native read flags before the override: $readTooEarly")
    }
  }
`;

const LOAD_ANCHOR = "\n    loadReactNative(this)";
const FLAG_CALL = "\n    disableViewPreallocation()";

function insertAfter(contents, anchor, insertion) {
  const index = contents.indexOf(anchor);
  if (index === -1) {
    throw new Error(
      `withAndroidViewPreallocationDisabled: could not find "${anchor.trim()}" in MainApplication. The Expo template changed. Update the plugin anchors.`,
    );
  }
  const end = index + anchor.length;
  return contents.slice(0, end) + insertion + contents.slice(end);
}

module.exports = function withAndroidViewPreallocationDisabled(config) {
  return withMainApplication(config, (nextConfig) => {
    if (nextConfig.modResults.language !== "kt") {
      throw new Error("withAndroidViewPreallocationDisabled: MainApplication must be Kotlin.");
    }
    let contents = nextConfig.modResults.contents;
    if (contents.includes(FLAG_METHOD) && contents.includes(LOAD_ANCHOR + FLAG_CALL)) {
      return nextConfig;
    }
    if (contents.includes("disableViewPreallocation()")) {
      throw new Error(
        "withAndroidViewPreallocationDisabled: MainApplication has only a part of this plugin's code. Run expo prebuild with --clean.",
      );
    }
    contents = insertAfter(contents, "import android.app.Application", "\nimport android.util.Log");
    contents = insertAfter(
      contents,
      "import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint",
      FLAG_IMPORTS,
    );
    contents = insertAfter(
      contents,
      "class MainApplication : Application(), ReactApplication {\n",
      FLAG_METHOD,
    );
    contents = insertAfter(contents, LOAD_ANCHOR, FLAG_CALL);
    nextConfig.modResults.contents = contents;
    return nextConfig;
  });
};
