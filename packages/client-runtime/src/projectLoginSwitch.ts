import {
  givesProjectLogin,
  isOutsideProviderDriver,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@deva/contracts";
import { type M, mSource, msg } from "gt-i18n";

export interface ProjectLoginSwitch {
  readonly title: string;
  readonly description: string;
  readonly given: boolean;
}

/** The switch that gives or withholds the GitHub login of the project, for web and mobile. */
export function projectLoginSwitch(
  instance: ProviderInstanceConfig | undefined,
  driver: ProviderDriverKind,
  resolve: M = mSource,
): ProjectLoginSwitch {
  return {
    title: resolve(msg("GitHub login of the project")),
    description: isOutsideProviderDriver(driver)
      ? resolve(
          msg(
            "Gives the agent the GitHub token of the login that you chose for the repository. The token leaves this machine if the agent prints it. A change ends the running sessions of this provider.",
          ),
        )
      : resolve(
          msg(
            "Gives the agent the GitHub token of the login that you chose for the repository. A change ends the running sessions of this provider.",
          ),
        ),
    given: givesProjectLogin(instance ?? { driver }),
  };
}

/** `instance` with the user's choice. A default instance with no entry gets one. */
export const withProjectLogin = (
  instance: ProviderInstanceConfig | undefined,
  driver: ProviderDriverKind,
  given: boolean,
): ProviderInstanceConfig => ({
  ...(instance ?? { driver }),
  projectLogin: given ? "given" : "withheld",
});
