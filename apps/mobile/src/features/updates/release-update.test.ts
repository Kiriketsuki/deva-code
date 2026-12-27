import { describe, expect, it, vi } from "vite-plus/test";

import {
  CHECK_INTERVAL_MS,
  createReleaseUpdater,
  readRelease,
  type ReleaseUpdaterDeps,
  type ReleaseUpdateState,
} from "./release-update";

const SHA = "a".repeat(64);
const HOUR = 3_600_000;
const INSTALLED = 44_006;

function answer(version = "0.45.0", asset: Record<string, unknown> = {}) {
  return {
    tag_name: `v${version}`,
    assets: [
      {
        name: "SHA256SUMS",
        size: 187,
        digest: `sha256:${"b".repeat(64)}`,
        browser_download_url: "x",
      },
      {
        name: `Deva-Code-${version}-android-arm64.apk`,
        size: 106_756_877,
        digest: `sha256:${SHA}`,
        browser_download_url: `https://github.com/Kiriketsuki/deva-code/releases/download/v${version}/Deva-Code-${version}-android-arm64.apk`,
        ...asset,
      },
    ],
  };
}

describe("readRelease", () => {
  it("reads the APK of a higher version", () => {
    expect(readRelease(answer(), INSTALLED)).toMatchObject({
      version: "0.45.0",
      size: 106_756_877,
      sha256: SHA,
    });
  });

  it.each([
    ["the installed version", answer("0.44.6")],
    ["a lower version", answer("0.43.99")],
    ["a tag that is no version", answer("next")],
    ["a version that does not fit", answer("0.45.1000")],
    ["no APK", { tag_name: "v0.45.0", assets: [] }],
    ["no digest", answer("0.45.0", { digest: null })],
    ["a digest of another kind", answer("0.45.0", { digest: `sha512:${SHA}` })],
    ["an empty file", answer("0.45.0", { size: 0 })],
    ["an unknown form", { message: "Not Found" }],
  ])("finds no update for %s", (_name, body) => {
    expect(readRelease(body, INSTALLED)).toBeNull();
  });
});

function failure(code: string) {
  return Object.assign(new Error(code), { code });
}

function setup(saved: string | null = null, options: { readonly downloaded?: boolean } = {}) {
  const world = {
    now: 1_000 * HOUR,
    saved,
    downloaded: options.downloaded ?? false,
    allowed: true,
    requests: 0,
    downloads: 0,
    kept: [] as (string | null)[],
    reply: { status: 200, body: JSON.stringify(answer()) } as Awaited<
      ReturnType<ReleaseUpdaterDeps["native"]["latestRelease"]>
    >,
    offline: false,
    download: async (): Promise<void> => undefined,
    prepare: async (): Promise<void> => undefined,
    confirm: async (): Promise<string> => "cancelled",
    pagesOpened: 0,
    pageOpens: true,
    prepared: 0,
    answer: async (): Promise<void> => undefined,
    saveDrafts: async (): Promise<void> => undefined,
    states: [] as ReleaseUpdateState[],
  };
  const updater = createReleaseUpdater({
    installedVersionCode: INSTALLED,
    now: () => world.now,
    load: async () => world.saved,
    save: async (value) => {
      world.saved = value;
    },
    beforeInstall: () => world.saveDrafts(),
    onChange: (state) => world.states.push(state),
    native: {
      latestRelease: async () => {
        world.requests += 1;
        await world.answer();
        if (world.offline) throw failure("network");
        return world.reply;
      },
      keepOnly: async (sha256) => {
        world.kept.push(sha256);
        if (sha256 === null) world.downloaded = false;
        return world.downloaded;
      },
      download: async () => {
        world.downloads += 1;
        await world.download();
        world.downloaded = true;
      },
      cancelDownload: () => undefined,
      prepareInstall: () => {
        world.prepared += 1;
        return world.prepare();
      },
      confirmInstall: () => world.confirm(),
      cancelInstall: () => undefined,
      canInstall: () => world.allowed,
      openInstallPermission: () => {
        world.pagesOpened += 1;
        return world.pageOpens;
      },
    },
  });
  return { world, updater };
}

