import {
  createMobileThemeVariables,
  DEFAULT_MOBILE_THEME_ID,
  getMobileThemeColors as sharedColors,
  getMobileThemePreviewColors as sharedPreview,
  getMobileThemeVariables as sharedVariables,
  MOBILE_THEME_OPTIONS as sharedOptions,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeVariables,
} from "@deva/shared/mobileTheme";
import type { MobileThemeId as PaletteId } from "@deva/shared/themePalettes";
// The theme generator imports this file directly in Node, which needs the .ts extension.
import { CHRYSAKI_CREATE, CHRYSAKI_NAME, CHRYSAKI_PALETTES } from "./chrysaki.ts";

export * from "@deva/shared/mobileTheme";

// Preserve the persisted default ID and the independent named and system palettes.
export const MOBILE_THEME_OPTIONS = sharedOptions.map((option) =>
  option.id === DEFAULT_MOBILE_THEME_ID ? { ...option, label: CHRYSAKI_NAME } : option,
);

export function getMobileThemeColors(themeId: PaletteId, appearance: MobileThemeAppearance) {
  return themeId === DEFAULT_MOBILE_THEME_ID
    ? CHRYSAKI_PALETTES[appearance]
    : sharedColors(themeId, appearance);
}

export function getMobileThemeVariables(
  themeId: PaletteId,
  appearance: MobileThemeAppearance,
  overrides: Partial<MobileThemeVariables> | null = null,
): MobileThemeVariables {
  if (themeId !== DEFAULT_MOBILE_THEME_ID) return sharedVariables(themeId, appearance, overrides);
  const colors = CHRYSAKI_PALETTES[appearance];
  return {
    ...createMobileThemeVariables(colors, appearance, colors.surface, [
      CHRYSAKI_CREATE.background,
      CHRYSAKI_CREATE.foreground,
    ]),
    ...overrides,
  };
}

export function getMobileThemePreviewColors(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
) {
  if (themeId !== DEFAULT_MOBILE_THEME_ID) return sharedPreview(themeId, appearance);
  const { canvas, messageAction } = CHRYSAKI_PALETTES[appearance];
  return { canvas, accent: CHRYSAKI_CREATE.background, messageAction };
}
