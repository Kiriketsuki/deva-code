import {
  givesProjectLogin,
  isOutsideProviderDriver,
  type ProviderInstanceEnvironment,
  type ProviderProjectLogin,
  type ResolvedProviderInstanceEnvironment,
} from "@deva/contracts";

/** What an agent gets in place of a withheld GitHub token. A change restarts live agents. */
export const WITHHELD_LOGIN = "withheld-by-deva-code";

const LOGIN_VARIABLES = ["GH_TOKEN", "GITHUB_TOKEN"] as const;
type LoginVariable = (typeof LOGIN_VARIABLES)[number];
type LoginVariables = Readonly<Record<LoginVariable, string>>;

interface LoginInstance {
  readonly driver: string;
  readonly projectLogin?: ProviderProjectLogin | undefined;
  readonly environment?: ProviderInstanceEnvironment | undefined;
}

const everyLoginVariable = (value: string): LoginVariables => ({
  GH_TOKEN: value,
  GITHUB_TOKEN: value,
});

/** The login variable that `name` spells. Windows reads names without regard to case. */
const loginVariable = (name: string, platform: NodeJS.Platform): LoginVariable | undefined => {
  const canonical = platform === "win32" ? name.toUpperCase() : name;
  return LOGIN_VARIABLES.find((variable) => variable === canonical);
};

const ownValue = (instance: LoginInstance, name: LoginVariable, platform: NodeJS.Platform) =>
  instance.environment?.findLast((variable) => loginVariable(variable.name, platform) === name)
    ?.value;

/** For a tool that several instances share. No single switch decides there, and it needs no login. */
export const NO_LOGIN_VARIABLES = everyLoginVariable("");

// Both names always get a value, because a process that extends `process.env` would fill a missing
// one from the server. Beside an own token it is empty: `gh` reads `GH_TOKEN` first and ignores an
// empty one, while the fixed text would hide an own `GITHUB_TOKEN`.
/** What replaces the server's login for an instance, or undefined when it has the project login. */
export function withheldLogin(
  instance: LoginInstance,
  platform: NodeJS.Platform,
): LoginVariables | undefined {
  if (givesProjectLogin(instance)) return undefined;
  const hasOwn = LOGIN_VARIABLES.some((name) => ownValue(instance, name, platform) !== undefined);
  return hasOwn ? NO_LOGIN_VARIABLES : everyLoginVariable(WITHHELD_LOGIN);
}

/** Whether the variables of a runtime policy hold a login. */
export const holdsLogin = (variables: Readonly<Record<string, unknown>> | undefined): boolean =>
  LOGIN_VARIABLES.some((name) => variables !== undefined && Object.hasOwn(variables, name));

const withoutLogin = (environment: NodeJS.ProcessEnv, platform: NodeJS.Platform) =>
  Object.fromEntries(
    Object.entries(environment).filter(([name]) => loginVariable(name, platform) === undefined),
  );

/** The server environment that the processes of an instance start from. */
export function hostEnvironmentForInstance(
  instance: LoginInstance,
  hostEnvironment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const login = withheldLogin(instance, platform);
  return login === undefined
    ? hostEnvironment
    : { ...withoutLogin(hostEnvironment, platform), ...login };
}

/**
 * The variables a driver starts an instance with. A first-party driver can start from `process.env`
 * instead of the environment above, so its own variables carry the withheld login.
 */
export function launchVariablesForInstance(
  instance: LoginInstance,
  variables: ResolvedProviderInstanceEnvironment,
  platform: NodeJS.Platform,
): ResolvedProviderInstanceEnvironment {
  const login = withheldLogin(instance, platform);
  // An outside provider keeps its list as it is, because the key of a saved sign-in holds it.
  if (login === undefined || isOutsideProviderDriver(instance.driver)) return variables;
  return [
    // The own variables come later, so an own token replaces the empty value.
    ...LOGIN_VARIABLES.map((name) => ({ name, value: login[name], sensitive: false })),
    ...variables,
  ];
}

/**
 * The environment of an update command. The command can wait for minutes after its environment was
 * built, so the settings of the start decide, and a login of the server in it never stays.
 */
export function updateEnvironmentForInstance(
  instance: LoginInstance,
  environment: NodeJS.ProcessEnv,
  hostEnvironment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const login = withheldLogin(instance, platform);
  if (login === undefined) return environment;
  const settled = (name: LoginVariable) => {
    const own = ownValue(instance, name, platform);
    const built = Object.entries(environment).find(
      ([key]) => loginVariable(key, platform) === name,
    )?.[1];
    // A native updater gets none of the instance's variables, the own token included.
    if (own === undefined || built === undefined) return login[name];
    if (typeof own === "string") return own;
    // Only the built environment holds the value of a secret reference.
    return built === hostEnvironment[name] ? login[name] : built;
  };
  return {
    ...withoutLogin(environment, platform),
    GH_TOKEN: settled("GH_TOKEN"),
    GITHUB_TOKEN: settled("GITHUB_TOKEN"),
  };
}

/**
 * The lookup for `${NAME}` in a user's MCP server settings. An agent gets the expanded text, so a
 * login variable reads as the instance's own value or as the fixed text, never as the server's.
 */
export function environmentLookupForInstance(
  instance: LoginInstance,
  lookup: (name: string) => string | undefined,
  platform: NodeJS.Platform,
): (name: string) => string | undefined {
  const login = withheldLogin(instance, platform);
  if (login === undefined) return lookup;
  return (name) => {
    const variable = loginVariable(name, platform);
    if (variable === undefined) return lookup(name);
    const own = ownValue(instance, variable, platform);
    // An empty value reads as unset, so the server is left out instead of started without a login.
    return typeof own === "string" ? own : login[variable] || undefined;
  };
}
