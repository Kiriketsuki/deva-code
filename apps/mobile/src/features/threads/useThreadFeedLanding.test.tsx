import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import { useThreadFeedLanding } from "./useThreadFeedLanding";

type LandingInput = Parameters<typeof useThreadFeedLanding>[0];

function renderLandings(steps: ReadonlyArray<Partial<LandingInput>>, landAfter?: number) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  let landing: ReturnType<typeof useThreadFeedLanding> | undefined;
  function Probe(props: LandingInput) {
    landing = useThreadFeedLanding(props);
    return null;
  }
  return steps.map((step, index) => {
    act(() =>
      root.render(
        <Probe
          feedKey="thread"
          contentLive={true}
          loadedRowCount={0}
          shownRowCount={0}
          {...step}
        />,
      ),
    );
    if (index === landAfter) act(() => landing?.land());
    return landing;
  });
}

function renderSteps(steps: ReadonlyArray<Partial<LandingInput>>, landAfter?: number) {
  return renderLandings(steps, landAfter).map((landing) => landing?.settling);
}

const empty = { loadedRowCount: 0, shownRowCount: 0 };
const sent = { loadedRowCount: 0, shownRowCount: 3 };
const confirmed = { loadedRowCount: 1, shownRowCount: 3 };
const history = { loadedRowCount: 40, shownRowCount: 40 };

describe("useThreadFeedLanding", () => {
  it("shows the creation message until the measured feed takes over, even on early confirmation", () => {
    const opening = { ...confirmed, contentLive: false, creationMessageId: "first" };
    const frames = renderLandings([opening, confirmed, confirmed], 2);
    expect(frames.map((frame) => [frame?.openingMessageId, frame?.settling])).toEqual([
      ["first", true],
      ["first", true],
      [undefined, false],
    ]);
    const switched = renderLandings([opening, { ...history, feedKey: "other" }]);
    expect(switched[1]?.openingMessageId).toBeUndefined();
  });

  // regression: #477 the first message of a thread disappeared when the server confirmed it
  it("keeps a sent first message on the screen when the server confirms it", () => {
    expect(renderSteps([empty, sent, confirmed])).toEqual([false, false, false]);
  });

  it("hides loaded history until the list lands", () => {
    expect(renderSteps([empty, history, history], 1)).toEqual([false, false, false]);
    expect(renderSteps([empty, history])).toEqual([false, true]);
  });

  it("hides history that arrives behind a message waiting on an old empty copy", () => {
    const waiting = { ...sent, contentLive: false };
    expect(renderSteps([waiting, waiting, history])).toEqual([false, false, true]);
  });

  it("keeps a thread made without a connection on the screen when the connection comes", () => {
    const made = { loadedRowCount: 1, shownRowCount: 1, contentLive: false };
    expect(renderSteps([made, made, { ...made, contentLive: true }, confirmed], 0)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("hides the history of the next thread", () => {
    expect(renderSteps([sent, { ...history, feedKey: "next" }])).toEqual([false, true]);
  });
});
