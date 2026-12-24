import {
  givesProjectLogin,
  isOutsideProviderDriver,
  type ProviderInstanceEnvironment,
  type ProviderProjectLogin,
  type ResolvedProviderInstanceEnvironment,
} from "@deva/contracts";

/** What an agent gets in place of a withheld GitHub token. A change restarts live agents. */
const WITHHELD_LOGIN = "withheld-by-deva-code";

const LOGIN_VARIABLES = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

interface LoginInstance {
  readonly driver: string;
  readonly projectLogin?: ProviderProjectLogin | undefined;
  readonly environment?: ProviderInstanceEnvironment | undefined;
}

interface WithheldLogin {
  readonly set: Readonly<Record<string, string>>;
  readonly unset: ReadonlyArray<string>;
}

// Windows reads variable names without regard to case.
const canonicalName = (name: string, platform: NodeJS.Platform): string =>
  platform === "win32" ? name.toUpperCase() : name;

const isLoginVariable = (name: string, platform: NodeJS.Platform): boolean =>
  LOGIN_VARIABLES.some((variable) => variable === canonicalName(name, platform));

/**
 * The login variables of an instance without the project login, or undefined for one that has it.
 * With an own token on the instance the other name stays unset, because `gh` reads `GH_TOKEN` first
 * and the fixed text would then hide an own `GITHUB_TOKEN`.
 */
export function withheldLogin(
  instance: LoginInstance,
  platform: NodeJS.Platform,
): WithheldLogin | undefined {
  if (givesProjectLogin(instance)) return undefined;
  const own = new Set(
    (instance.environment ?? [])
      .map((variable) => canonicalName(variable.name, platform))
      .filter((name) => isLoginVariable(name, platform)),
  );
  return own.size === 0
    ? { set: Object.fromEntries(LOGIN_VARIABLES.map((name) => [name, WITHHELD_LOGIN])), unset: [] }
    : { set: {}, unset: LOGIN_VARIABLES.filter((name) => !own.has(name)) };
}

/** Whether the variables of a runtime policy hold a login. */
export const holdsLogin = (variables: Readonly<Record<string, unknown>> | undefined): boolean =>
  LOGIN_VARIABLES.some((name) => variables !== undefined && Object.hasOwn(variables, name));

/** The server environment that the processes of an instance start from. */
export function hostEnvironmentForInstance(
  instance: LoginInstance,
  hostEnvironment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const login = withheldLogin(instance, platform);
  if (login === undefined) return hostEnvironment;
  return {
    ...Object.fromEntries(
      Object.entries(hostEnvironment).filter(([name]) => !isLoginVariable(name, platform)),
    ),
    ...login.set,
  };
}

/**
 * What replaces the server's login in a process that also inherits `process.env`. `variables` are
 * the ones that process gets from the instance: an own token missing there, such as an unread
 * secret reference, must not let the server's value through. `gh` ignores an empty variable.
 */
export function withheldLoginVariables(
  instance: LoginInstance,
  variables: ReadonlyArray<{ readonly name: string }>,
  platform: NodeJS.Platform,
): Readonly<Record<string, string>> {
  const login = withheldLogin(instance, platform);
  if (login === undefined) return {};
  const present = new Set(variables.map(({ name }) => canonicalName(name, platform)));
  return Object.fromEntries(
    LOGIN_VARIABLES.filter((name) => !present.has(name)).map((name) => [
      name,
      login.set[name] ?? "",
    ]),
  );
}

/** For a tool that several instances share. No single switch decides there, and it needs no login. */
export const NO_LOGIN_VARIABLES: Readonly<Record<string, string>> = Object.fromEntries(
  LOGIN_VARIABLES.map((name) => [name, ""]),
);

/**
 * The variables a driver starts an instance with. A first-party driver can start from `process.env`
 * instead of the environment above, so its own variables carry the withheld login.
 */
export function launchVariablesForInstance(
  instance: LoginInstance,
  variables: ResolvedProviderInstanceEnvironment,
  platform: NodeJS.Platform,
): ResolvedProviderInstanceEnvironment {
  // An outside provider keeps its list as it is, because the key of a saved sign-in holds it.
  if (isOutsideProviderDriver(instance.driver)) return variables;
  const withheld = Object.entries(withheldLoginVariables(instance, variables, platform));
  return withheld.length === 0
    ? variables
    : [...withheld.map(([name, value]) => ({ name, value, sensitive: false })), ...variables];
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
    if (!isLoginVariable(name, platform)) return lookup(name);
    const canonical = canonicalName(name, platform);
    const own = instance.environment?.findLast(
      (variable) => canonicalName(variable.name, platform) === canonical,
    )?.value;
    return typeof own === "string" ? own : login.set[canonical];
  };
}
