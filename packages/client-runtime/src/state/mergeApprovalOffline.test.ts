import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  type CoordinatorQueueSnapshot,
  type GovernanceMergeApproval,
  type ServerConfig,
} from "@deva/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { mergeScopedSnapshots } from "./coordinatorQueueItems.ts";
import { createCoordinatorQueuesGlobalAtoms, isQueueResultStale } from "./coordinatorQueues.ts";
import {
  buildMergeApprovalCardModel,
  mergeApprovalFromLegacy,
  mergeApprovalLockKey,
  reconcileMergeCardList,
  type MergeApprovalInFlightEntry,
  type MergeApprovalNeedsYouItem,
  type MergeApprovalRecordedOutcome,
  type MergeCardListEntry,
} from "./mergeApprovalCard.ts";

const DESK = EnvironmentId.make("env-desk");
const LAPTOP = EnvironmentId.make("env-laptop");
const THREAD = ThreadId.make("thread-1");

function mergeItem(id: string, prNumber: number, minute: number): MergeApprovalNeedsYouItem {
  return mergeApprovalFromLegacy({
    id,
    threadId: THREAD,
    prUrl: `https://github.com/acme/shop-app/pull/${prNumber}`,
    headSha: "abcdef1234567890abcdef1234567890abcdef12",
    baseRef: "main",
    status: "pending",
    createdAt: IsoDateTime.make(`2026-12-24T10:0${minute}:00.000Z`),
    mainRequest: { prNumber, prTitle: `PR ${prNumber}`, changedLines: 1, reasons: [] },
  } as unknown as GovernanceMergeApproval)!;
}

const FIRST = mergeItem("first", 10, 1);
const SECOND = mergeItem("second", 20, 2);
const THIRD = mergeItem("third", 30, 3);

/** Two computers with the real queue atoms. Only the connection and the server data are sample data. */
function setup() {
  const registry = AtomRegistry.make();
  const connection = Atom.family((_id: EnvironmentId) =>
    Atom.make(AsyncResult.success<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE)).pipe(
      Atom.keepAlive,
    ),
  );
  const query = Atom.family((_id: EnvironmentId) =>
    Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(AsyncResult.initial()).pipe(
      Atom.keepAlive,
    ),
  );
  const { globalSnapshotsAtom } = createCoordinatorQueuesGlobalAtoms({
    catalogValueAtom: Atom.make({
      isReady: true,
      entries: new Map([DESK, LAPTOP].map((id) => [id, { enabled: true }])),
    } as unknown as EnvironmentCatalogState),
    connectionStateAtom: connection,
    serverConfigValueAtom: () =>
      Atom.make({ environment: { alwaysOn: true } } as unknown as ServerConfig),
    globalSnapshotAtom: query,
  });
  registry.mount(globalSnapshotsAtom);

  const connect = (id: EnvironmentId, at: number) =>
    registry.set(
      connection(id),
      AsyncResult.success({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected" as const,
        connectedSince: at,
      }),
    );
  const lose = (id: EnvironmentId) =>
    registry.set(
      connection(id),
      AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, phase: "backoff" as const }),
    );
  const receive = (
    id: EnvironmentId,
    at: number,
    needsYou: ReadonlyArray<MergeApprovalNeedsYouItem>,
  ) =>
    registry.set(
      query(id),
      AsyncResult.success(
        {
          sequence: NonNegativeInt.make(1),
          counts: { openNeedsYou: needsYou.length, openWaits: 0, activeDecisions: 0 },
          needsYou,
          waits: [],
          decisions: [],
        } as unknown as CoordinatorQueueSnapshot,
        { timestamp: at, waiting: true },
      ),
    );

  let entries: ReadonlyArray<MergeCardListEntry> = [];
  const outcomes = new Map<string, MergeApprovalRecordedOutcome>();
  const inFlight = new Map<string, MergeApprovalInFlightEntry>();
  /** One render of the list: the id, the state and the buttons of each card, in order. */
  const cards = () => {
    const snapshots = registry.get(globalSnapshotsAtom);
    entries = reconcileMergeCardList({
      previous: entries,
      items: mergeScopedSnapshots(snapshots).needsYou,
      unfilteredSnapshots: snapshots,
      outcomes,
      inFlight,
    });
    return entries.map((entry) => {
      const model = buildMergeApprovalCardModel({
        item: entry.item,
        inFlight: inFlight.get(entry.key),
        canDecide: true,
        constitutionSummary: { threadRole: "owner", revision: 1 },
        offline: entry.offline,
        closedOutcome: entry.closedOutcome,
      })!;
      const active = !model.primaryDisabled;
      expect(entry.offline).toBe(model.state === "offline");
      expect(model.declineDisabled).toBe(!active);
      if (model.state === "offline") {
        expect(model.showViewMergeRules).toBe(true);
        expect(model.viewMergeRulesDisabled).toBe(false);
      }
      return `${model.approvalId} ${model.state} ${active ? "on" : "off"}`;
    });
  };

  connect(DESK, 100_000);
  connect(LAPTOP, 100_000);
  receive(DESK, 110_000, [FIRST, THIRD]);
  receive(LAPTOP, 110_000, [SECOND]);
  return {
    cards,
    connect,
    lose,
    receive,
    outcomes,
    inFlight,
    [Symbol.dispose]: () => registry.dispose(),
  };
}

