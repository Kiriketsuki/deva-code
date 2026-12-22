import defaultThemeVariables from "../../generated-uniwind-default-theme-variables.json";
import { CHRYSAKI } from "./chrysaki";
import type { MobileLook } from "./mobileLook";
import {
  DEFAULT_MOBILE_THEME_ID,
  flattenThemeColor,
  getMobileThemeVariables,
  themeColorWithAlpha,
  themeColorWithContrast,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeVariables,
} from "./mobileTheme";

const defaults = defaultThemeVariables as Readonly<
  Record<MobileThemeAppearance, MobileThemeVariables>
>;

const CARD_TEXT_ROLES = [
  "--color-foreground-secondary",
  "--color-foreground-muted",
  "--color-placeholder",
  "--color-primary-text",
] as const;

// Neutral fills drawn on a grouped card: a secondary button, its disabled state and an off switch.
const CARD_FILL_ROLES = [
  "--color-secondary",
  "--color-subtle-strong",
  "--color-switch-inactive-track",
] as const;

// A selected row in a sidebar sits on the drawer, so it must stay visible there with its labels.
function withVisibleSelection(variables: MobileThemeVariables): MobileThemeVariables {
  const selected = themeColorWithContrast(
    flattenThemeColor(variables["--color-thread-selected"], variables["--color-drawer"]),
    flattenThemeColor(variables["--color-drawer"], variables["--color-screen"]),
    1.2,
  );
  return {
    ...variables,
    "--color-thread-selected": selected,
    "--color-thread-selected-foreground": themeColorWithContrast(
      variables["--color-thread-selected-foreground"],
      selected,
    ),
    "--color-thread-selected-foreground-muted": themeColorWithContrast(
      variables["--color-thread-selected-foreground-muted"],
      selected,
    ),
  };
}

export function getMobileThemeRuntimeVariables(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  platform: string,
  look: MobileLook = "dispatch",
): MobileThemeVariables {
  const variables = platformThemeVariables(themeId, appearance, platform);
  return withVisibleSelection(
    themeId === DEFAULT_MOBILE_THEME_ID
      ? workspaceVariables(variables, appearance, look)
      : variables,
  );
}

function workspaceVariables(
  variables: MobileThemeVariables,
  appearance: MobileThemeAppearance,
  look: MobileLook,
): MobileThemeVariables {
  if (look === "dispatch") return variables;
  const dark = appearance === "dark";
  if (look === "proof") {
    const action = dark ? CHRYSAKI["swarm-amber"] : CHRYSAKI["warn-light"];
    const ink = dark ? CHRYSAKI["swarm-charcoal"] : CHRYSAKI["action-ink-light"];
    const tint = themeColorWithAlpha(action, dark ? 0.16 : 0.12);
    return {
      ...variables,
      "--color-header": dark ? CHRYSAKI["swarm-charcoal"] : CHRYSAKI["surface-light"],
      "--color-header-border": flattenThemeColor(tint, variables["--color-card"]),
      "--color-thread-selected": tint,
      "--color-user-bubble": flattenThemeColor(tint, variables["--color-card"]),
      "--color-focus": action,
      "--color-primary": action,
      "--color-primary-foreground": ink,
      "--color-primary-text": action,
      "--color-prominent-action": action,
      "--color-prominent-action-foreground": ink,
      "--color-md-link": action,
    };
  }
  const action = dark ? CHRYSAKI["nexus-pulse"] : CHRYSAKI["action-light"];
  const tint = dark ? CHRYSAKI.tint : CHRYSAKI["tint-light"];
  return {
    ...variables,
    "--color-header": dark ? CHRYSAKI["nexus-plate"] : tint,
    "--color-header-border": dark ? CHRYSAKI["nexus-core"] : CHRYSAKI["line-light"],
    "--color-thread-selected": tint,
    "--color-user-bubble": dark ? CHRYSAKI.soft : CHRYSAKI["soft-light"],
    "--color-focus": action,
    "--color-primary": action,
    "--color-primary-text": dark ? action : variables["--color-primary-text"],
    "--color-prominent-action": dark ? CHRYSAKI["nexus-core"] : action,
    "--color-prominent-action-foreground": variables["--color-primary-foreground"],
    "--color-md-link": action,
  };
}

function platformThemeVariables(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  platform: string,
): MobileThemeVariables {
  const usesDefaultPalette = themeId === DEFAULT_MOBILE_THEME_ID || themeId === "material-you";
  const variables = usesDefaultPalette
    ? defaults[appearance]
    : getMobileThemeVariables(themeId, appearance);
  const frame = themeColorWithAlpha(
    variables[usesDefaultPalette ? "--color-row-hover" : "--color-drawer"],
    1,
  );
  if (platform === "ios" && usesDefaultPalette && appearance === "light") {
    return {
      ...variables,
      "--color-header": frame,
      "--color-header-foreground": variables["--color-drawer-foreground"],
      "--color-drawer": frame,
      "--color-drawer-foreground-muted": variables["--color-foreground-muted"],
    };
  }
  if (platform !== "android") return variables;

  // Android paints the drawer as the page inside a lighter frame, so dark cards lift off both.
  const screen = variables["--color-screen"];
  const groupedCard =
    appearance === "dark"
      ? themeColorWithContrast(
          variables["--color-grouped-card"],
          [screen, flattenThemeColor(frame, screen)],
          1.2,
        )
      : variables["--color-grouped-card"];
  // The lifted dark card can land on its fills, so they lift with it and their labels follow.
  const cardFills =
    appearance === "dark"
      ? CARD_FILL_ROLES.map(
          (role) => [role, themeColorWithContrast(variables[role], groupedCard, 1.2)] as const,
        )
      : [];
  const textSurfaces = [groupedCard, ...cardFills.map(([, fill]) => fill)];
  const readableOnCard = (role: (typeof CARD_TEXT_ROLES)[number]) =>
    [
      role,
      themeColorWithContrast(
        variables[role],
        role === "--color-foreground-muted" ? textSurfaces : groupedCard,
      ),
    ] as const;
  return {
    ...variables,
    ...Object.fromEntries(CARD_TEXT_ROLES.map(readableOnCard)),
    ...Object.fromEntries(cardFills),
    "--color-header": frame,
    "--color-header-foreground": variables["--color-drawer-foreground"],
    "--color-drawer": screen,
    "--color-grouped-card": groupedCard,
  };
}
