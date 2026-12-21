// Expo uses the first scheme for generated URLs, including existing notification and sign-in links.
export const APP_SCHEMES = {
  development: ["t3code-dev", "devacode-dev"],
  preview: ["t3code-preview", "devacode-preview"],
  production: ["t3code", "devacode"],
} as const;
