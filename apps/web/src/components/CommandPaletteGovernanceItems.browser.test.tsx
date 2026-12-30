import "~/index.css";

import { DEFAULT_SERVER_SETTINGS, EnvironmentId } from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { environmentCatalog } from "../connection/catalog";
import { serverEnvironment } from "../state/server";
import { environmentSession } from "../state/session";
import { useCommandPaletteKillSwitchItem } from "./CommandPaletteGovernanceItems";

function Harness() {
  const item = useCommandPaletteKillSwitchItem();
  if (item === null) return null;
  return (
    <button type="button" onClick={() => void item.run()}>
      {item.title}
    </button>
  );
}

describe("useCommandPaletteKillSwitchItem", () => {
  it.each([
    { paused: false, label: "Pause main merges" },
    { paused: true, label: "Resume main merges" },
  ])("opens $label in Settings without changing the setting", async ({ paused, label }) => {
    const envId = EnvironmentId.make("env-office");
    const config = {
      settings: { ...DEFAULT_SERVER_SETTINGS, governanceMainAutoMergePaused: paused },
      environment: { serverVersion: "1.0.0" },
    };
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(
          environmentCatalog.catalogAtom,
          AsyncResult.success({
            isReady: true,
            entries: new Map([[envId, { target: { _tag: "PrimaryConnectionTarget" } } as never]]),
          }),
          { skipInitialRun: true },
        ),
        Atom.initialValue(
          serverEnvironment.configProjection({ environmentId: envId, input: {} }),
          AsyncResult.success({ source: "live", config, latestEvent: null } as never),
          { skipInitialRun: true },
        ),
        Atom.initialValue(
          environmentSession.initialConfigAtom(envId),
          AsyncResult.success(Option.some(config as never)),
          { skipInitialRun: true },
        ),
        Atom.initialValue(
          serverEnvironment.welcome({ environmentId: envId, input: {} }),
          AsyncResult.initial(),
          { skipInitialRun: true },
        ),
      ],
    });
    try {
      await using screen = await render(
        <RegistryContext.Provider value={registry}>
          <Harness />
        </RegistryContext.Provider>,
      );
      using navigateSpy = vi
        .spyOn(screen.router!, "navigate")
        .mockResolvedValue(undefined as never);

      const button = screen.getByRole("button", { name: label });
      await expect.element(button).toBeVisible();
      await userEvent.click(button);

      expect(navigateSpy).toHaveBeenCalledExactlyOnceWith({
        to: "/settings/threads",
        hash: "governance-kill-switch",
        search: { machine: envId },
        replace: false,
        hashScrollIntoView: false,
        state: { settingsTargetHighlight: true },
      });
    } finally {
      registry.dispose();
    }
  });
});
