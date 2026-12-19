// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous SHA-256 digest for skill content and catalog hashing.
import * as NodeCrypto from "node:crypto";
import {
  type CentralSkillRoot,
  type CentralSkillRootStatus,
  type CentralSkillSummary,
  type ProjectId,
  type ProviderInstanceId,
  type ServerSettingsError,
  type SkillSourceKind,
  type SkillsReadResult,
  SkillsRegistryError,
  type SkillsRegistryListResult,
  type SkillsRootsUpdateResult,
  type ThreadToolOverrides,
} from "@deva/contracts";
import { expandHomePath } from "@deva/provider-core/server/pathExpansion";
import { applyThreadToolOverrides, isSkillDisabled } from "@deva/shared/agentTools";
import * as HostProcess from "@deva/shared/HostProcess";
import { resolveProjectSettings } from "@deva/shared/projectSettings";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as YAML from "yaml";

import * as ServerConfig from "../config.ts";
import { quoteColonPlainScalars } from "../provider/Drivers/skillFrontmatter.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  DirectoryWatchBackend,
  watchDirectoryEntry,
  watchDirectoryReplacements,
} from "../watchDirectoryReplacements.ts";
import {
  matchesSkillFilter,
  type SkillFilter,
  type SkillFilterContext,
  SkillSessionFilter,
} from "./SkillFilter.ts";

const MAX_SKILLS_PER_ROOT = 500;
const MAX_SKILL_SCAN_DEPTH = 3;
const MAX_COMPANION_FILES_PER_SKILL = 200;
const MAX_COMPANION_DEPTH = 4;
const MAX_SKILL_FILE_BYTES = 512 * 1024;
const DEFAULT_SKILL_WATCH_DEBOUNCE = Duration.millis(150);

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/;
const SKILL_MD_LOWER = "skill.md";
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

const SOURCE_RANK: Record<SkillSourceKind, number> = {
  project: 3,
  central: 2,
  native: 1,
};

export interface SkillsCatalogChange {
  readonly catalogHash: string;
  readonly previousCatalogHash: string | undefined;
  readonly roots: ReadonlyArray<CentralSkillRootStatus>;
}

interface ParsedSkillFrontmatter {
  readonly name?: string;
  readonly description?: string;
  readonly tags: ReadonlyArray<string>;
  readonly triggers: ReadonlyArray<string>;
  readonly version?: string;
  readonly userInvocable?: boolean;
  readonly userInvocationOnly?: boolean;
}

interface DiscoveredSkill {
  readonly id: string;
  readonly name: string;
  readonly normalizedName: string;
  readonly description?: string;
  readonly tags: ReadonlyArray<string>;
  readonly triggers: ReadonlyArray<string>;
  readonly version?: string;
  readonly source: SkillSourceKind;
  readonly rootPath?: string;
  readonly skillDir: string;
  readonly skillPath: string;
  readonly skillFileName: string;
  readonly contentHash?: string;
  readonly companionFiles: ReadonlyArray<string>;
  readonly shadowedSources: ReadonlyArray<SkillSourceKind>;
  readonly userInvocable?: boolean;
  readonly userInvocationOnly?: boolean;
  readonly providers: ReadonlyArray<ProviderInstanceId>;
}

export interface SkillsRegistryServiceOptions {
  readonly debounceDuration?: Duration.Input | undefined;
  readonly disableNativeFsWatch?: boolean | undefined;
}

const sha256Hex = (value: string | Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

const normalizeSkillName = (value: string): string => value.trim().toLowerCase();

const slugifySkillId = (name: string): string =>
  normalizeSkillName(name)
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "skill";

const asStringArray = (value: unknown): ReadonlyArray<string> => {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length === 0 ? [] : [trimmed];
  }
  if (!Array.isArray(value)) return [];
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const trimmed = entry.trim();
      if (trimmed.length > 0) items.push(trimmed);
    }
  }
  return items;
};

