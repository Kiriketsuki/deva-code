#!/usr/bin/env bash
# Runs the Kotlin tests of the mobile modules, or only gets and builds what they need.
# Usage: kotlin-tests.sh modules|views [Downloads]
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
suffix=${2:-}
mobile=$root/apps/mobile
gradle=("$mobile/android/gradlew" --no-daemon --init-script "$root/.github/kotlin-tests.gradle")

# These view tests have their own Gradle project, without Expo.
if [ "$1" = views ]; then
  exec "${gradle[@]}" --project-dir "$mobile/modules/t3-review-diff/tests/android" "test$suffix"
fi

# The folders give the list, so a new module with tests needs no change here.
tasks=()
for tests in "$mobile"/modules/*/android/src/test; do
  module=${tests%/android/src/test}
  # Expo names a module by its package, or by its folder when it has no package.json.
  name=$(basename "$module")
  if [ -f "$module/package.json" ]; then
    name=$(jq -r '.name | sub("^@"; "") | gsub("\\W+"; "-")' "$module/package.json")
  fi
  tasks+=(":$name:testDebugUnitTest$suffix")
done
printf '%s\n' "${tasks[@]}"

# A test run goes on after a failed module. A download run stops, because the mirror is next.
[ -n "$suffix" ] || gradle+=(--continue)
exec "${gradle[@]}" --project-dir "$mobile/android" "${tasks[@]}" -PreactNativeArchitectures=x86_64
