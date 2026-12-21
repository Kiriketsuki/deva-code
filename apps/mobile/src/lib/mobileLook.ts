export const MOBILE_LOOK_NAMES = {
  dispatch: "Dispatch",
  atlas: "Atlas",
  proof: "Proof",
} as const;

export type MobileLook = keyof typeof MOBILE_LOOK_NAMES;

export function isMobileLook(value: unknown): value is MobileLook {
  return value === "dispatch" || value === "atlas" || value === "proof";
}

export function resolveMobileLook(value: unknown): MobileLook {
  return isMobileLook(value) ? value : "dispatch";
}
