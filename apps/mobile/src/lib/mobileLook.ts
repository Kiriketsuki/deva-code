export type MobileLook = "dispatch" | "atlas" | "proof";

export function isMobileLook(value: unknown): value is MobileLook {
  return value === "dispatch" || value === "atlas" || value === "proof";
}

export function resolveMobileLook(value: unknown): MobileLook {
  return isMobileLook(value) ? value : "dispatch";
}
