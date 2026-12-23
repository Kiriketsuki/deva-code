#!/usr/bin/env bash
# Gets the downloads of the Kotlin job that have no retry of their own, before a test starts.
# The step after it gets the Gradle dependencies.
# Usage: kotlin-test-downloads.sh <folder for the Robolectric runtimes>
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
runtimes=$1

again() {
  local delay=10
  until "$@"; do
    if ((delay > 80)); then return 1; fi
    echo "This failed: $*. The next attempt starts in $delay seconds." >&2
    sleep "$delay"
    delay=$((delay * 2))
  done
}

# Maven Central can refuse a runner for minutes, so each attempt also asks a mirror. The hashes in
# the list decide if a file is good. A source that sends almost nothing for 30 seconds has failed.
fetch_runtime() {
  local hash=$1 jar=$2 version repository
  version=${jar#android-all-instrumented-}
  version=${version%.jar}
  for repository in https://repo1.maven.org/maven2 https://maven-central.storage-download.googleapis.com/maven2; do
    if curl --fail --silent --show-error --connect-timeout 20 \
      --speed-limit 1000 --speed-time 30 --output "$jar" \
      "$repository/org/robolectric/android-all-instrumented/$version/$jar" &&
      echo "$hash  $jar" | sha512sum --check; then
      return 0
    fi
  done
  return 1
}

mkdir -p "$runtimes"
cd "$runtimes"
while read -r hash jar; do
  if [ -f "$jar" ] && echo "$hash  $jar" | sha512sum --check --status; then
    echo "From the cache: $jar"
  else
    again fetch_runtime "$hash" "$jar"
  fi
done <"$root/.github/robolectric-runtimes.sha512"

cd "$root/apps/mobile"
again ./android/gradlew --no-daemon --version
ndk=$(sed -nE 's/^ndkVersion = "(.+)"$/\1/p' node_modules/react-native/gradle/libs.versions.toml)
again "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --install "ndk;$ndk"
