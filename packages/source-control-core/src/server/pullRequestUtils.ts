export function trimOptionalString(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

export function isCommitSha(value: string): boolean {
  return /^[0-9a-f]{7,64}$/i.test(value);
}

interface RefusedLogin {
  readonly account?: string | undefined;
  readonly signOnRequired?: boolean | undefined;
  readonly usesToken?: boolean | undefined;
}

/** What a list error says about the login that the host refused. Unknown fields stay out. */
export const refusedLoginOf = (error: RefusedLogin) => ({
  ...(error.account === undefined ? {} : { account: error.account }),
  ...(error.signOnRequired === true ? { signOnRequired: true } : {}),
  ...(error.usesToken === true ? { usesToken: true } : {}),
});

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase();
}
