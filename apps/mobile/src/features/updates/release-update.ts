import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { androidVersionCode } from "../../lib/appVersion";

export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
// A wrong reset time in an answer must not stop the checks for longer than this.
const MAX_BLOCK_MS = 24 * 60 * 60 * 1000;

const SHA256_DIGEST = /^sha256:([0-9a-f]{64})$/;

const LatestRelease = Schema.Struct({
  tag_name: Schema.String,
  assets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      size: Schema.Number,
      digest: Schema.optional(Schema.NullOr(Schema.String)),
      browser_download_url: Schema.String,
    }),
  ),
});

const Release = Schema.Struct({
  version: Schema.String,
  size: Schema.Number,
  sha256: Schema.String,
  url: Schema.String,
});
export type ReleaseUpdate = typeof Release.Type;

const Saved = Schema.Struct({
  checkedAt: Schema.Number,
  blockedAt: Schema.Number,
  blockedUntil: Schema.Number,
  release: Schema.NullOr(Release),
  /** Set while the person is on the Android page of the permission, because Android can end the app there. */
  resumeInstall: Schema.Boolean,
});
type Saved = typeof Saved.Type;

const NOTHING_SAVED: Saved = {
  checkedAt: 0,
  blockedAt: 0,
  blockedUntil: 0,
  release: null,
  resumeInstall: false,
};
const decodeSaved = Schema.decodeUnknownOption(Schema.fromJsonString(Saved));
const decodeLatest = Schema.decodeUnknownOption(LatestRelease);
const decodeLatestText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function isHigher(version: string, installedVersionCode: number): boolean {
  try {
    return androidVersionCode(version) > installedVersionCode;
  } catch {
    return false;
  }
}

/** The update in an answer of `releases/latest`, or null. A file without a SHA-256 is no update. */
export function readRelease(body: unknown, installedVersionCode: number): ReleaseUpdate | null {
  const latest = Option.getOrNull(decodeLatest(body));
  if (!latest) return null;
  const version = latest.tag_name.replace(/^v/, "");
  if (!isHigher(version, installedVersionCode)) return null;
  const apk = latest.assets.find(({ name }) => name === `Deva-Code-${version}-android-arm64.apk`);
  const sha256 = SHA256_DIGEST.exec(apk?.digest ?? "")?.[1];
  if (!apk || !sha256 || !(apk.size > 0)) return null;
  return { version, size: apk.size, sha256, url: apk.browser_download_url };
}

interface LatestReleaseReply {
  readonly status: number;
  readonly body: string | null;
  readonly retryAfter?: string | null;
  readonly rateLimitReset?: string | null;
}

function blockedUntil(reply: LatestReleaseReply, now: number): number {
  if (reply.status !== 403 && reply.status !== 429) return 0;
  const waits = [Number(reply.retryAfter) * 1000, Number(reply.rateLimitReset) * 1000 - now];
  const wait = Math.max(0, ...waits.filter(Number.isFinite));
  return now + Math.min(wait, MAX_BLOCK_MS);
}

/** A block counts only while the clock is plausible. A clock that moved must not stop the checks. */
function isBlocked({ blockedAt, blockedUntil }: Saved, now: number): boolean {
  return now >= blockedAt && now < blockedUntil && blockedUntil - now <= MAX_BLOCK_MS;
}

export interface ReleaseUpdateNative {
  latestRelease(): Promise<LatestReleaseReply>;
  /** Deletes each other file and session. Resolves to true if the file with this hash is complete. */
  keepOnly(sha256: string | null): Promise<boolean>;
  download(url: string, size: number, sha256: string): Promise<void>;
  cancelDownload(): void;
  /** Writes the file into a session of Android and runs all checks. */
  prepareInstall(sha256: string): Promise<void>;
  /** Shows the installer of Android and resolves to its result. */
  confirmInstall(): Promise<string>;
  cancelInstall(): void;
  canInstall(): boolean;
  /** False if Android opened no page. */
  openInstallPermission(): boolean;
}

export interface ReleaseUpdaterDeps {
  readonly installedVersionCode: number;
  readonly native: ReleaseUpdateNative;
  readonly now: () => number;
  readonly load: () => Promise<string | null>;
  readonly save: (value: string) => Promise<void>;
  /** Android ends the app during the update. A rejection stops the installation, so no draft is lost. */
  readonly beforeInstall: () => Promise<void>;
  readonly onChange: (state: ReleaseUpdateState) => void;
}

export type ReleaseUpdateStep =
  | { readonly kind: "available" | "verifying" | "waiting" | "ready" }
  | { readonly kind: "downloading"; readonly percent: number }
  | { readonly kind: "permission"; readonly note: "ask" | "denied" | "no-page" }
  | { readonly kind: "failed"; readonly reason: string };

export interface ReleaseUpdateState {
  readonly release: ReleaseUpdate | null;
  readonly step: ReleaseUpdateStep;
  readonly check: "idle" | "checking" | "current" | "network" | "limited" | "server";
}

export const NO_RELEASE_UPDATE: ReleaseUpdateState = {
  release: null,
  step: { kind: "available" },
  check: "idle",
};

export type ReleaseUpdater = ReturnType<typeof createReleaseUpdater>;

function failureReason(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  return typeof code === "string" ? code : "unknown";
}

