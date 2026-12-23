export const MIGRATIONS_DIR: "apps/server/src/persistence/Migrations";
export const MANIFEST_FILE: "apps/server/src/persistence/Migrations.ts";
export const LEGACY_BUILT_COMMITS: Readonly<Record<string, string>>;

export interface MigrationFile {
  readonly id: number;
  readonly file: string;
}

export interface ManifestEntry {
  readonly id: number;
  readonly name: string;
  readonly file: string;
}

export interface MigrationSnapshot {
  readonly files: ReadonlyArray<string>;
  readonly manifest: string;
}

export interface MigrationIdCheck {
  readonly problems: Array<string>;
  readonly warnings: Array<string>;
  readonly newIds: Array<number>;
  readonly baseHighest: number;
}

export function migrationFiles(names: ReadonlyArray<string>): Array<MigrationFile>;

export function stripComments(source: string): string;

export function parseManifest(source: string): Array<ManifestEntry>;

export function checkMigrationIds(input: {
  readonly base: MigrationSnapshot;
  readonly head: MigrationSnapshot;
  readonly released?: boolean;
}): MigrationIdCheck;

export function releaseBuiltCommits(
  tags: ReadonlyArray<string>,
  tagRefs: string,
  legacy?: Readonly<Record<string, string>>,
): Array<string>;

export function readSnapshot(rev: string, cwd?: string): MigrationSnapshot;
