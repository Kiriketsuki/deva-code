/** Sanitize before truncation so the limit cannot split a credential or URL. */
export function sanitizeGovernanceDetail(detail: string, token?: string): string {
  const text = token ? detail.replaceAll(token, "[redacted]") : detail;
  return text
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[?&][^\s=&#]+=[^\s&#]*/g, "[redacted]")
    .replace(/(?:github_pat_|gh[pousr]_)[\w.-]+/gi, "[redacted]")
    .replace(
      /\b(?:authorization\s*:\s*(?:(?:basic|bearer|token)\s+)?|bearer\s+|(?:gh_token|github_token|access_token|token)\s*[=:]\s*)\S+/gi,
      "[redacted]",
    )
    .trim()
    .slice(0, 500);
}