const parseFrontmatter = (rawContent: string): ParsedSkillFrontmatter => {
  const withoutBom = rawContent.startsWith("\uFEFF") ? rawContent.slice(1) : rawContent;
  const match = FRONTMATTER_REGEX.exec(withoutBom);
  if (match?.[1] === undefined) {
    return { tags: [], triggers: [] };
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(quoteColonPlainScalars(match[1]));
  } catch {
    return { tags: [], triggers: [] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { tags: [], triggers: [] };
  }
  const record = parsed as Record<string, unknown>;
  const name =
    typeof record.name === "string" && record.name.trim().length > 0
      ? record.name.trim()
      : undefined;
  const description =
    typeof record.description === "string" && record.description.trim().length > 0
      ? record.description.trim()
      : undefined;
  const version =
    typeof record.version === "string" && record.version.trim().length > 0
      ? record.version.trim()
      : typeof record.version === "number"
        ? String(record.version)
        : undefined;
  const userInvocable =
    typeof record["user-invocable"] === "boolean" ? record["user-invocable"] : undefined;
  const userInvocationOnly =
    typeof record["disable-model-invocation"] === "boolean"
      ? record["disable-model-invocation"]
      : undefined;
  return {
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    tags: asStringArray(record.tags),
    triggers: asStringArray(record.triggers),
    ...(version === undefined ? {} : { version }),
    ...(userInvocable === undefined ? {} : { userInvocable }),
    ...(userInvocationOnly === undefined ? {} : { userInvocationOnly }),
  };
};

/** Validates and normalizes a skill-relative path into POSIX segments, rejecting any traversal or absolute form. */
function validateSkillRelativePath(relativePath: string): string | null {
  if (
    relativePath.length === 0 ||
    relativePath.includes("\0") ||
    relativePath.endsWith("/") ||
    relativePath.endsWith("\\")
  ) {
    return null;
  }
  if (
    relativePath.startsWith("/") ||
    relativePath.startsWith("\\") ||
    WINDOWS_DRIVE_PREFIX.test(relativePath)
  ) {
    return null;
  }
  const rawSegments = relativePath.split(/[\\/]/);
  const normalized: string[] = [];
  for (const segment of rawSegments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return null;
    if (WINDOWS_DRIVE_PREFIX.test(segment)) return null;
    normalized.push(segment);
  }
  if (normalized.length === 0) return null;
  return normalized.join("/");
}

const isStrictlyInside = (
  canonicalRoot: string,
  canonicalTarget: string,
  platform: NodeJS.Platform,
  path: Path.Path,
): boolean => {
  const compareRoot = platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
  const compareTarget = platform === "win32" ? canonicalTarget.toLowerCase() : canonicalTarget;
  const relative = path.relative(compareRoot, compareTarget);
  return !(
    relative === "" ||
    relative === ".." ||
    relative.startsWith("../") ||
    relative.startsWith("..\\") ||
    path.isAbsolute(relative)
  );
};

const isNotFoundPlatformError = (error: unknown): boolean =>
  PlatformError.isPlatformError(error) && error.reason._tag === "NotFound";

/** Resolves a relative path strictly inside the canonical skill directory, blocking symlinks that escape it. */
export const resolveConfinedSkillFile = Effect.fn("SkillsRegistryService.resolveConfinedSkillFile")(
  function* (input: {
    readonly skillRootDir: string;
    readonly relativePath: string;
    readonly skillId?: string | undefined;
    readonly maxBytes?: number | undefined;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const maxBytes = input.maxBytes ?? MAX_SKILL_FILE_BYTES;
    const normalized = validateSkillRelativePath(input.relativePath);
    if (normalized === null) {
      return yield* new SkillsRegistryError({
        code: "path_traversal",
        skillId: input.skillId,
        relativePath: input.relativePath,
      });
    }

    const canonicalRoot = yield* fs.realPath(input.skillRootDir).pipe(
      Effect.mapError(
        (cause) =>
          new SkillsRegistryError({
            code: isNotFoundPlatformError(cause) ? "not_found" : "read_failed",
            skillId: input.skillId,
            relativePath: input.relativePath,
            path: input.skillRootDir,
            cause,
          }),
      ),
    );

    const candidate = path.resolve(canonicalRoot, ...normalized.split("/"));
    if (!isStrictlyInside(canonicalRoot, candidate, platform, path)) {
      return yield* new SkillsRegistryError({
        code: "path_traversal",
        skillId: input.skillId,
        relativePath: input.relativePath,
      });
    }

    const canonicalTarget = yield* fs.realPath(candidate).pipe(
      Effect.mapError(
        (cause) =>
          new SkillsRegistryError({
            code: isNotFoundPlatformError(cause) ? "not_found" : "read_failed",
            skillId: input.skillId,
            relativePath: input.relativePath,
            cause,
          }),
      ),
    );

    if (!isStrictlyInside(canonicalRoot, canonicalTarget, platform, path)) {
      return yield* new SkillsRegistryError({
        code: "path_traversal",
        skillId: input.skillId,
        relativePath: input.relativePath,
      });
    }

    const info = yield* fs.stat(canonicalTarget).pipe(
      Effect.mapError(
        (cause) =>
          new SkillsRegistryError({
            code: isNotFoundPlatformError(cause) ? "not_found" : "read_failed",
            skillId: input.skillId,
            relativePath: input.relativePath,
            cause,
          }),
      ),
    );

    if (info.type !== "File") {
      return yield* new SkillsRegistryError({
        code: "read_failed",
        skillId: input.skillId,
        relativePath: input.relativePath,
      });
    }

    const sizeBytes = Number(info.size);
    if (sizeBytes > maxBytes) {
      return yield* new SkillsRegistryError({
        code: "file_too_large",
        skillId: input.skillId,
        relativePath: input.relativePath,
      });
    }

    return {
      canonicalRoot,
      canonicalTarget,
      normalizedRelativePath: normalized,
      sizeBytes,
    };
  },
);

const shouldSkipDirectoryEntry = (name: string): boolean =>
  name.startsWith(".") || name === "node_modules";

const validateConfiguredRootPath = (
  rawPath: string,
  home: string,
  path: Path.Path,
): string | null => {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) return null;
  const expanded = expandHomePath(trimmed, home);
  if (expanded.includes("\0")) return null;
  if (!path.isAbsolute(expanded)) return null;
  return path.resolve(expanded);
};

const computeCatalogHash = (
  roots: ReadonlyArray<CentralSkillRootStatus>,
  centralSkills: ReadonlyArray<DiscoveredSkill>,
): string => {
  const payload = {
    roots: roots.map((root) => ({
      path: root.path,
      builtIn: root.builtIn,
      enabled: root.enabled,
      exists: root.exists,
      skillCount: root.skillCount,
      error: root.error ?? null,
    })),
    skills: centralSkills
      .map((skill) => ({
        id: skill.id,
        name: skill.name,
        contentHash: skill.contentHash ?? null,
        companionFiles: [...skill.companionFiles].toSorted(),
        rootPath: skill.rootPath ?? null,
      }))
      .toSorted((left, right) => left.id.localeCompare(right.id)),
  };
  return sha256Hex(JSON.stringify(payload));
};

const assignStableIds = (
  skills: ReadonlyArray<DiscoveredSkill>,
): ReadonlyArray<DiscoveredSkill> => {
  const usedIds = new Map<string, string>();
  return skills.map((skill) => {
    const base = slugifySkillId(skill.name);
    const existingOwner = usedIds.get(base);
    if (existingOwner === undefined || existingOwner === skill.normalizedName) {
      usedIds.set(base, skill.normalizedName);
      return { ...skill, id: base };
    }
    const disambiguated = `${base}-${sha256Hex(skill.normalizedName).slice(0, 8)}`;
    usedIds.set(disambiguated, skill.normalizedName);
    return { ...skill, id: disambiguated };
  });
};

const mergeSkillsByPrecedence = (
  groups: ReadonlyArray<ReadonlyArray<DiscoveredSkill>>,
): ReadonlyArray<DiscoveredSkill> => {
  const byName = new Map<string, DiscoveredSkill>();
  const flat = groups.flat();
  for (const candidate of flat) {
    const existing = byName.get(candidate.normalizedName);
    if (existing === undefined) {
      byName.set(candidate.normalizedName, candidate);
      continue;
    }
    const existingRank = SOURCE_RANK[existing.source];
    const candidateRank = SOURCE_RANK[candidate.source];
    // Strictly higher rank wins; equal rank keeps the earlier configured root.
    if (candidateRank > existingRank) {
      const shadowed = new Set<SkillSourceKind>([
        ...candidate.shadowedSources,
        ...existing.shadowedSources,
        existing.source,
      ]);
      const providers = [...new Set([...candidate.providers, ...existing.providers])];
      byName.set(candidate.normalizedName, {
        ...candidate,
        shadowedSources: [...shadowed],
        providers,
      });
    } else {
      const shadowed = new Set<SkillSourceKind>([
        ...existing.shadowedSources,
        ...candidate.shadowedSources,
        candidate.source,
      ]);
      const providers = [...new Set([...existing.providers, ...candidate.providers])];
      byName.set(existing.normalizedName, {
        ...existing,
        shadowedSources: [...shadowed],
        providers,
      });
    }
  }
  return assignStableIds(
    [...byName.values()].toSorted((left, right) => left.name.localeCompare(right.name)),
  );
};

const toSummary = (
  skill: DiscoveredSkill,
  projectDisabled: ReadonlyArray<string>,
  effectiveDisabled: ReadonlyArray<string>,
): CentralSkillSummary => ({
  id: skill.id,
  name: skill.name,
  ...(skill.description === undefined ? {} : { description: skill.description }),
  tags: [...skill.tags],
  triggers: [...skill.triggers],
  ...(skill.version === undefined ? {} : { version: skill.version }),
  source: skill.source,
  ...(skill.rootPath === undefined ? {} : { rootPath: skill.rootPath }),
  skillPath: skill.skillPath,
  ...(skill.contentHash === undefined ? {} : { contentHash: skill.contentHash }),
  companionFiles: [...skill.companionFiles],
  shadowedSources: [...skill.shadowedSources],
  settingsEnabled: !isSkillDisabled(projectDisabled, skill.name),
  enabled: !isSkillDisabled(effectiveDisabled, skill.name),
  ...(skill.userInvocable === undefined ? {} : { userInvocable: skill.userInvocable }),
  ...(skill.userInvocationOnly === undefined
    ? {}
    : { userInvocationOnly: skill.userInvocationOnly }),
  providers: [...skill.providers],
});

const scoreSkillMatch = (skill: CentralSkillSummary, query: string): number => {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) return 1;
  const idLower = skill.id.toLowerCase();
  const nameLower = skill.name.toLowerCase();
  const descLower = (skill.description ?? "").toLowerCase();
  const tagsLower = skill.tags.map((tag) => tag.toLowerCase());
  const triggersLower = skill.triggers.map((trigger) => trigger.toLowerCase());
  if (nameLower === normalizedQuery || idLower === normalizedQuery) return 1000;
  if (nameLower.startsWith(normalizedQuery) || idLower.startsWith(normalizedQuery)) return 500;
  const tokens = normalizedQuery.split(/\s+/).filter((token) => token.length > 0);
  let score = 0;
  for (const token of tokens) {
    let tokenScore = 0;
    if (nameLower === token || idLower === token) tokenScore = 120;
    else if (nameLower.startsWith(token) || idLower.startsWith(token)) tokenScore = 90;
    else if (nameLower.includes(token) || idLower.includes(token)) tokenScore = 60;
    else if (tagsLower.some((tag) => tag === token || tag.includes(token))) tokenScore = 50;
    else if (triggersLower.some((trigger) => trigger === token || trigger.includes(token))) {
      tokenScore = 45;
    } else if (descLower.includes(token)) tokenScore = 20;
    if (tokenScore === 0) return 0;
    score += tokenScore;
  }
  return score;
};

