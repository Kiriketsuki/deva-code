import { formatBytes } from "@deva/shared/formatBytes";
import { useAtomValue } from "@effect/atom-react";
import { msg, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { PillAction } from "../../components/ui/PillAction";
import { Progress } from "../../components/ui/Progress";
import { backgroundAlertsStatusAtom } from "../agent-awareness/BackgroundAlertsHost";
import { SettingsSection } from "../settings/components/SettingsSection";
import type { ReleaseUpdate, ReleaseUpdateStep } from "./release-update";
import { releaseUpdateAtom, releaseUpdater } from "./releaseUpdates";

const FAILURES: Readonly<Record<string, string>> = {
  network: msg("The download stopped. Check your connection."),
  storage: msg("There is not enough free space."),
  drafts: msg("The app could not save your unsaved drafts, so the update did not start."),
  cancelled: msg("The update was canceled."),
  blocked: msg("Android blocked the update."),
  refused: msg("Android refused the update."),
  unknown: msg("The update failed."),
};
const UNSAFE_FILE = msg("The file did not pass the safety check, so the app deleted it.");
const UNSAFE_REASONS = new Set([
  "address",
  "hash",
  "size",
  "unreadable",
  "package",
  "certificate",
  "version",
]);

function useStepText(release: ReleaseUpdate, step: ReleaseUpdateStep): string {
  const gt = useGT();
  const m = useMessages();
  switch (step.kind) {
    case "available":
      return formatBytes(release.size);
    case "downloading":
      return gt`Downloading ${{ percent: step.percent }}%`;
    case "verifying":
      return gt`Checking the file…`;
    case "waiting":
      return gt`Waiting for Android. Confirm the update there.`;
    case "ready":
      return gt`Ready to install`;
    case "permission":
      return {
        ask: gt`Android must allow this app to install apps. Turn it on, then come back.`,
        denied: gt`Android does not allow this app to install apps yet.`,
        "no-page": gt`In the Android settings, open Special app access and allow this app under Install unknown apps.`,
      }[step.note];
    case "failed":
      return UNSAFE_REASONS.has(step.reason)
        ? m(UNSAFE_FILE)
        : m(FAILURES[step.reason] ?? FAILURES.unknown!);
  }
}

function useStepAction(step: ReleaseUpdateStep): string | null {
  const gt = useGT();
  switch (step.kind) {
    case "available":
      return gt({ context: "verb, install an update" })`Update`;
    case "ready":
      return gt({ context: "verb, install an update" })`Install`;
    case "permission":
      return gt`Open Android settings`;
    case "failed":
      return gt`Try again`;
    case "downloading":
    case "waiting":
      return gt`Cancel`;
    case "verifying":
      return null;
  }
}

function ReleaseUpdateRow(props: {
  readonly release: ReleaseUpdate;
  readonly step: ReleaseUpdateStep;
}) {
  const { release, step } = props;
  const gt = useGT();
  const text = useStepText(release, step);
  const action = useStepAction(step);
  const alerts = useAtomValue(backgroundAlertsStatusAtom);
  const stops = step.kind === "downloading" || step.kind === "waiting";
  // The person chose the cancel, so it is no error.
  const failed = step.kind === "failed" && step.reason !== "cancelled";
  const beforeInstall =
    step.kind === "available" || step.kind === "ready" || step.kind === "permission";
  return (
    <View className="gap-3 px-4 py-3">
      <View className="flex-row gap-3">
        <View className="size-6 items-center justify-center">
          <SymbolView name="tray.and.arrow.down" size={24} tintColorClassName="accent-icon" />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <Text textRole="body">{gt`Update to ${{ version: release.version }}`}</Text>
          <Text
            textRole="footnote"
            // A screen reader would else say each percent. The bar below holds the value.
            accessibilityLiveRegion={step.kind === "downloading" ? "none" : "polite"}
            className={failed ? "text-danger-foreground" : "text-foreground-muted"}
          >
            {text}
          </Text>
          {beforeInstall && alerts === "running" ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`Background alerts stop until you open the app again.`}
            </Text>
          ) : null}
        </View>
      </View>
      {step.kind === "downloading" ? (
        <Progress label={gt`Download`} percent={step.percent} />
      ) : null}
      {action ? (
        <View className="flex-row justify-end">
          <PillAction
            label={action}
            primary={!stops}
            onPress={() => (stops ? releaseUpdater?.cancel() : void releaseUpdater?.update())}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Shows nothing without an update, so also nothing in a build that GitHub does not release. */
export function ReleaseUpdateSection() {
  const { release, step } = useAtomValue(releaseUpdateAtom);
  return release ? (
    <SettingsSection>
      <ReleaseUpdateRow release={release} step={step} />
    </SettingsSection>
  ) : null;
}

export function CheckForUpdatesRow() {
  const gt = useGT();
  const { check, step } = useAtomValue(releaseUpdateAtom);
  if (!releaseUpdater) return null;
  const results = {
    idle: undefined,
    checking: undefined,
    current: gt`Up to date`,
    network: gt`Could not reach GitHub. Check your connection.`,
    limited: gt`GitHub allows no more checks right now. Try again later.`,
    server: gt`GitHub did not answer the check. Try again later.`,
  };
  return (
    <ListActionRow
      icon="arrow.clockwise"
      label={gt`Check for updates`}
      description={results[check]}
      loading={check === "checking"}
      disabled={["downloading", "verifying", "waiting"].includes(step.kind)}
      onPress={() => void releaseUpdater?.check()}
    />
  );
}
