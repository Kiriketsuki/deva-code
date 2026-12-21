import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarMenu, SidebarProvider } from "../ui/sidebar";
import { SidebarCoordinatorQueueItems } from "./SidebarCoordinatorQueueItems";

function items(openNeedsYou: number, openWaits: number, onOpen = vi.fn()) {
  return (
    <SidebarProvider>
      <SidebarMenu>
        <SidebarCoordinatorQueueItems
          openNeedsYou={openNeedsYou}
          openWaits={openWaits}
          onOpen={onOpen}
        />
      </SidebarMenu>
    </SidebarProvider>
  );
}

const needsYouBadge = () => document.querySelector('[data-slot="coordinator-queues-badge"]');
const waitsBadge = () => document.querySelector('[data-slot="coordinator-waits-badge"]');

describe("SidebarCoordinatorQueueItems", () => {
  it("shows waits only on the quiet clock control and opens Waiting For", async () => {
    const onOpen = vi.fn();
    await using screen = await render(items(0, 2, onOpen));
    await expect
      .element(screen.getByRole("button", { name: "Coordinator queues", exact: true }))
      .toBeVisible();
    const waits = screen.getByRole("button", { name: "Waiting For, 2 waits" });
    await expect.element(waits).toBeVisible();
    expect(needsYouBadge()).toBeNull();
    expect(waitsBadge()?.textContent).toBe("2");
    expect(waitsBadge()?.className).not.toContain("bg-destructive");
    await waits.click();
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("waiting-for");
  });

  it("shows Needs You items only on the red inbox badge and opens Needs You", async () => {
    const onOpen = vi.fn();
    await using screen = await render(items(3, 0, onOpen));
    const inbox = screen.getByRole("button", { name: "Coordinator queues, 3 items need you" });
    await expect.element(inbox).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Waiting For", exact: true }))
      .toBeVisible();
    expect(needsYouBadge()?.textContent).toBe("3");
    expect(needsYouBadge()?.className).toContain("bg-destructive");
    expect(waitsBadge()).toBeNull();
    await inbox.click();
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("needs-you");
  });

  it("keeps the two counts on separate badges when both are open", async () => {
    await using screen = await render(items(1, 5));
    await expect
      .element(screen.getByRole("button", { name: "Coordinator queues, 1 item needs you" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Waiting For, 5 waits" }))
      .toBeVisible();
    expect(needsYouBadge()?.textContent).toBe("1");
    expect(waitsBadge()?.textContent).toBe("5");
  });

  it("shows no badge when nothing is open", async () => {
    await using screen = await render(items(0, 0));
    await expect
      .element(screen.getByRole("button", { name: "Waiting For", exact: true }))
      .toBeVisible();
    expect(needsYouBadge()).toBeNull();
    expect(waitsBadge()).toBeNull();
  });
});