const watchDirectoryViaBackend = (directory: string, onReady?: () => void) =>
  Stream.callback<void>(
    (events) =>
      Effect.gen(function* () {
        const backend = yield* DirectoryWatchBackend;
        return yield* Effect.acquireRelease(
          Effect.try({
            try: () => {
              const watcher = backend.watch(directory, () => {
                Queue.offerUnsafe(events, undefined);
              });
              watcher.on("error", () => Queue.endUnsafe(events));
              watcher.on("close", () => Queue.endUnsafe(events));
              return watcher;
            },
            catch: () => undefined,
          }).pipe(Effect.option),
          (watcher) =>
            Option.isSome(watcher) ? Effect.sync(() => watcher.value.close()) : Effect.void,
        ).pipe(
          Effect.tap((watcher) =>
            Option.isNone(watcher) ? Effect.sync(() => Queue.endUnsafe(events)) : Effect.void,
          ),
          Effect.tap(() => Effect.sync(() => onReady?.())),
        );
      }),
    { bufferSize: 1, strategy: "sliding" },
  );

const watchDirectoryViaFs = (directory: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return fs.watch(directory, { recursive: true }).pipe(
        Stream.as(undefined),
        Stream.catch(() => Stream.empty),
      );
    }),
  );

export class SkillsRegistryService extends Context.Service<
  SkillsRegistryService,
  {
    readonly listCatalog: (input?: {
      readonly cwd?: string | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly threadOverrides?: ThreadToolOverrides | undefined;
      readonly filter?: SkillFilter | undefined;
      readonly filterContext?: Partial<SkillFilterContext> | undefined;
      readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
      readonly reload?: boolean | undefined;
    }) => Effect.Effect<SkillsRegistryListResult, ServerSettingsError>;
    readonly searchSkills: (input: {
      readonly query: string;
      readonly limit?: number | undefined;
      readonly source?: SkillSourceKind | undefined;
      readonly cwd?: string | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly threadOverrides?: ThreadToolOverrides | undefined;
      readonly filter?: SkillFilter | undefined;
      readonly filterContext?: Partial<SkillFilterContext> | undefined;
      readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
      readonly includeDisabled?: boolean | undefined;
    }) => Effect.Effect<ReadonlyArray<CentralSkillSummary>, ServerSettingsError>;
    readonly readSkill: (input: {
      readonly id: string;
      readonly cwd?: string | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly threadOverrides?: ThreadToolOverrides | undefined;
      readonly isRemoteSession: boolean;
      readonly filter?: SkillFilter | undefined;
      readonly filterContext?: Partial<SkillFilterContext> | undefined;
      readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
      readonly includeDisabled?: boolean | undefined;
    }) => Effect.Effect<SkillsReadResult, SkillsRegistryError | ServerSettingsError>;
    readonly readCompanionFile: (input: {
      readonly id: string;
      readonly relativePath: string;
      readonly cwd?: string | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly threadOverrides?: ThreadToolOverrides | undefined;
      readonly isRemoteSession: boolean;
      readonly filter?: SkillFilter | undefined;
      readonly filterContext?: Partial<SkillFilterContext> | undefined;
      readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
      readonly includeDisabled?: boolean | undefined;
    }) => Effect.Effect<SkillsReadResult, SkillsRegistryError | ServerSettingsError>;
    readonly updateRoots: (
      roots: ReadonlyArray<CentralSkillRoot>,
    ) => Effect.Effect<SkillsRootsUpdateResult, SkillsRegistryError | ServerSettingsError>;
    readonly reload: Effect.Effect<SkillsRegistryListResult, ServerSettingsError>;
    readonly changes: Stream.Stream<SkillsCatalogChange>;
    readonly subscribeChanges: Effect.Effect<
      Stream.Stream<SkillsCatalogChange>,
      never,
      Scope.Scope
    >;
  }