describe("the check", () => {
  it("asks when the app opens, and then not for 6 hours, also after a restart", async () => {
    const first = setup();
    await first.updater.start();
    expect(first.updater.state().step).toEqual({ kind: "available" });

    const second = setup(first.world.saved);
    await second.updater.start();
    expect(second.world.requests).toBe(0);
    expect(second.updater.state().release?.version).toBe("0.45.0");

    second.world.now += CHECK_INTERVAL_MS - 1;
    await second.updater.resume();
    expect(second.world.requests).toBe(0);
    second.world.now += 1;
    await second.updater.resume();
    expect(second.world.requests).toBe(1);
  });

  it.each([403, 429])("stays silent after %i and waits until the reset", async (status) => {
    const { world, updater } = setup();
    world.reply = { status, body: null, rateLimitReset: String((world.now + 8 * HOUR) / 1000) };
    await updater.start();
    expect(updater.state().check).toBe("idle");

    world.now += 7 * HOUR;
    await updater.resume();
    expect(world.requests).toBe(1);
    await updater.check();
    expect(world.requests).toBe(1);
    expect(updater.state().check).toBe("limited");

    world.now += HOUR;
    await updater.resume();
    expect(world.requests).toBe(2);
  });

  it.each([
    ["back before the block began", -48 * HOUR],
    ["back by years", -20_000 * HOUR],
  ])("drops a block after the clock moves %s", async (_name, change) => {
    const { world, updater } = setup();
    world.now = 30_000 * HOUR;
    world.reply = { status: 429, body: null, retryAfter: "7200" };
    await updater.start();
    world.now += change;
    await updater.check();
    expect(world.requests).toBe(2);
  });

  it("drops a saved block that ends more than 24 hours from now", async () => {
    const { world, updater } = setup(
      JSON.stringify({
        checkedAt: 0,
        blockedAt: 0,
        blockedUntil: 1_000_000 * HOUR,
        release: null,
        resumeInstall: false,
      }),
    );
    await updater.start();
    expect(world.requests).toBe(1);
  });

  it("does nothing harmful when the app comes back before and during the first check", async () => {
    const { world, updater } = setup();
    await updater.resume();
    expect(world.requests).toBe(0);
    let finish!: () => void;
    world.answer = () => new Promise((resolve) => (finish = resolve));
    const starting = updater.start();
    await vi.waitFor(() => expect(updater.state().check).toBe("checking"));
    await updater.resume();
    finish();
    await starting;
    expect(world.requests).toBe(1);
    expect(updater.state().release?.version).toBe("0.45.0");
  });

  it("says why a check by hand failed, and hides the failure of an automatic check", async () => {
    const { world, updater } = setup();
    world.offline = true;
    await updater.start();
    expect(updater.state().check).toBe("idle");
    await updater.check();
    expect(updater.state().check).toBe("network");
  });

  it("forgets an update that is installed now, and deletes its file", async () => {
    const old = setup();
    old.world.reply = { status: 200, body: JSON.stringify(answer("0.44.7")) };
    await old.updater.start();
    const saved = old.world.saved!.replaceAll("0.44.7", "0.44.6");
    const { world, updater } = setup(saved, { downloaded: true });
    await updater.start();
    expect(updater.state().release).toBeNull();
    expect(world.kept).toEqual([null]);
  });

  it("deletes the old file when a newer version exists", async () => {
    const { world, updater } = setup();
    await updater.start();
    await updater.update();
    const newer = "c".repeat(64);
    world.reply = {
      status: 200,
      body: JSON.stringify(answer("0.46.0", { digest: `sha256:${newer}` })),
    };
    world.downloaded = false;
    await updater.check();
    expect(world.kept.at(-1)).toBe(newer);
    expect(updater.state()).toMatchObject({
      release: { version: "0.46.0" },
      step: { kind: "available" },
    });
  });
});

