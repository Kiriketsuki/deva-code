import type { DecisionEngineSettings, DecisionRouteRepoVisibility } from "@deva/contracts";

export function privacyBlockReason(
  settings: DecisionEngineSettings,
  visibility: DecisionRouteRepoVisibility = "unknown",
) {
  if (settings.dekideProvider === "typesafe" || settings.dekidePaidTier || visibility === "public")
    return null;
  return (
    "Gemini Free Tier requires a public repository. Repository visibility is " + visibility + "."
  );
}