>()("deva/skills/SkillsRegistryService") {}

interface CentralCacheSnapshot {
  readonly roots: ReadonlyArray<CentralSkillRootStatus>;
  readonly skills: ReadonlyArray<DiscoveredSkill>;
  readonly catalogHash: string;
}

const makeWithOptions = Effect.fn("SkillsRegistryService.make")(function* (
  options?: SkillsRegistryServiceOptions,
) {
  const config = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const sessionFilter = yield* Effect.serviceOption(SkillSessionFilter);
  const serviceScope = yield* Effect.scope;
  const debounceDuration = options?.debounceDuration ?? DEFAULT_SKILL_WATCH_DEBOUNCE;

  const changesPubSub = yield* PubSub.unbounded<SkillsCatalogChange>();
  const reloadLock = yield* Semaphore.make(1);
  const debounceLock = yield* Semaphore.make(1);
  const watcherLock = yield* Semaphore.make(1);
  const pendingReloadFiber = yield* Ref.make<Fiber.Fiber<void> | undefined>(undefined);
  const watcherFibers = yield* Ref.make<ReadonlyArray<Fiber.Fiber<void>>>([]);
  const watchedRootsKey = yield* Ref.make<string>("");
  const cacheRef = yield* Ref.make<CentralCacheSnapshot>({
    roots: [],
    skills: [],
    catalogHash: sha256Hex("[]"),
  });

  const scanCompanionFiles = Effect.fnUntraced(function* (
    canonicalSkillDir: string,
    skillFileName: string,
  ): Effect.fn.Return<ReadonlyArray<string>> {
    const files: string[] = [];
    const walk = Effect.fnUntraced(function* (
      dir: string,
      prefix: string,
      depth: number,
    ): Effect.fn.Return<void> {
      if (depth > MAX_COMPANION_DEPTH || files.length >= MAX_COMPANION_FILES_PER_SKILL) return;
      const entries = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries.toSorted()) {
        if (files.length >= MAX_COMPANION_FILES_PER_SKILL) return;
        if (entry.startsWith(".") || entry === "node_modules") continue;
        if (depth === 0 && entry.toLowerCase() === skillFileName.toLowerCase()) continue;
        const full = path.join(dir, entry);
        const relPosix = prefix.length === 0 ? entry : `${prefix}/${entry}`;
        const info = yield* fs.lstat(full).pipe(Effect.orElseSucceed(() => undefined));
        if (info === undefined) continue;
        if (info.type === "Directory") {
          yield* walk(full, relPosix, depth + 1);
          continue;
        }
        if (info.type === "File" || info.type === "SymbolicLink") {
          const real = yield* fs.realPath(full).pipe(Effect.orElseSucceed(() => undefined));
          if (real === undefined) continue;
          if (!isStrictlyInside(canonicalSkillDir, real, platform, path)) continue;
          const realInfo = yield* fs.stat(real).pipe(Effect.orElseSucceed(() => undefined));
          if (realInfo?.type === "File") {
            files.push(relPosix);
          }
        }
      }
    });
    yield* walk(canonicalSkillDir, "", 0);
    return files;
  });

  const scanRoot = Effect.fn("SkillsRegistryService.scanRoot")(function* (input: {
    readonly rootPath: string;
    readonly source: SkillSourceKind;
    readonly builtIn: boolean;
    readonly enabled: boolean;
    readonly label?: string | undefined;
  }): Effect.fn.Return<{
    readonly status: CentralSkillRootStatus;
    readonly skills: ReadonlyArray<DiscoveredSkill>;
  }> {
    if (!input.enabled) {
      return {
        status: {
          path: input.rootPath,
          ...(input.label === undefined ? {} : { label: input.label }),
          builtIn: input.builtIn,
          enabled: false,
          exists: false,
          skillCount: 0,
        },
        skills: [],
      };
    }
    const exists = yield* fs.exists(input.rootPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return {
        status: {
          path: input.rootPath,
          ...(input.label === undefined ? {} : { label: input.label }),
          builtIn: input.builtIn,
          enabled: true,
          exists: false,
          skillCount: 0,
        },
        skills: [],
      };
    }
    const rootInfo = yield* fs.stat(input.rootPath).pipe(Effect.orElseSucceed(() => undefined));
    if (rootInfo?.type !== "Directory") {
      return {
        status: {
          path: input.rootPath,
          ...(input.label === undefined ? {} : { label: input.label }),
          builtIn: input.builtIn,
          enabled: true,
          exists: true,
          skillCount: 0,
          error: "Skill root is not a directory.",
        },
        skills: [],
      };
    }

    const canonicalRoot = yield* fs
      .realPath(input.rootPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (canonicalRoot === undefined) {
      return {
        status: {
          path: input.rootPath,
          ...(input.label === undefined ? {} : { label: input.label }),
          builtIn: input.builtIn,
          enabled: true,
          exists: false,
          skillCount: 0,
          error: "Could not resolve skill root.",
        },
        skills: [],
      };
    }

    const discovered: DiscoveredSkill[] = [];
    const walk = Effect.fnUntraced(function* (dir: string, depth: number): Effect.fn.Return<void> {
      if (depth > MAX_SKILL_SCAN_DEPTH || discovered.length >= MAX_SKILLS_PER_ROOT) return;
      const canonicalDir = yield* fs.realPath(dir).pipe(Effect.orElseSucceed(() => undefined));
      if (canonicalDir === undefined) return;
      if (depth > 0 && !isStrictlyInside(canonicalRoot, canonicalDir, platform, path)) {
        return;
      }
      const entries = yield* fs.readDirectory(canonicalDir).pipe(Effect.orElseSucceed(() => []));
      const skillFileName = entries.find((entry) => entry.toLowerCase() === SKILL_MD_LOWER);
      if (skillFileName !== undefined && depth > 0) {
        const skillFilePath = path.join(canonicalDir, skillFileName);
        const realSkillFile = yield* fs
          .realPath(skillFilePath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (
          realSkillFile === undefined ||
          !isStrictlyInside(canonicalDir, realSkillFile, platform, path)
        ) {
          return;
        }
        const fileStat = yield* fs.stat(realSkillFile).pipe(Effect.orElseSucceed(() => undefined));
        if (fileStat?.type === "File" && Number(fileStat.size) <= MAX_SKILL_FILE_BYTES) {
          const bytes = yield* fs
            .readFile(realSkillFile)
            .pipe(Effect.orElseSucceed(() => undefined));
          if (bytes !== undefined) {
            const contentHash = sha256Hex(bytes);
            const parsed = parseFrontmatter(utf8Decoder.decode(bytes));
            const name = parsed.name ?? path.basename(canonicalDir);
            const companionFiles = yield* scanCompanionFiles(canonicalDir, skillFileName);
            discovered.push({
              id: slugifySkillId(name),
              name,
              normalizedName: normalizeSkillName(name),
              ...(parsed.description === undefined ? {} : { description: parsed.description }),
              tags: parsed.tags,
              triggers: parsed.triggers,
              ...(parsed.version === undefined ? {} : { version: parsed.version }),
              source: input.source,
              rootPath: input.rootPath,
              skillDir: canonicalDir,
              skillPath: realSkillFile,
              skillFileName,
              contentHash,
              companionFiles,
              shadowedSources: [],
              ...(parsed.userInvocable === undefined
                ? {}
                : { userInvocable: parsed.userInvocable }),
              ...(parsed.userInvocationOnly === undefined
                ? {}
                : { userInvocationOnly: parsed.userInvocationOnly }),
              providers: [],
            });
          }
        }
        // Do not descend into a skill directory looking for nested skills.
        return;
      }
      if (depth >= MAX_SKILL_SCAN_DEPTH) return;
      for (const entry of entries.toSorted()) {
        if (discovered.length >= MAX_SKILLS_PER_ROOT) return;
        if (shouldSkipDirectoryEntry(entry)) continue;
        const full = path.join(canonicalDir, entry);
        const info = yield* fs.stat(full).pipe(Effect.orElseSucceed(() => undefined));
        if (info?.type === "Directory") {
          yield* walk(full, depth + 1);
        }
      }
    });
    yield* walk(canonicalRoot, 0);

    return {
      status: {
        path: input.rootPath,
        ...(input.label === undefined ? {} : { label: input.label }),
        builtIn: input.builtIn,
        enabled: true,
        exists: true,
        skillCount: discovered.length,
      },
      skills: discovered,
    };
  });

  const configuredCentralRoots = (settings: {
    readonly centralSkillRoots: ReadonlyArray<CentralSkillRoot>;
  }) => {
    const seen = new Set<string>();
    const builtInPath = path.resolve(config.skillsDir);
    seen.add(platform === "win32" ? builtInPath.toLowerCase() : builtInPath);
    const result: Array<{
      readonly path: string;
      readonly builtIn: boolean;
      readonly enabled: boolean;
      readonly label?: string | undefined;
      readonly invalidError?: string | undefined;
    }> = [{ path: builtInPath, builtIn: true, enabled: true, label: "Central" }];
    for (const root of settings.centralSkillRoots) {
      const validated = validateConfiguredRootPath(root.path, home, path);
      if (validated === null) {
        result.push({
          path: root.path,
          builtIn: false,
          enabled: root.enabled,
          label: root.label,
          invalidError: "Invalid central skill root path.",
        });
        continue;
      }
      const key = platform === "win32" ? validated.toLowerCase() : validated;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        path: validated,
        builtIn: false,
        enabled: root.enabled,
        label: root.label,
      });
    }
    return result;
  };

  const reloadInternal = Effect.fn("SkillsRegistryService.reloadInternal")(function* (
    publishChange: boolean,
  ) {
    const settings = yield* serverSettings.getSettings;
    const roots = configuredCentralRoots(settings);
    const statuses: CentralSkillRootStatus[] = [];
    const skillGroups: Array<ReadonlyArray<DiscoveredSkill>> = [];
    for (const root of roots) {
      if (root.invalidError !== undefined) {
        statuses.push({
          path: root.path,
          ...(root.label === undefined ? {} : { label: root.label }),
          builtIn: root.builtIn,
          enabled: root.enabled,
          exists: false,
          skillCount: 0,
          error: root.invalidError,
        });
        continue;
      }
      const scanned = yield* scanRoot({
        rootPath: root.path,
        source: "central",
        builtIn: root.builtIn,
        enabled: root.enabled,
        label: root.label,
      });
      statuses.push(scanned.status);
      skillGroups.push(scanned.skills);
    }
    const merged = mergeSkillsByPrecedence(skillGroups);
    const catalogHash = computeCatalogHash(statuses, merged);
    const previous = yield* Ref.get(cacheRef);
    yield* Ref.set(cacheRef, { roots: statuses, skills: merged, catalogHash });
    if (publishChange && previous.catalogHash !== catalogHash) {
      yield* PubSub.publish(changesPubSub, {
        catalogHash,
        previousCatalogHash: previous.catalogHash,
        roots: statuses,
      });
    }
    return { roots: statuses, skills: merged, catalogHash };
  });

  const reloadLocked = (publishChange: boolean) =>
    reloadLock.withPermits(1)(reloadInternal(publishChange));

  const scheduleDebouncedReload = () =>
    debounceLock.withPermits(1)(
      Effect.gen(function* () {
        const previousFiber = yield* Ref.get(pendingReloadFiber);
        if (previousFiber !== undefined) {
          yield* Fiber.interrupt(previousFiber);
        }
        const next = yield* Effect.sleep(debounceDuration).pipe(
          Effect.andThen(reloadLocked(true).pipe(Effect.ignore)),
          Effect.forkIn(serviceScope),
        );
        yield* Ref.set(pendingReloadFiber, next);
      }),
    );

  const stopWatchers = Effect.gen(function* () {
    const fibers = yield* Ref.getAndSet(watcherFibers, []);
    for (const fiber of fibers) {
      yield* Fiber.interrupt(fiber);
    }
  });

  const syncWatchers = Effect.fn("SkillsRegistryService.syncWatchers")(function* (settings: {
    readonly centralSkillRoots: ReadonlyArray<CentralSkillRoot>;
  }) {
    yield* watcherLock.withPermits(1)(
      Effect.gen(function* () {
        const watchDirs = configuredCentralRoots(settings)
          .filter((root) => root.enabled && root.invalidError === undefined)
          .map((root) => root.path);
        const key = watchDirs.join("\0");
        if (key === (yield* Ref.get(watchedRootsKey))) return;
        yield* Ref.set(watchedRootsKey, key);
        yield* stopWatchers;
        for (const dir of watchDirs) {
          const ready = yield* Deferred.make<void>();
          const exists = yield* fs.exists(dir).pipe(Effect.orElseSucceed(() => false));
          const childWatch =
            options?.disableNativeFsWatch === true
              ? watchDirectoryViaBackend(dir, () => Deferred.doneUnsafe(ready, Exit.void))
              : Stream.merge(
                  watchDirectoryViaBackend(dir, () => Deferred.doneUnsafe(ready, Exit.void)),
                  watchDirectoryViaFs(dir),
                ).pipe(Stream.provideService(FileSystem.FileSystem, fs));
          const fiber = yield* watchDirectoryReplacements(
            (parentReady) =>
              watchDirectoryEntry(dir, parentReady).pipe(
                Stream.ensuring(Deferred.succeed(ready, undefined)),
              ),
            childWatch,
          ).pipe(
            Stream.runForEach(() => scheduleDebouncedReload()),
            Effect.ignore,
            Effect.forkIn(serviceScope),
          );
          yield* Ref.update(watcherFibers, (fibers) => [...fibers, fiber]);
          if (exists) {
            yield* Deferred.await(ready);
          }
        }
      }),
    );
  });

  const initialSettings = yield* serverSettings.getSettings.pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (initialSettings !== undefined) {
    yield* reloadLocked(false).pipe(Effect.ignore);
    yield* syncWatchers(initialSettings);
  }

  const settingsChanges = yield* serverSettings.subscribeChanges;
  yield* settingsChanges.pipe(
    Stream.runForEach((nextSettings) =>
      Effect.gen(function* () {
        const prevKey = yield* Ref.get(watchedRootsKey);
        const nextDirs = configuredCentralRoots(nextSettings)
          .filter((root) => root.enabled && root.invalidError === undefined)
          .map((root) => root.path);
        if (nextDirs.join("\0") !== prevKey) {
          yield* syncWatchers(nextSettings);
          yield* reloadLocked(true).pipe(Effect.ignore);
        }
      }),
    ),
    Effect.forkIn(serviceScope),
  );

  const resolveEffectiveSkills = Effect.fn("SkillsRegistryService.resolveEffectiveSkills")(
    function* (input: {
      readonly cwd?: string | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly threadOverrides?: ThreadToolOverrides | undefined;
      readonly filter?: SkillFilter | undefined;
      readonly filterContext?: Partial<SkillFilterContext> | undefined;
      readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
      readonly reload?: boolean | undefined;
    }) {
      const settings = yield* serverSettings.getSettings;
      const centralSnapshot =
        input.reload === true ? yield* reloadLocked(true) : yield* Ref.get(cacheRef);
      const groups: Array<ReadonlyArray<DiscoveredSkill>> = [];
      if (input.cwd !== undefined && input.cwd.trim().length > 0) {
        const projectRoot = path.join(path.resolve(input.cwd), ".agents", "skills");
        const scannedProject = yield* scanRoot({
          rootPath: projectRoot,
          source: "project",
          builtIn: false,
          enabled: true,
          label: "Project",
        });
        groups.push(scannedProject.skills);
      }
      groups.push(centralSnapshot.skills);
      if (input.nativeSkills !== undefined && input.nativeSkills.length > 0) {
        groups.push(
          input.nativeSkills.map((skill) => ({
            id: skill.id,
            name: skill.name,
            normalizedName: normalizeSkillName(skill.name),
            ...(skill.description === undefined ? {} : { description: skill.description }),
            tags: skill.tags,
            triggers: skill.triggers,
            ...(skill.version === undefined ? {} : { version: skill.version }),
            source: skill.source,
            ...(skill.rootPath === undefined ? {} : { rootPath: skill.rootPath }),
            skillDir: path.dirname(skill.skillPath),
            skillPath: skill.skillPath,
            skillFileName: path.basename(skill.skillPath),
            ...(skill.contentHash === undefined ? {} : { contentHash: skill.contentHash }),
            companionFiles: skill.companionFiles,
            shadowedSources: skill.shadowedSources,
            ...(skill.userInvocable === undefined ? {} : { userInvocable: skill.userInvocable }),
            ...(skill.userInvocationOnly === undefined
              ? {}
              : { userInvocationOnly: skill.userInvocationOnly }),
            providers: skill.providers,
          })),
        );
      }

      const merged = mergeSkillsByPrecedence(groups);
      const projectSettings = resolveProjectSettings(settings, input.projectId ?? null).settings;
      const effectiveSettings = applyThreadToolOverrides(projectSettings, input.threadOverrides);
      const filterContext: SkillFilterContext = {
        projectId: input.filterContext?.projectId ?? input.projectId,
        threadId: input.filterContext?.threadId,
        providerInstanceId: input.filterContext?.providerInstanceId,
        isRemoteSession: input.filterContext?.isRemoteSession ?? false,
      };
      const resolvedSessionFilter = Option.isSome(sessionFilter)
        ? yield* sessionFilter.value.resolveFilter(filterContext)
        : undefined;
      const pairs = merged
        .map((discovered) => ({
          discovered,
          summary: toSummary(
            discovered,
            projectSettings.disabledSkills,
            effectiveSettings.disabledSkills,
          ),
        }))
        .filter(
          ({ summary }) =>
            matchesSkillFilter(summary, resolvedSessionFilter, filterContext) &&
            matchesSkillFilter(summary, input.filter, filterContext),
        );
      return {
        roots: centralSnapshot.roots,
        catalogHash: centralSnapshot.catalogHash,
        entries: pairs,
      };
    },
  );

  const listCatalog = Effect.fn("SkillsRegistryService.listCatalog")(function* (input?: {
    readonly cwd?: string | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly threadOverrides?: ThreadToolOverrides | undefined;
    readonly filter?: SkillFilter | undefined;
    readonly filterContext?: Partial<SkillFilterContext> | undefined;
    readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
    readonly reload?: boolean | undefined;
  }): Effect.fn.Return<SkillsRegistryListResult, ServerSettingsError> {
    const resolved = yield* resolveEffectiveSkills(input ?? {});
    return {
      roots: resolved.roots,
      skills: resolved.entries.map((entry) => entry.summary),
      catalogHash: resolved.catalogHash,
    };
  });

  const searchSkills = Effect.fn("SkillsRegistryService.searchSkills")(function* (input: {
    readonly query: string;
    readonly limit?: number | undefined;
    readonly source?: SkillSourceKind | undefined;
    readonly cwd?: string | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly threadOverrides?: ThreadToolOverrides | undefined;
    readonly filter?: SkillFilter | undefined;
    readonly filterContext?: Partial<SkillFilterContext> | undefined;
    readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
    readonly includeDisabled?: boolean | undefined;
  }): Effect.fn.Return<ReadonlyArray<CentralSkillSummary>, ServerSettingsError> {
    const resolved = yield* resolveEffectiveSkills(input);
    const limit = Math.max(1, Math.min(input.limit ?? 20, 100));
    return resolved.entries
      .map((entry) => entry.summary)
      .filter(
        (skill) =>
          (input.includeDisabled !== false || skill.enabled) &&
          (input.source === undefined || skill.source === input.source),
      )
      .map((skill) => ({ skill, score: scoreSkillMatch(skill, input.query) }))
      .filter((item) => item.score > 0)
      .toSorted(
        (left, right) =>
          right.score - left.score || left.skill.name.localeCompare(right.skill.name),
      )
      .slice(0, limit)
      .map((item) => item.skill);
  });

  const findAccessibleSkill = Effect.fnUntraced(function* (input: {
    readonly id: string;
    readonly cwd?: string | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly threadOverrides?: ThreadToolOverrides | undefined;
    readonly isRemoteSession: boolean;
    readonly filter?: SkillFilter | undefined;
    readonly filterContext?: Partial<SkillFilterContext> | undefined;
    readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
    readonly includeDisabled?: boolean | undefined;
  }) {
    const resolved = yield* resolveEffectiveSkills({
      cwd: input.cwd,
      projectId: input.projectId,
      threadOverrides: input.threadOverrides,
      filter: input.filter,
      filterContext: { ...input.filterContext, isRemoteSession: input.isRemoteSession },
      nativeSkills: input.nativeSkills,
    });
    const target = normalizeSkillName(input.id);
    const match = resolved.entries.find(
      ({ discovered, summary }) =>
        discovered.id.toLowerCase() === target || summary.name.toLowerCase() === target,
    );
    if (match === undefined) {
      return yield* new SkillsRegistryError({ code: "not_found", skillId: input.id });
    }
    if (input.includeDisabled === false && !match.summary.enabled) {
      return yield* new SkillsRegistryError({ code: "not_found", skillId: input.id });
    }
    return match;
  });

  const readConfinedFile = Effect.fn("SkillsRegistryService.readConfinedFile")(function* (input: {
    readonly skillDir: string;
    readonly skillId: string;
    readonly relativePath: string;
  }) {
    const confined = yield* resolveConfinedSkillFile({
      skillRootDir: input.skillDir,
      skillId: input.skillId,
      relativePath: input.relativePath,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );
    const bytes = yield* fs.readFile(confined.canonicalTarget).pipe(
      Effect.mapError(
        (cause) =>
          new SkillsRegistryError({
            code: isNotFoundPlatformError(cause) ? "not_found" : "read_failed",
            skillId: input.skillId,
            relativePath: input.relativePath,
            cause,
          }),
      ),
    );
    if (bytes.byteLength > MAX_SKILL_FILE_BYTES) {
      return yield* new SkillsRegistryError({
        code: "file_too_large",
        skillId: input.skillId,
        relativePath: input.relativePath,
      });
    }
    return {
      canonicalRoot: confined.canonicalRoot,
      normalizedRelativePath: confined.normalizedRelativePath,
      content: utf8Decoder.decode(bytes),
      sizeBytes: bytes.byteLength,
      truncated: false,
    };
  });

  const readSkill = Effect.fn("SkillsRegistryService.readSkill")(function* (input: {
    readonly id: string;
    readonly cwd?: string | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly threadOverrides?: ThreadToolOverrides | undefined;
    readonly isRemoteSession: boolean;
    readonly filter?: SkillFilter | undefined;
    readonly filterContext?: Partial<SkillFilterContext> | undefined;
    readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
    readonly includeDisabled?: boolean | undefined;
  }): Effect.fn.Return<SkillsReadResult, SkillsRegistryError | ServerSettingsError> {
    const { discovered, summary } = yield* findAccessibleSkill(input);
    const file = yield* readConfinedFile({
      skillDir: discovered.skillDir,
      skillId: summary.id,
      relativePath: discovered.skillFileName,
    });
    return {
      skill: summary,
      content: file.content,
      sizeBytes: file.sizeBytes,
      truncated: file.truncated,
      ...(input.isRemoteSession ? {} : { localRootPath: file.canonicalRoot }),
      companionFilesReadOnly: input.isRemoteSession,
    };
  });

  const readCompanionFile = Effect.fn("SkillsRegistryService.readCompanionFile")(function* (input: {
    readonly id: string;
    readonly relativePath: string;
    readonly cwd?: string | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly threadOverrides?: ThreadToolOverrides | undefined;
    readonly isRemoteSession: boolean;
    readonly filter?: SkillFilter | undefined;
    readonly filterContext?: Partial<SkillFilterContext> | undefined;
    readonly nativeSkills?: ReadonlyArray<CentralSkillSummary> | undefined;
    readonly includeDisabled?: boolean | undefined;
  }): Effect.fn.Return<SkillsReadResult, SkillsRegistryError | ServerSettingsError> {
    const { discovered, summary } = yield* findAccessibleSkill(input);
    const file = yield* readConfinedFile({
      skillDir: discovered.skillDir,
      skillId: summary.id,
      relativePath: input.relativePath,
    });
    return {
      skill: summary,
      relativePath: file.normalizedRelativePath,
      content: file.content,
      sizeBytes: file.sizeBytes,
      truncated: file.truncated,
      ...(input.isRemoteSession ? {} : { localRootPath: file.canonicalRoot }),
      companionFilesReadOnly: input.isRemoteSession,
    };
  });

  const updateRoots = Effect.fn("SkillsRegistryService.updateRoots")(function* (
    roots: ReadonlyArray<CentralSkillRoot>,
  ): Effect.fn.Return<SkillsRootsUpdateResult, SkillsRegistryError | ServerSettingsError> {
    const normalizedRoots: CentralSkillRoot[] = [];
    const seenKeys = new Set<string>();
    for (const root of roots) {
      const validated = validateConfiguredRootPath(root.path.trim(), home, path);
      if (validated === null) {
        return yield* new SkillsRegistryError({
          code: "invalid_root",
          path: root.path,
        });
      }
      const dedupeKey = platform === "win32" ? validated.toLowerCase() : validated;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      normalizedRoots.push({
        path: validated,
        enabled: root.enabled,
        ...(root.label === undefined ? {} : { label: root.label }),
      });
    }
    const updatedSettings = yield* serverSettings.updateSettings({
      centralSkillRoots: normalizedRoots,
    });
    yield* syncWatchers(updatedSettings);
    const snapshot = yield* reloadLocked(true);
    return {
      roots: snapshot.roots,
      catalogHash: snapshot.catalogHash,
    };
  });

  const reload: Effect.Effect<SkillsRegistryListResult, ServerSettingsError> = listCatalog({
    reload: true,
  });

  return SkillsRegistryService.of({
    listCatalog,
    searchSkills,
    readSkill,
    readCompanionFile,
    updateRoots,
    reload,
    changes: Stream.fromPubSub(changesPubSub),
    subscribeChanges: PubSub.subscribe(changesPubSub).pipe(
      Effect.map((subscription) => Stream.fromSubscription(subscription)),
    ),
  });
});

export const layer = Layer.effect(SkillsRegistryService, makeWithOptions());

export const layerWithOptions = (options: SkillsRegistryServiceOptions) =>
  Layer.effect(SkillsRegistryService, makeWithOptions(options));