describe("the update", () => {
  it("keeps a download that starts while a check still runs", async () => {
    const { world, updater } = setup();
    await updater.start();
    const kept = world.kept.length;
    const checking = updater.check();
    let finish!: () => void;
    world.download = () => new Promise((resolve) => (finish = resolve));
    const running = updater.update();
    await checking;
    expect(world.kept).toHaveLength(kept);
    expect(updater.state()).toMatchObject({ check: "idle", step: { kind: "downloading" } });
    finish();
    await running;
  });

  it("downloads, checks and waits for Android after one tap", async () => {
    const { world, updater } = setup();
    await updater.start();
    await updater.update();
    expect([...new Set(world.states.map((state) => state.step.kind))]).toEqual([
      "available",
      "downloading",
      "verifying",
      "waiting",
      "failed",
    ]);
    expect(updater.state().step).toEqual({ kind: "failed", reason: "cancelled" });
  });

  it("tries again without a new download after the person cancels in Android", async () => {
    const { world, updater } = setup();
    await updater.start();
    await updater.update();
    await updater.update();
    expect(world.downloads).toBe(1);
  });

  it("offers a new download after the connection stops", async () => {
    const { world, updater } = setup();
    await updater.start();
    world.download = async () => Promise.reject(failure("network"));
    await updater.update();
    expect(updater.state().step).toEqual({ kind: "failed", reason: "network" });
    world.download = async () => undefined;
    await updater.update();
    expect(world.downloads).toBe(2);
  });

  it("never reaches the installer with a file that fails a check, and downloads it again", async () => {
    const { world, updater } = setup();
    await updater.start();
    let confirmed = 0;
    world.confirm = async () => {
      confirmed += 1;
      return "cancelled";
    };
    // The native side deletes a file that fails a check.
    world.prepare = async () => {
      world.downloaded = false;
      throw failure("certificate");
    };
    await updater.update();
    expect(updater.state().step).toEqual({ kind: "failed", reason: "certificate" });
    expect(confirmed).toBe(0);
    await updater.update();
    expect(world.downloads).toBe(2);
  });

  it("stops before the installation when unsaved drafts could not be saved", async () => {
    const { world, updater } = setup();
    await updater.start();
    world.saveDrafts = async () => Promise.reject(new Error("no space"));
    await updater.update();
    expect(updater.state().step).toEqual({ kind: "failed", reason: "drafts" });
    expect(world.prepared).toBe(0);

    world.saveDrafts = async () => undefined;
    await updater.update();
    expect(world.prepared).toBe(1);
    expect(world.downloads).toBe(1);
  });

  it("goes back to the start after Cancel, and ignores the late end of that download", async () => {
    const { world, updater } = setup();
    await updater.start();
    let stop!: (error: Error) => void;
    world.download = () => new Promise((_, reject) => (stop = reject));
    const running = updater.update();
    updater.progress(41);
    expect(updater.state().step).toEqual({ kind: "downloading", percent: 41 });
    updater.cancel();
    expect(updater.state().step).toEqual({ kind: "available" });
    stop(failure("cancelled"));
    await running;
    updater.progress(42);
    expect(updater.state().step).toEqual({ kind: "available" });
  });

  it("asks for the permission, says that it is missing, and goes on once Android allows it", async () => {
    const { world, updater } = setup();
    world.allowed = false;
    await updater.start();
    await updater.update();
    expect(updater.state().step).toEqual({ kind: "permission", note: "ask" });

    await updater.update();
    expect(world.pagesOpened).toBe(1);
    await updater.resume();
    expect(updater.state().step).toEqual({ kind: "permission", note: "denied" });

    world.allowed = true;
    await updater.resume();
    expect(updater.state().step).toEqual({ kind: "failed", reason: "cancelled" });
    expect(world.downloads).toBe(1);
  });

  it("says where the setting is when Android opens no page, and does not install later by itself", async () => {
    const { world, updater } = setup();
    world.allowed = false;
    world.pageOpens = false;
    await updater.start();
    await updater.update();
    await updater.update();
    expect(updater.state().step).toEqual({ kind: "permission", note: "no-page" });

    const later = setup(world.saved, { downloaded: true });
    await later.updater.start();
    expect(later.updater.state().step).toEqual({ kind: "ready" });

    world.allowed = true;
    await updater.resume();
    expect(world.prepared).toBe(1);
  });

  it("goes on after Android ended the app with the change of the permission", async () => {
    const before = setup();
    before.world.allowed = false;
    await before.updater.start();
    await before.updater.update();
    await before.updater.update();

    const after = setup(before.world.saved, { downloaded: true });
    await after.updater.start();
    expect(after.world.states.map((state) => state.step.kind)).toContain("waiting");

    // Android can clear the cache in the meantime. The installer must not open by itself later.
    const cleared = setup(before.world.saved);
    await cleared.updater.start();
    const downloadedLater = setup(cleared.world.saved, { downloaded: true });
    await downloadedLater.updater.start();
    expect(downloadedLater.updater.state().step).toEqual({ kind: "ready" });

    const later = setup(after.world.saved, { downloaded: true });
    await later.updater.start();
    expect(later.updater.state().step).toEqual({ kind: "ready" });
  });
});
