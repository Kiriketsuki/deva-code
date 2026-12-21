import type {
  EnvironmentId,
  SwarmBoardMessage,
  SwarmBoardScreenshot,
  SwarmBoardSnapshot,
} from "@deva/contracts";

const THUMBNAILS = 5;

export type EvidenceSelection = {
  readonly swarmId: string;
  readonly shotId: string;
};

export type BoardSource = { readonly agent: string } | { readonly seq: number };

// The server identifies images by file path. A repost can replace the file, and a
// narrator frame has no post number, so keep that frame on the URL cache key.
export function proofImageCacheKey(
  environmentId: EnvironmentId,
  swarmId: string,
  shot: SwarmBoardScreenshot,
) {
  return shot.seq === 0
    ? undefined
    : `swarm-image:${JSON.stringify([environmentId, swarmId, shot.id, shot.seq])}`;
}

export function proofFrame(
  snapshot: Pick<SwarmBoardSnapshot, "swarmId" | "screenshots" | "messages">,
  selected: EvidenceSelection | null,
) {
  const { screenshots, messages } = snapshot;
  const index =
    selected?.swarmId === snapshot.swarmId
      ? Math.max(
          0,
          screenshots.findIndex((shot) => shot.id === selected.shotId),
        )
      : 0;
  const shot = screenshots[index];
  const pageStart = Math.floor(index / THUMBNAILS) * THUMBNAILS;
  const start = Math.min(pageStart, Math.max(0, screenshots.length - THUMBNAILS));
  return {
    shot,
    index,
    start,
    thumbnails: screenshots.slice(start, start + THUMBNAILS),
    post: shot ? sourcePost(messages, shot) : messages.at(-1),
  };
}

function sourcePost(messages: readonly SwarmBoardMessage[], shot: SwarmBoardScreenshot) {
  // Narrator frames have no corresponding post. The board may also have dropped an older post.
  if (shot.seq === 0) return undefined;
  return messages.find(
    (post) =>
      post.seq === shot.seq &&
      post.agent === shot.agent &&
      post.screenshots.some((image) => image.id === shot.id),
  );
}
