import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useBackgroundAlerts, type BackgroundAlertsStatus } from "./backgroundAlerts";

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const service = {
    running: vi.fn(() => false),
    start: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
  };
  const status = vi.fn<(status: BackgroundAlertsStatus) => void>();
  function Host({ enabled }: { enabled: boolean }) {
    useBackgroundAlerts(
      {
        ready: true,
        android: true,
        active: true,
        enabled,
        hasMachine: true,
        granted: true,
        channel: null,
      },
      service,
      status,
    );
    return null;
  }
  return {
    ...service,
    status,
    render: (enabled: boolean) => act(async () => root.render(<Host enabled={enabled} />)),
    hide: () => act(async () => root.render(null)),
    async [Symbol.asyncDispose]() {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it.each(["unmount", "off"])(
  "cancels an outstanding start on %s and ignores the old result after restart",
  async (reason) => {
    const pending = Promise.withResolvers<boolean>();
    await using screen = setup();
    screen.start.mockReturnValueOnce(pending.promise);
    await screen.render(true);
    expect(screen.start).toHaveBeenCalledOnce();
    if (reason === "off") await screen.render(false);
    else await screen.hide();
    expect(screen.stop).toHaveBeenCalledOnce();
    await screen.render(true);
    await act(async () => pending.resolve(false));
    expect(screen.start).toHaveBeenCalledTimes(2);
    expect(screen.status).toHaveBeenLastCalledWith("running");
  },
);

it.each(["unmount", "off"])("queues a new start behind a pending stop after %s", async (reason) => {
  await using screen = setup();
  let running = true;
  const stopped = Promise.withResolvers<void>();
  screen.running.mockImplementation(() => running);
  screen.stop.mockImplementation(() =>
    stopped.promise.then(() => {
      running = false;
    }),
  );
  screen.start.mockImplementation(async () => {
    if (screen.stop.mock.calls.length) await stopped.promise;
    running = true;
    return true;
  });
  await screen.render(true);
  if (reason === "off") await screen.render(false);
  else await screen.hide();
  expect(screen.stop).toHaveBeenCalledOnce();
  await screen.render(true);
  await act(async () => stopped.resolve());
  expect(running).toBe(true);
  expect(screen.status).toHaveBeenLastCalledWith("running");
});
