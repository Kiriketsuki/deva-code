import { EnvironmentId, type SwarmBoardMessage, type SwarmBoardScreenshot } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { proofFrame, proofImageCacheKey } from "./proof.logic";

function screenshot(seq: number): SwarmBoardScreenshot {
  return {
    id: `image-${seq}`,
    seq,
    agent: "worker",
    caption: "",
    fileName: `${seq}.png`,
    relativeUrl: `/image/${seq}`,
    time: "2026-12-20 09:00:00",
  };
}

describe("Swarm evidence", () => {
  it("keeps the active screenshot in a bounded strip across reordering and URL renewal", () => {
    const screenshots = Array.from({ length: 24 }, (_, i) => screenshot(i + 1));
    const board = { swarmId: "release", screenshots, messages: [] };
    const selected = { swarmId: board.swarmId, shotId: "image-23" };
    const first = proofFrame(board, selected);
    expect(first.shot?.id).toBe(selected.shotId);
    expect(first.thumbnails).toHaveLength(5);
    expect(first.thumbnails).toContain(first.shot);

    const renewed = screenshots.toReversed().map((shot) => ({
      ...shot,
      relativeUrl: `/next/${shot.seq}`,
    }));
    const next = proofFrame({ ...board, screenshots: renewed }, selected);
    expect(next.shot?.relativeUrl).toBe("/next/23");
    expect(next.thumbnails).toHaveLength(5);
    expect(next.thumbnails).toContain(next.shot);
    expect(proofFrame({ ...board, swarmId: "another" }, selected).shot).toBe(screenshots[0]);
    expect(proofFrame({ ...board, screenshots: screenshots.slice(0, 3) }, selected).shot).toBe(
      screenshots[0],
    );
  });

  it("shares renewed URLs only for the same board, environment and posted image", () => {
    const host = EnvironmentId.make("local");
    const shot = screenshot(1);
    const original = proofImageCacheKey(host, "board", shot);
    expect(original).toBeDefined();
    expect(proofImageCacheKey(host, "board", { ...shot, relativeUrl: "/renewed" })).toBe(original);
    expect(proofImageCacheKey(EnvironmentId.make("remote"), "board", shot)).not.toBe(original);
    expect(proofImageCacheKey(host, "other", shot)).not.toBe(original);
    expect(proofImageCacheKey(host, "board", { ...shot, seq: 2 })).not.toBe(original);
    expect(proofImageCacheKey(host, "board", { ...shot, seq: 0 })).toBeUndefined();
  });

  it("never attributes a frame to a post that does not contain it", () => {
    const shot = screenshot(19);
    const message: SwarmBoardMessage = {
      seq: shot.seq,
      agent: shot.agent,
      time: shot.time,
      timestampMs: null,
      text: "Checked the layout",
      mentions: [],
      mentionsAll: false,
      screenshots: [shot],
    };
    const board = { swarmId: "release", screenshots: [shot], messages: [message] };
    expect(proofFrame(board, null).post).toBe(message);
    const different = { ...message, screenshots: [screenshot(20)] };
    expect(proofFrame({ ...board, messages: [different] }, null).post).toBeUndefined();
    expect(proofFrame({ ...board, screenshots: [screenshot(0)] }, null).post).toBeUndefined();
  });
});
