import type {
  DevaToolkitId,
  DevaToolkitVisibility,
  ProviderSuppressionSupport,
} from "@deva/contracts";
import { DEVA_TOOLKIT_META } from "@deva/client-runtime/state/role-draft";
import { msg, type Msg } from "gt-react-native";

export const TOOLKIT_VISIBILITY_LABELS: Readonly<Record<DevaToolkitVisibility, string | Msg>> = {
  eager: msg({ context: "toolkit startup visibility" })`Eager`,
  deferred: msg({ context: "toolkit startup visibility" })`Deferred`,
  hidden: msg({ context: "toolkit startup visibility" })`Hidden`,
};

export const SUPPRESSION_SUPPORT_LABELS: Readonly<
  Record<ProviderSuppressionSupport, string | Msg>
> = {
  enforced: msg({ context: "provider suppression support level" })`Enforced`,
  partial: msg({ context: "provider suppression support level" })`Partial`,
  advisory: msg({ context: "provider suppression support level" })`Advisory`,
};

export const DEVA_TOOLKIT_LABELS = Object.fromEntries(
  DEVA_TOOLKIT_META.map(({ id, label }) => [id, label]),
) as Readonly<Record<DevaToolkitId, string | Msg>>;
