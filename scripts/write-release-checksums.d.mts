export const CHECKSUMS_FILE: string;

export function writeReleaseChecksums(input: {
  readonly directory: string;
  readonly version: string;
  readonly requiredPlatforms: ReadonlyArray<string>;
}): Promise<string | null>;