const ALL_ON = ["first ready on", "second ready on", "third ready on"];
const DESK_OFF = ["first offline off", "second ready on", "third offline off"];

describe("merge cards of a disconnected computer", () => {
  it("turns off only the cards of the lost computer until new data arrives, and keeps the order", () => {
    using screen = setup();
    expect(screen.cards()).toEqual(ALL_ON);

    screen.lose(DESK);
    expect(screen.cards()).toEqual(DESK_OFF);

    // The connection is back, but the list is still the saved copy.
    screen.connect(DESK, 200_000);
    expect(screen.cards()).toEqual(DESK_OFF);

    // The same list from the new connection is new data too.
    screen.receive(DESK, 200_000, [FIRST, THIRD]);
    expect(screen.cards()).toEqual(ALL_ON);
  });

  it.each([
    { age: 3_000, stale: false },
    { age: 10_000, stale: true },
  ])("allows a small clock error: data $age ms before the connection", ({ age, stale }) => {
    const connectedSince = 200_000;
    const data = AsyncResult.success({} as CoordinatorQueueSnapshot, {
      timestamp: connectedSince - age,
    });
    expect(isQueueResultStale(data, connectedSince)).toBe(stale);
    // A failed query still shows its last data, so the time of that data counts.
    const failed = AsyncResult.fail(new Error("lost"), { previousSuccess: Option.some(data) });
    expect(isQueueResultStale(failed, connectedSince)).toBe(stale);
  });

  it("turns off the cards of a list that opens during the loss", () => {
    using screen = setup();
    screen.lose(DESK);
    expect(screen.cards()).toEqual(DESK_OFF);
  });

  it("closes a card that was merged elsewhere only after the new data arrives", () => {
    using screen = setup();
    screen.cards();
    screen.lose(DESK);
    screen.cards();
    screen.connect(DESK, 200_000);
    expect(screen.cards()).toEqual(DESK_OFF);
    screen.receive(DESK, 210_000, [THIRD]);
    expect(screen.cards()).toEqual(["first closed off", "second ready on", "third ready on"]);
  });

  it("does not close a card because an older saved copy does not list it", () => {
    using screen = setup();
    screen.cards();
    screen.receive(DESK, 105_000, [THIRD]);
    screen.lose(DESK);
    expect(screen.cards()).toEqual(DESK_OFF);
  });

  it("keeps an action in flight and a recorded result during the loss", () => {
    using screen = setup();
    screen.cards();
    screen.inFlight.set(mergeApprovalLockKey(DESK, "first"), {
      kind: "connection_lost",
      environmentId: DESK,
      action: "approve",
      seenSnapshots: new Set(),
    });
    screen.outcomes.set(mergeApprovalLockKey(DESK, "third"), {
      environmentId: DESK,
      threadId: THREAD,
      outcome: "merged",
      cause: null,
    });
    // The loss comes before the next render, so no earlier closed entry protects the result.
    screen.lose(DESK);
    const during = ["first connection_lost off", "second ready on", "third closed off"];
    expect(screen.cards()).toEqual(during);
    screen.connect(DESK, 200_000);
    expect(screen.cards()).toEqual(during);
  });

  it("does not open a closed card again from an older saved copy", () => {
    using screen = setup();
    screen.cards();
    screen.receive(DESK, 120_000, [THIRD]);
    const closed = ["first closed off", "second ready on"];
    expect(screen.cards().slice(0, 2)).toEqual(closed);
    // The list with resolved items is a second query, so its saved copy can be older.
    screen.receive(DESK, 115_000, [FIRST, THIRD]);
    screen.lose(DESK);
    expect(screen.cards().slice(0, 2)).toEqual(closed);
  });

  it("keeps the button that only opens the Merge rules page on", () => {
    const item: MergeApprovalNeedsYouItem = {
      ...FIRST,
      mergeApproval: {
        ...FIRST.mergeApproval,
        lastError: "Main merges are paused.",
        lastErrorCode: "main_merges_paused",
      },
    };
    expect(buildMergeApprovalCardModel({ item, canDecide: true, offline: true })).toMatchObject({
      state: "offline",
      showOpenMergeRules: true,
      openMergeRulesDisabled: false,
      showOpenPr: true,
    });
  });
});