export function createReleaseUpdater(deps: ReleaseUpdaterDeps) {
  const { native } = deps;
  let state = NO_RELEASE_UPDATE;
  let saved = NOTHING_SAVED;
  let downloaded = false;
  let loaded = false;
  let showing = false;
  // A cancel starts a new attempt, so the late end of the old one changes nothing.
  let attempt = 0;

  const set = (patch: Partial<ReleaseUpdateState>) => {
    state = { ...state, ...patch };
    deps.onChange(state);
  };
  const setStep = (step: ReleaseUpdateStep) => set({ step });
  const remember = async (patch: Partial<Saved>) => {
    saved = { ...saved, ...patch };
    await deps.save(JSON.stringify(saved)).catch(() => undefined);
  };
  const busy = () => ["downloading", "verifying", "waiting"].includes(state.step.kind);

  async function show(release: ReleaseUpdate | null) {
    const same = release !== null && release.sha256 === state.release?.sha256;
    // keepOnly deletes each other file, so no download may start before it ends.
    showing = true;
    downloaded = await native.keepOnly(release?.sha256 ?? null).catch(() => false);
    showing = false;
    if (same) set({ release });
    else set({ release, step: { kind: downloaded ? "ready" : "available" } });
  }

  async function runCheck(byHand: boolean) {
    if (state.check === "checking" || busy()) return;
    const now = deps.now();
    if (isBlocked(saved, now)) {
      if (byHand) set({ check: "limited" });
      return;
    }
    // A clock that went back must not stop the checks.
    const due = now - saved.checkedAt >= CHECK_INTERVAL_MS || now < saved.checkedAt;
    if (!byHand && !due) return;
    set({ check: "checking" });
    let result: ReleaseUpdateState["check"];
    try {
      const reply = await native.latestRelease();
      const limited = reply.status === 403 || reply.status === 429;
      await remember({ checkedAt: now, blockedAt: now, blockedUntil: blockedUntil(reply, now) });
      const body = reply.status === 200 ? Option.getOrNull(decodeLatestText(reply.body)) : null;
      if (body === null) {
        result = limited ? "limited" : "server";
      } else {
        const release = readRelease(body, deps.installedVersionCode);
        await remember({ release });
        // A download that started meanwhile keeps its file. The next check shows a newer release.
        if (!busy()) await show(release);
        result = release ? "idle" : "current";
      }
    } catch {
      await remember({ checkedAt: now });
      result = "network";
    }
    set({ check: byHand ? result : "idle" });
  }

  async function install(sha256: string) {
    if (!native.canInstall()) return setStep({ kind: "permission", note: "ask" });
    const current = ++attempt;
    setStep({ kind: "verifying" });
    try {
      await deps.beforeInstall();
    } catch {
      if (current === attempt) setStep({ kind: "failed", reason: "drafts" });
      return;
    }
    try {
      await native.prepareInstall(sha256);
      if (current !== attempt) return;
      setStep({ kind: "waiting" });
      const reason = await native.confirmInstall();
      if (current === attempt) setStep({ kind: "failed", reason });
    } catch (error) {
      if (current !== attempt) return;
      downloaded = await native.keepOnly(sha256).catch(() => false);
      setStep({ kind: "failed", reason: failureReason(error) });
    }
  }

  /** The one action of the row: download, install, try again, or open the page of the permission. */
  async function update() {
    const release = state.release;
    if (!release || busy() || showing) return;
    if (state.step.kind === "permission" && !native.canInstall()) {
      await remember({ resumeInstall: true });
      if (native.openInstallPermission()) return;
      await remember({ resumeInstall: false });
      setStep({ kind: "permission", note: "no-page" });
      return;
    }
    if (!downloaded) {
      const current = ++attempt;
      setStep({ kind: "downloading", percent: 0 });
      try {
        await native.download(release.url, release.size, release.sha256);
        if (current !== attempt) return;
        downloaded = true;
      } catch (error) {
        if (current === attempt) setStep({ kind: "failed", reason: failureReason(error) });
        return;
      }
    }
    await install(release.sha256);
  }

  async function resumeInstall() {
    const allowed = native.canInstall();
    await remember({ resumeInstall: false });
    if (allowed && state.release) await install(state.release.sha256);
    else setStep({ kind: "permission", note: "denied" });
  }

  return {
    state: () => state,
    async start() {
      saved = Option.getOrElse(
        decodeSaved(await deps.load().catch(() => null)),
        () => NOTHING_SAVED,
      );
      const { release } = saved;
      await show(release && isHigher(release.version, deps.installedVersionCode) ? release : null);
      loaded = true;
      if (saved.resumeInstall && downloaded) return resumeInstall();
      if (saved.resumeInstall) await remember({ resumeInstall: false });
      await runCheck(false);
    },
    /** The app is in front again. */
    async resume() {
      if (!loaded) return;
      if (state.step.kind === "permission" && (saved.resumeInstall || native.canInstall())) {
        await resumeInstall();
      } else {
        await runCheck(false);
      }
    },
    check: () => runCheck(true),
    update,
    progress(percent: number) {
      if (state.step.kind === "downloading") setStep({ kind: "downloading", percent });
    },
    cancel() {
      if (!busy()) return;
      attempt += 1;
      if (state.step.kind === "downloading") native.cancelDownload();
      else native.cancelInstall();
      setStep({ kind: downloaded ? "ready" : "available" });
    },
  };
}
