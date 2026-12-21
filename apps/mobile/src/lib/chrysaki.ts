import type { ThemeAppearance, ThemeColors } from "@deva/shared/themePalettes";

export const CHRYSAKI_NAME = "Chrysaki";

// Match the desktop role names. The Nexus plate and Swarm evidence strip have fixed ink.
export const CHRYSAKI = {
  ground: "#161821",
  rail: "#0f1117",
  surface: "#1c1f2b",
  raised: "#252836",
  line: "#363a4f",
  "strong-line": "#62687e",
  ink: "#e0e2ea",
  sub: "#a0a4b8",
  // Match desktop. Dim labels need the same contrast as secondary text on raised dark surfaces.
  dim: "#a0a4b8",
  action: "#90b5ff",
  "action-ink": "#081937",
  tint: "#122858",
  soft: "#1e1040",
  ok: "#6bdcb4",
  warn: "#fbb13c",
  bad: "#ff918f",
  "ground-light": "#f0f1f5",
  "rail-light": "#e6e8ef",
  "surface-light": "#ffffff",
  "raised-light": "#dcdfe8",
  "line-light": "#cdd1dc",
  "strong-line-light": "#787e96",
  "ink-light": "#2a2d3a",
  "sub-light": "#4f5366",
  "dim-light": "#585c72",
  "action-light": "#225ec4",
  "action-ink-light": "#ffffff",
  "tint-light": "#deebff",
  "soft-light": "#eee8fb",
  "ok-light": "#096545",
  "warn-light": "#875006",
  "bad-light": "#a92b36",
  "nexus-plate": "#0c121d",
  "nexus-pulse": "#63d5ff",
  "nexus-core": "#82adff",
  "swarm-charcoal": "#151515",
  "swarm-amber": "#f6bc75",
} as const;

export const CHRYSAKI_CREATE = { background: "#14664e", foreground: "#ffffff" } as const;
export const CHRYSAKI_BORDER = {
  dispatch: "linear-gradient(to right, #1a8a6a, #1c3d7a, #583090)",
  atlas: `linear-gradient(to right, ${CHRYSAKI["nexus-pulse"]}, #1c3d7a, ${CHRYSAKI["nexus-core"]})`,
  proof: `linear-gradient(to right, ${CHRYSAKI["swarm-amber"]}, ${CHRYSAKI["strong-line"]}, ${CHRYSAKI["swarm-amber"]})`,
} as const;

function palette(appearance: ThemeAppearance): ThemeColors {
  const dark = appearance === "dark";
  const c = CHRYSAKI;
  const ground = dark ? c.ground : c["ground-light"];
  const rail = dark ? c.rail : c["rail-light"];
  const surface = dark ? c.surface : c["surface-light"];
  const raised = dark ? c.raised : c["raised-light"];
  const line = dark ? c.line : c["line-light"];
  const strongLine = dark ? c["strong-line"] : c["strong-line-light"];
  const ink = dark ? c.ink : c["ink-light"];
  const sub = dark ? c.sub : c["sub-light"];
  const dim = dark ? c.dim : c["dim-light"];
  const action = dark ? c.action : c["action-light"];
  const actionInk = dark ? c["action-ink"] : c["action-ink-light"];
  const tint = dark ? c.tint : c["tint-light"];
  const soft = dark ? c.soft : c["soft-light"];
  const ok = dark ? c.ok : c["ok-light"];
  const warn = dark ? c.warn : c["warn-light"];
  const bad = dark ? c.bad : c["bad-light"];

  return {
    canvas: ground,
    chrome: ground,
    toolbar: rail,
    toolbarForeground: ink,
    toolbarBorder: line,
    toolbarControl: surface,
    toolbarControlForeground: ink,
    toolbarControlHover: rail,
    surface,
    surfaceRaised: raised,
    surfaceOverlay: surface,
    text: ink,
    textMuted: sub,
    border: line,
    input: strongLine,
    focus: action,
    accent: action,
    accentForeground: actionInk,
    secondary: raised,
    secondaryForeground: ink,
    muted: rail,
    mutedForeground: dim,
    placeholder: dim,
    secondaryLabel: dim,
    iconMuted: sub,
    error: bad,
    errorForeground: bad,
    errorSurface: dark ? "#371e2a" : "#fce8eb",
    warning: warn,
    warningForeground: warn,
    warningSurface: dark ? "#372914" : "#fff1d4",
    update: ok,
    updateForeground: ok,
    updateSurface: dark ? "#11332c" : "#ddf5ed",
    accentSurface: soft,
    accentSurfaceForeground: ink,
    messageSurface: tint,
    messageForeground: ink,
    messageAction: action,
    messageActionForeground: actionInk,
    messageActionHover: tint,
    codeBackground: rail,
    codeForeground: ink,
    sidebar: rail,
    sidebarForeground: ink,
    sidebarMutedForeground: sub,
    sidebarControlSurface: surface,
    sidebarRowHover: surface,
    sidebarRowActive: soft,
    sidebarRowSelected: soft,
    sidebarBorder: line,
    terminalBackground: rail,
    terminalForeground: ink,
    terminalCursor: action,
    terminalSelection: tint,
    terminalScrollbar: line,
    terminalScrollbarHover: strongLine,
    searchMatchBackground: soft,
    searchMatchForeground: ink,
    searchMatchActiveBackground: c.warn,
    searchMatchActiveForeground: c["action-ink"],
  };
}

export const CHRYSAKI_PALETTES = { light: palette("light"), dark: palette("dark") } as const;
