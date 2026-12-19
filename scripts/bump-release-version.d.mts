export type BumpLevel = "none" | "patch" | "minor" | "major";

export const RELEASE_PACKAGE_FILES: readonly [
  "apps/server/package.json",
  "apps/desktop/package.json",
  "apps/web/package.json",
  "packages/contracts/package.json",
];

export interface ResolveBumpLevelInput {
  readonly labels?: ReadonlyArray<string> | undefined;
  readonly headRef?: string | undefined;
  readonly title?: string | undefined;
  readonly body?: string | undefined;
}

export interface ResolveBumpLevelResult {
  readonly level: BumpLevel;
  readonly reason: string;
}

export interface BumpReleasePackageVersionsOptions {
  readonly rootDir?: string | undefined;
  readonly level: BumpLevel;
  readonly dryRun?: boolean | undefined;
}

export interface BumpReleasePackageVersionsResult {
  readonly oldVersion: string;
  readonly newVersion: string;
  readonly changed: boolean;
  readonly updatedFiles: Array<string>;
}

export function resolveBumpLevel(input?: ResolveBumpLevelInput): ResolveBumpLevelResult;

export function computeNextSemver(currentVersion: string, bumpLevel: BumpLevel): string;

export function bumpReleasePackageVersions(
  options: BumpReleasePackageVersionsOptions,
): BumpReleasePackageVersionsResult;

export function writeGitHubOutputs(
  outputPath: string,
  outputs: Readonly<Record<string, string | number | boolean>>,
): void;
