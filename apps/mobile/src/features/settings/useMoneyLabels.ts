import type { EnvironmentId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";

import { useDestinationThreadShells, useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";

export function useMoneyLabels() {
  const gt = useGT();
  return {
    groups: {
      global: gt`Global`,
      owner: gt`Owner`,
      provider: gt`Provider`,
      thread: gt`Thread`,
      project: gt`Project`,
      model: gt`Model`,
      run: gt`Run`,
    },
    periods: {
      daily: gt`Daily`,
      weekly: gt`Weekly`,
      monthly: gt`Monthly`,
      session: gt`Server session`,
    },
  };
}

/** Titles for the IDs in a spend breakdown. An ID that this device does not know stays an ID. */
export function useMoneyNames(environmentId: EnvironmentId) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const projects = useProjects();
  const threads = useDestinationThreadShells();
  const providerNames = new Map<string, string>(
    config?.providers.map((entry) => [entry.instanceId, entry.displayName ?? entry.instanceId]),
  );
  const projectNames = new Map<string, string>(
    projects
      .filter((entry) => entry.environmentId === environmentId)
      .map((entry) => [entry.id, entry.title]),
  );
  const threadNames = new Map<string, string>(
    threads
      .filter((entry) => entry.environmentId === environmentId)
      .map((entry) => [entry.id, entry.title]),
  );
  return (group: string, id: string) => {
    const names =
      group === "provider"
        ? providerNames
        : group === "project"
          ? projectNames
          : group === "owner" || group === "thread"
            ? threadNames
            : null;
    return names?.get(id) ?? id;
  };
}
