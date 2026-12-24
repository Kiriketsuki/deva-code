import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";
import {
  BUILT_IN_THEMES,
  T3_CHAT_THEME,
  MOBILE_THEME_IDS,
  getThemeColorsForAppearance,
} from "@deva/shared/themePalettes";
import {
  readDefaultMobileThemeVariables,
  readGeneratedMobileThemeVariables,
} from "./mobileTheme.test-support";
import { CHRYSAKI_PALETTES } from "./chrysaki";
import { resolveMobileLook } from "./mobileLook";
import { getMobileThemeRuntimeVariables } from "./mobileThemeVariables";

import {
  createMobileThemeVariables,
  DEFAULT_MOBILE_THEME_ID,
  flattenThemeColor,
  getMobileThemePreviewColors,
  getMobileThemeVariables,
  MOBILE_THEME_OPTIONS,
  resolveMobileThemeIds,
  themeColorWithAlpha,
  themeColorWithContrast,
  themeColorToNativeColor,
  themeColorContrastRatio,
} from "./mobileTheme";

function relativeLuminance(hex: string): number {
  const channels = hex
    .slice(1)
    .match(/.{2}/g)!
    .map((channel) => Number.parseInt(channel, 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(first: string, second: string): number {
  const firstLuminance = relativeLuminance(first);
  const secondLuminance = relativeLuminance(second);
  return (
    (Math.max(firstLuminance, secondLuminance) + 0.05) /
    (Math.min(firstLuminance, secondLuminance) + 0.05)
  );
}

describe("mobile themes", () => {
  it("declares every runtime theme variable in the static stylesheet", () => {
    const generatedVariables = createMobileThemeVariables(T3_CHAT_THEME.colors, "light");
    expect(Object.keys(readDefaultMobileThemeVariables("light")).sort()).toEqual(
      Object.keys(generatedVariables).sort(),
    );
    expect(Object.keys(readDefaultMobileThemeVariables("dark")).sort()).toEqual(
      Object.keys(generatedVariables).sort(),
    );
  });

  it("uses Chrysaki for the saved default and both of its previews", () => {
    expect(MOBILE_THEME_OPTIONS.find(({ id }) => id === DEFAULT_MOBILE_THEME_ID)?.label).toBe(
      "Chrysaki",
    );
    for (const appearance of ["light", "dark"] as const) {
      const variables = readDefaultMobileThemeVariables(appearance);
      const preview = getMobileThemePreviewColors(DEFAULT_MOBILE_THEME_ID, appearance);
      expect(variables["--color-screen"]).toBe(appearance === "dark" ? "#161821" : "#f0f1f5");
      expect(variables["--color-prominent-action"]).toBe("#14664e");
      expect(variables["--color-prominent-action-foreground"]).toBe("#ffffff");
      expect(preview.canvas).toBe(variables["--color-screen"]);
      expect(preview.messageAction).toBe(variables["--color-primary"]);
    }
  });

  it.each(MOBILE_THEME_IDS)("uses palette roles for %s in both appearances", (themeId) => {
    for (const appearance of ["light", "dark"] as const) {
      const theme = BUILT_IN_THEMES.find((candidate) => candidate.id === themeId);
      const colors = theme
        ? getThemeColorsForAppearance(theme, appearance)!
        : CHRYSAKI_PALETTES[appearance];
      const variables =
        themeId === DEFAULT_MOBILE_THEME_ID
          ? readDefaultMobileThemeVariables(appearance)
          : getMobileThemeVariables(themeId, appearance);
      expect(variables["--color-screen"]).toBe(themeColorToNativeColor(colors.canvas));
      expect(variables["--color-thread-canvas"]).toBe(variables["--color-screen"]);
      expect(variables["--color-drawer"]).toBe(themeColorToNativeColor(colors.sidebar));
      expect(variables["--color-thread-hover"]).toBe(
        themeColorToNativeColor(colors.sidebarRowHover),
      );
      expect(variables["--color-card"]).toBe(themeColorToNativeColor(colors.surface));
      expect(variables["--color-composer-surface"]).toBe(
        themeColorWithAlpha(variables["--color-grouped-card"], appearance === "dark" ? 0.9 : 0.94),
      );
      expect(variables["--color-thread-selected"]).toBe(
        themeColorToNativeColor(colors.sidebarRowActive),
      );
      expect(variables["--color-thread-selected-foreground"]).toBe(
        themeColorToNativeColor(colors.sidebarForeground),
      );
      expect(variables["--color-primary"]).toBe(themeColorToNativeColor(colors.messageAction));
      expect(variables["--color-user-bubble"]).toBe(themeColorToNativeColor(colors.messageSurface));
      expect(
        contrastRatio(variables["--color-foreground"], variables["--color-screen"]),
      ).toBeGreaterThanOrEqual(4.5);
      for (const [foreground, surface] of [
        ["--color-drawer-foreground", "--color-drawer"],
        ["--color-drawer-foreground-muted", "--color-drawer"],
        ["--color-drawer-foreground", "--color-thread-hover"],
        ["--color-drawer-foreground-muted", "--color-thread-hover"],
        ["--color-thread-selected-foreground-muted", "--color-thread-selected"],
        ["--color-primary-foreground", "--color-primary"],
        ["--color-primary-text", "--color-screen"],
        ["--color-primary-text", "--color-card"],
        ["--color-primary-text", "--color-card-alt"],
        ["--color-primary-text", "--color-sheet-solid"],
        ["--color-foreground", "--color-sheet-solid"],
        ["--color-foreground-muted", "--color-sheet-solid"],
        ["--color-primary-text", "--color-grouped-card"],
        ["--color-foreground", "--color-grouped-card"],
        ["--color-foreground-muted", "--color-grouped-card"],
        ["--color-placeholder", "--color-grouped-card"],
        ["--color-secondary-foreground", "--color-secondary"],
        ["--color-user-bubble-foreground", "--color-user-bubble"],
        ["--color-warning-foreground", "--color-warning"],
        ["--color-danger-foreground", "--color-danger"],
        ["--color-md-body", "--color-screen"],
        ["--color-md-strong", "--color-screen"],
        ["--color-md-link", "--color-screen"],
        ["--color-md-code-text", "--color-md-code-bg"],
      ] as const) {
        expect(
          contrastRatio(variables[foreground], variables[surface]),
          `${appearance}: ${foreground} on ${surface}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(
        contrastRatio(
          variables["--color-thread-selected-foreground"],
          variables["--color-thread-selected"],
        ),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(MOBILE_THEME_IDS)("separates %s filled groups from their sheets", (themeId) => {
    for (const appearance of ["light", "dark"] as const) {
      const generated = readGeneratedMobileThemeVariables(
        themeId === DEFAULT_MOBILE_THEME_ID ? appearance : `${themeId}-${appearance}`,
      );
      expect(generated).toEqual(getMobileThemeVariables(themeId, appearance));
      for (const platform of ["ios", "android"]) {
        const variables = getMobileThemeRuntimeVariables(themeId, appearance, platform);
        const sheet = variables["--color-sheet-solid"];
        const group = variables["--color-grouped-card"];
        expect(
          contrastRatio(group, sheet),
          `${platform} ${appearance}: grouped surface on sheet`,
        ).toBeGreaterThanOrEqual(1.025);
        for (const role of [
          "--color-foreground",
          "--color-foreground-secondary",
          "--color-foreground-muted",
          "--color-placeholder",
          "--color-primary-text",
        ] as const) {
          expect(
            contrastRatio(variables[role], group),
            `${platform} ${appearance}: ${role} on grouped surface`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        if (platform === "android") {
          const header = flattenThemeColor(variables["--color-header"], sheet);
          for (const role of ["--color-header-foreground", "--color-foreground-muted"] as const) {
            expect(
              contrastRatio(variables[role], header),
              `${appearance}: ${role} on Android header`,
            ).toBeGreaterThanOrEqual(4.5);
          }
          if (appearance === "dark") {
            for (const surface of [variables["--color-screen"], header]) {
              expect(
                contrastRatio(group, surface),
                `dark grouped surface on Android ${surface}`,
              ).toBeGreaterThanOrEqual(1.2);
            }
          }
        }
        const selected = variables["--color-thread-selected"];
        expect(
          contrastRatio(selected, flattenThemeColor(variables["--color-drawer"], sheet)),
          `${platform} ${appearance}: selected row on drawer`,
        ).toBeGreaterThanOrEqual(1.2);
        for (const role of [
          "--color-thread-selected-foreground",
          "--color-thread-selected-foreground-muted",
        ] as const) {
          expect(
            contrastRatio(variables[role], selected),
            `${platform} ${appearance}: ${role} on selected row`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        expect(
          contrastRatio(variables["--color-foreground-muted"], variables["--color-secondary"]),
          `${platform} ${appearance}: muted label on secondary surface`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(MOBILE_THEME_IDS)("keeps %s control fills visible on Android dark cards", (themeId) => {
    for (const look of ["dispatch", "atlas", "proof"] as const) {
      const variables = getMobileThemeRuntimeVariables(themeId, "dark", "android", look);
      const card = variables["--color-grouped-card"];
      const secondary = variables["--color-secondary"];
      const label = variables["--color-secondary-foreground"];
      // Material draws a press as the label color at 10% over the fill.
      const pressed = flattenThemeColor(themeColorWithAlpha(label, 0.1), secondary);
      const disabled = variables["--color-subtle-strong"];
      const offTrack = variables["--color-switch-inactive-track"];
      for (const [name, fill] of Object.entries({ secondary, pressed, disabled, offTrack })) {
        expect(contrastRatio(fill, card), `${look}: ${name} on card`).toBeGreaterThanOrEqual(1.2);
      }
      for (const role of [
        "--color-foreground",
        "--color-foreground-secondary",
        "--color-foreground-muted",
        "--color-placeholder",
        "--color-primary-text",
        "--color-secondary-foreground",
      ] as const) {
        for (const [name, fill] of Object.entries({ secondary, disabled })) {
          expect(
            contrastRatio(variables[role], fill),
            `${look}: ${role} on ${name}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const fill of [secondary, pressed]) {
        expect(contrastRatio(label, fill), `${look}: label on ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(
        contrastRatio(variables["--color-primary"], secondary),
        `${look}: primary against secondary`,
      ).toBeGreaterThanOrEqual(1.2);
    }
  });

  it.each(MOBILE_THEME_IDS)("leaves %s fills and text alone outside Android dark", (themeId) => {
    const fills = [
      "--color-grouped-card",
      "--color-secondary",
      "--color-subtle-strong",
      "--color-switch-inactive-track",
    ] as const;
    const text = [
      "--color-foreground-secondary",
      "--color-foreground-muted",
      "--color-placeholder",
      "--color-primary-text",
    ] as const;
    for (const [platform, appearance] of [
      ["ios", "light"],
      ["ios", "dark"],
      ["android", "light"],
    ] as const) {
      const input = getMobileThemeVariables(themeId, appearance);
      const variables = getMobileThemeRuntimeVariables(themeId, appearance, platform);
      for (const role of fills) {
        expect(variables[role], `${platform} ${appearance} ${role}`).toBe(input[role]);
      }
      for (const role of text) {
        // Android already kept card text readable before the fills could lift.
        const expected =
          platform === "android"
            ? themeColorWithContrast(input[role], input["--color-grouped-card"])
            : input[role];
        expect(variables[role], `${platform} ${appearance} ${role}`).toBe(expected);
      }
    }
  });

  it.each(["atlas", "proof"] as const)(
    "keeps %s accents readable without replacing a custom palette",
    (look) => {
      for (const appearance of ["light", "dark"] as const) {
        for (const platform of ["ios", "android"]) {
          expect(getMobileThemeRuntimeVariables("iris", appearance, platform, look)).toEqual(
            getMobileThemeRuntimeVariables("iris", appearance, platform),
          );
          const variables = getMobileThemeRuntimeVariables(
            DEFAULT_MOBILE_THEME_ID,
            appearance,
            platform,
            look,
          );
          for (const [foreground, surface] of [
            ["--color-header-foreground", "--color-header"],
            ["--color-foreground-muted", "--color-header"],
            ["--color-prominent-action-foreground", "--color-prominent-action"],
            ["--color-primary-foreground", "--color-primary"],
            ["--color-primary-text", "--color-grouped-card"],
            ["--color-thread-selected-foreground-muted", "--color-thread-selected"],
            ["--color-user-bubble-foreground", "--color-user-bubble"],
            ["--color-md-link", "--color-screen"],
          ] as const) {
            expect(
              contrastRatio(variables[foreground], variables[surface]),
              `${platform} ${appearance} ${foreground} on ${surface}`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    },
  );

  it("keeps each text of a group tile readable, also pressed, when it takes the screen color", () => {
    const stylesheet = NodeFS.readFileSync(
      new URL("../../generated-uniwind-themes.css", import.meta.url),
      "utf8",
    );
    const unreadable: string[] = [];
    for (const themeId of MOBILE_THEME_IDS) {
      for (const appearance of ["light", "dark"] as const) {
        const theme = themeId === DEFAULT_MOBILE_THEME_ID ? appearance : `${themeId}-${appearance}`;
        const adaptive = (name: string) =>
          new RegExp(`@variant ${theme} \\{[\\s\\S]*?--color-adaptive-${name}: ([^;]+);`, "u")
            .exec(stylesheet)![1]!
            .replace(/([\d.]+)%/u, (_, percent: string) => String(Number(percent) / 100));
        for (const platform of ["ios", "android"]) {
          const variables = getMobileThemeRuntimeVariables(themeId, appearance, platform);
          const texts = {
            name: variables["--color-foreground"],
            count: variables["--color-foreground-muted"],
            "needs you": variables["--color-warning-foreground"],
            failed: variables["--color-danger-foreground"],
            working: adaptive("sky-700-400"),
            done: adaptive("emerald-700-300"),
          };
          for (const surface of ["--color-card", "--color-screen"] as const) {
            const background = flattenThemeColor(variables[surface], variables["--color-screen"]);
            for (const [text, color] of Object.entries(texts)) {
              const ratio = themeColorContrastRatio(themeColorToNativeColor(color), background);
              if (ratio < 4.5) {
                unreadable.push(`${platform} ${theme}: ${text} on ${surface} ${ratio.toFixed(2)}`);
              }
            }
          }
        }
      }
    }
    expect(unreadable).toEqual([]);
  });

  it("keeps every group card text readable across Dispatch, Atlas, Proof, and all themes", () => {
    const stylesheet = NodeFS.readFileSync(
      new URL("../../generated-uniwind-themes.css", import.meta.url),
      "utf8",
    );
    const unreadable: string[] = [];
    for (const look of ["dispatch", "atlas", "proof"] as const) {
      for (const themeId of MOBILE_THEME_IDS) {
        for (const appearance of ["light", "dark"] as const) {
          const theme =
            themeId === DEFAULT_MOBILE_THEME_ID ? appearance : `${themeId}-${appearance}`;
          const adaptive = (name: string) =>
            new RegExp(`@variant ${theme} \\{[\\s\\S]*?--color-adaptive-${name}: ([^;]+);`, "u")
              .exec(stylesheet)![1]!
              .replace(/([\d.]+)%/u, (_, percent: string) => String(Number(percent) / 100));
          for (const platform of ["ios", "android"]) {
            const variables = getMobileThemeRuntimeVariables(themeId, appearance, platform, look);
            const texts = {
              title: variables["--color-foreground"],
              muted: variables["--color-foreground-muted"],
              "needs a look": variables["--color-warning-foreground"],
              failed: variables["--color-danger-foreground"],
              working: adaptive("sky-700-400"),
              done: adaptive("emerald-700-300"),
            };
            for (const surface of ["--color-card", "--color-screen"] as const) {
              const background = flattenThemeColor(variables[surface], variables["--color-screen"]);
              for (const [text, color] of Object.entries(texts)) {
                const ratio = themeColorContrastRatio(themeColorToNativeColor(color), background);
                if (ratio < 4.5) {
                  unreadable.push(
                    `${look} ${platform} ${theme}: ${text} on ${surface} ${ratio.toFixed(2)}`,
                  );
                }
              }
            }
          }
        }
      }
    }
    expect(unreadable).toEqual([]);
  });

  it("keeps each text of a working thread row readable, and no louder than an idle row", () => {
    const stylesheet = NodeFS.readFileSync(
      new URL("../../generated-uniwind-themes.css", import.meta.url),
      "utf8",
    );
    for (const themeId of MOBILE_THEME_IDS) {
      for (const appearance of ["light", "dark"] as const) {
        const theme = themeId === DEFAULT_MOBILE_THEME_ID ? appearance : `${themeId}-${appearance}`;
        const status = new RegExp(
          `@variant ${theme} \\{[\\s\\S]*?--color-adaptive-sky-700-400: ([^;]+);`,
          "u",
        )
          .exec(stylesheet)![1]!
          // The palette parser reads the lightness as a fraction.
          .replace(/([\d.]+)%/u, (_, percent: string) => String(Number(percent) / 100));
        for (const platform of ["ios", "android"]) {
          const variables = getMobileThemeRuntimeVariables(themeId, appearance, platform);
          const on = (
            color: string,
            surface: "--color-screen" | "--color-thread-hover" | "--color-row-hover",
          ) =>
            themeColorContrastRatio(
              themeColorToNativeColor(color),
              flattenThemeColor(variables[surface], variables["--color-screen"]),
            );
          const busy = on(variables["--color-foreground-busy"], "--color-screen");
          expect(busy, `${theme}: title and line two`).toBeGreaterThanOrEqual(4.5);
          expect(busy, `${theme}: quieter than an idle title`).toBeLessThan(
            on(variables["--color-foreground-muted"], "--color-screen"),
          );
          if (themeId === DEFAULT_MOBILE_THEME_ID) {
            for (const color of [variables["--color-foreground-busy"], status]) {
              expect(on(color, "--color-row-hover"), `${theme}: hover`).toBeGreaterThanOrEqual(4.5);
            }
          }
          expect(on(status, "--color-screen"), `${theme}: status`).toBeGreaterThanOrEqual(4.5);
          expect(
            on(variables["--color-foreground"], "--color-thread-hover"),
            `${theme}: multi-selected`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("restores a look independently of migrated light and dark palettes", () => {
    expect(resolveMobileLook(undefined)).toBe("dispatch");
    expect(resolveMobileLook("grove")).toBe("dispatch");
    expect(resolveMobileLook("atlas")).toBe("atlas");
    expect(resolveMobileLook("proof")).toBe("proof");
    expect(resolveMobileThemeIds({ themeId: "grove" })).toEqual({
      light: "grove",
      dark: "grove",
    });
    expect(
      resolveMobileThemeIds({ themeId: "grove", lightThemeId: "iris", darkThemeId: "ocean" }),
    ).toEqual({ light: "iris", dark: "ocean" });
    expect(resolveMobileThemeIds({ themeId: "grove", lightThemeId: "missing" })).toEqual({
      light: DEFAULT_MOBILE_THEME_ID,
      dark: "grove",
    });
  });
});
