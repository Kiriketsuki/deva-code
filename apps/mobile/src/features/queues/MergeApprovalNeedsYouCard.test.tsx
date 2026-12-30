import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  EnvironmentId,
  GovernanceMergeDeniedError,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouMergeApproval,
  type CoordinatorQueueSnapshot,
  type GovernanceMergeApproval,
} from "@deva/contracts";
import {
  MERGE_APPROVAL_APPROVE_OPTION_ID,
  MERGE_APPROVAL_DECLINE_OPTION_ID,
  setMergeGuardClockForTesting,
  syncMergeApprovalsWithSnapshot,
} from "@deva/client-runtime/state/merge-approval-card";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  resolveNeedsYou: vi.fn(),
  announce: vi.fn(),
  openPr: vi.fn(),
  openMergeRules: vi.fn(),
  navigate: vi.fn(),
  listApprovals: vi.fn(),
  decideApproval: vi.fn(),
  executeMerge: vi.fn(),
  summary: vi.fn(),
  constitutionGet: vi.fn(),
  constitutionUpdate: vi.fn(),
  layoutWidth: 360,
  layoutHeight: 224,
  layoutY: 0,
  fontScale: 1,
}));

type Children = { children?: ReactNode };

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for React Native views and native accessibility announcements. The registry and card state are real. */
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AccessibilityInfo: {
    announceForAccessibility: mocks.announce,
    announceForAccessibilityWithOptions: (text: string) => mocks.announce(text),
  },
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 2, fontScale: mocks.fontScale }),
  View: ({
    children,
    className,
    style,
    onLayout,
  }: Children & {
    className?: string;
    style?: { readonly minHeight?: number };
    onLayout?: (event: {
      nativeEvent: { layout: { width: number; height: number; y: number } };
    }) => void;
  }) => (
    <div
      className={className}
      data-min-height={style?.minHeight}
      onClick={
        onLayout
          ? () =>
              onLayout({
                nativeEvent: {
                  layout: {
                    width: mocks.layoutWidth,
                    height: mocks.layoutHeight,
                    y: mocks.layoutY,
                  },
                },
              })
          : undefined
      }
    >
      {children}
    </div>
  ),
  Pressable: (
    props: Children & {
      className?: string;
      disabled?: boolean;
      accessibilityLabel?: string;
      onPress: () => void;
      onPressIn?: () => void;
    },
  ) => (
    <button
      type="button"
      className={props.className}
      disabled={props.disabled}
      aria-label={props.accessibilityLabel}
      onMouseDown={props.onPressIn}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mocks.navigate }),
}));
vi.mock("../../native/useOpenPullRequest", () => ({
  useNavigateToPullRequest: () => mocks.openPr,
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: (ref: { environmentId: string; threadId: string }) => ({
    title: "Owner: Shop",
    constitutionSummary: mocks.summary(ref),
  }),
  readThreadShell: () => ({ projectId: "proj-1" }),
}));
vi.mock("../../state/coordinatorQueues", () => ({
  coordinatorQueuesEnvironment: {},
  queueConnectedAtom: () => Atom.make(true),
  queueConnectedSinceAtom: () => Atom.make(0),
}));
vi.mock("../../state/threadConstitution", () => ({
  threadConstitutionEnvironment: { cachedAtom: () => cachedConstitution },
}));
vi.mock("../../state/threadGovernance", () => ({
  threadGovernanceEnvironment: {},
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: (props: { colorClassName?: string }) => (
    <i data-spinner data-color={props.colorClassName} />
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    className,
    numberOfLines,
  }: Children & { className?: string; numberOfLines?: number }) => (
    <span className={className} data-lines={numberOfLines ?? "unbounded"}>
      {children}
    </span>
  ),
}));
vi.mock("../../components/ui/Toast", () => ({
  Toast: (props: { message: string; description?: string; tone?: string }) => (
    <output data-tone={props.tone}>
      {props.message}
      {props.description ? ` ${props.description}` : ""}
    </output>
  ),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { GovernanceMergeApprovalCard } from "../threads/GovernanceMergeApprovalCard";
import { MergeApprovalNeedsYouCard } from "./MergeApprovalNeedsYouCard";

const cachedConstitution = Atom.make<{
  threadRole: string;
  revision: number;
} | null>(null);
const ENV = EnvironmentId.make("env-1");
const THREAD = ThreadId.make("thread-1");

function makeMergeItem(
  overrides: Omit<Partial<CoordinatorNeedsYouItem>, "mergeApproval"> & {
    readonly mergeApproval?: Partial<CoordinatorNeedsYouMergeApproval>;
  } = {},
): CoordinatorNeedsYouItem {
  const approvalId = overrides.mergeApproval?.approvalId ?? "appr-1";
  return {
    id: CoordinatorNeedsYouId.make(`merge-approval:${approvalId}`),
    threadId: THREAD,
    projectId: null,
    title: "Merge #412 into main, shop-app",
    summary: "",
    category: "risk",
    priority: "high",
    options: [
      { id: MERGE_APPROVAL_APPROVE_OPTION_ID, label: "Approve once", tone: "primary" },
      { id: MERGE_APPROVAL_DECLINE_OPTION_ID, label: "Decline", tone: "danger" },
    ],
    revision: PositiveInt.make(1),
    allowCustomAnswer: false,
    defaultTaken: null,
    visualArtifact: null,
    mergeApproval: {
      approvalId,
      prUrl: "https://github.com/acme/shop-app/pull/412",
      repository: "acme/shop-app",
      prNumber: NonNegativeInt.make(412),
      prTitle: "Fix the login timeout",
      baseRef: "main",
      headSha: "abcdef1234567890abcdef1234567890abcdef12",
      changedLines: NonNegativeInt.make(84),
      checksPassed: NonNegativeInt.make(12),
      checksTotal: NonNegativeInt.make(12),
      reasons: ["This thread uses the Human only rule for main merges."],
      causes: [{ code: "human_only_rule", kind: "user_must_decide" }],
      lastError: null,
      lastErrorCode: null,
      ...overrides.mergeApproval,
    },
    status: overrides.status ?? "open",
    chosenOptionId: overrides.chosenOptionId ?? null,
    humanNote: overrides.humanNote ?? null,
    steerStatus: overrides.steerStatus ?? "none",
    steerDelivery: null,
    steerRunId: null,
    steerError: null,
    createdAt: IsoDateTime.make("2026-12-24T10:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-12-24T10:00:00.000Z"),
    resolvedAt: null,
  };
}

function makeSnapshot(
  sequence: number,
  needsYou: ReadonlyArray<CoordinatorNeedsYouItem>,
): CoordinatorQueueSnapshot {
  return {
    sequence: NonNegativeInt.make(sequence),
    counts: {
      openNeedsYou: NonNegativeInt.make(needsYou.filter((i) => i.status === "open").length),
      openWaits: NonNegativeInt.make(0),
      activeDecisions: NonNegativeInt.make(0),
    },
    waits: [],
    needsYou,
    decisions: [],
  };
}

function createHarness(
  initialItems: ReadonlyArray<CoordinatorNeedsYouItem>,
  options?: { readonly initialLoading?: boolean },
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let guardNow = 1_000;
  const restoreGuardClock = setMergeGuardClockForTesting(() => guardNow);
  for (const fn of Object.values(mocks)) {
    if (typeof fn === "function") fn.mockReset();
  }
  mocks.summary.mockReturnValue({ threadRole: "owner", revision: 1 });
  mocks.layoutWidth = 360;
  mocks.layoutHeight = 224;
  mocks.layoutY = 0;
  mocks.fontScale = 1;
  const registry = AtomRegistry.make();
  const permission = Atom.make(true);
  let seq = 1;
  const initialValue = options?.initialLoading
    ? AsyncResult.initial<CoordinatorQueueSnapshot, Error>()
    : AsyncResult.success(makeSnapshot(seq, initialItems));
  const globalAtom = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
    initialValue,
  ).pipe(Atom.keepAlive);
  const threadAtom = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
    initialValue,
  ).pipe(Atom.keepAlive);
  const resolvedThreadAtom = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
    initialValue,
  ).pipe(Atom.keepAlive);
  const session = Atom.make<WeakSet<object> | null>(
    new WeakSet(AsyncResult.isSuccess(initialValue) ? [initialValue.value] : []),
  ).pipe(Atom.keepAlive);
  const queues = {
    currentSessionAtom: () => session,
    globalSnapshotAtom: () => globalAtom,
    threadSnapshotAtom: (
      _env: EnvironmentId,
      _thread: ThreadId,
      options?: { readonly includeResolved?: boolean },
    ) => (options?.includeResolved ? resolvedThreadAtom : threadAtom),
    resolveNeedsYou: {
      run: mocks.resolveNeedsYou,
      permissionAtom: () => permission,
    },
  } as unknown as Parameters<typeof MergeApprovalNeedsYouCard>[0]["queues"];

  const container = document.createElement("div");
  const root = createRoot(container);
  const buttons = () => [...container.querySelectorAll("button")];
  const buttonByText = (text: string) => buttons().find((b) => b.textContent === text);
  const buttonByAria = (label: string) =>
    buttons().find((b) => b.getAttribute("aria-label") === label);

  return {
    registry,
    session,
    threadAtom,
    permission,
    queues,
    container,
    buttons,
    buttonByText,
    buttonByAria,
    advanceGuard(ms: number) {
      guardNow += ms;
    },
    publish(items: ReadonlyArray<CoordinatorNeedsYouItem>, customSeq?: number) {
      seq = customSeq ?? seq + 1;
      const snap = makeSnapshot(seq, items);
      registry.get(session)?.add(snap);
      registry.set(globalAtom, AsyncResult.success(snap));
      registry.set(threadAtom, AsyncResult.success(snap));
      syncMergeApprovalsWithSnapshot(registry, ENV, snap);
    },
    publishResolved(items: ReadonlyArray<CoordinatorNeedsYouItem>, customSeq?: number) {
      seq = customSeq ?? seq + 1;
      const snap = makeSnapshot(seq, items);
      registry.get(session)?.add(snap);
      registry.set(resolvedThreadAtom, AsyncResult.success(snap));
    },
    render(element: ReactNode) {
      return act(async () =>
        root.render(
          <RegistryContext.Provider value={registry}>{element}</RegistryContext.Provider>,
        ),
      );
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      restoreGuardClock();
      vi.unstubAllGlobals();
    },
  };
}

describe("MergeApprovalNeedsYouCard (mobile)", () => {
  it("opens the Owner's merge rules without changing the card or the Constitution", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    await h.render(
      <MergeApprovalNeedsYouCard
        environmentId={ENV}
        item={item}
        queues={h.queues}
        onOpenMergeRules={mocks.openMergeRules}
        onOpenPullRequest={mocks.openPr}
      />,
    );
    expect(h.buttonByText("Switch to Autonomous")).toBeUndefined();
    expect(h.buttonByText("Approve and merge")).toBeDefined();
    expect(h.buttonByText("Decline")).toBeDefined();
    expect(h.buttons().map((button) => button.textContent)).toEqual([
      "Approve and merge",
      "Decline",
      "View merge rules",
      "Open PR",
    ]);
    const rules = h.buttonByText("View merge rules")!;
    expect(rules.parentElement).toBe(h.buttonByText("Open PR")!.parentElement);
    expect(rules.parentElement).not.toBe(h.buttonByText("Decline")!.parentElement);
    expect(rules.className).toBe(h.buttonByText("Open PR")!.className);
    await act(async () => rules.click());
    expect(mocks.openMergeRules).toHaveBeenCalledExactlyOnceWith(item.threadId);
    expect(mocks.constitutionUpdate).not.toHaveBeenCalled();
    expect(mocks.executeMerge).not.toHaveBeenCalled();
    expect(mocks.decideApproval).not.toHaveBeenCalled();
    expect(mocks.resolveNeedsYou).not.toHaveBeenCalled();
  });

  it("does not offer Owner rules for an Orch request after the role changes", async () => {
    using h = createHarness([]);
    for (const code of ["orch_no_owner_approval", "capping_owner_approval"] as const) {
      const item = makeMergeItem({
        mergeApproval: {
          causes: [{ code, kind: code === "capping_owner_approval" ? "wait" : "user_must_decide" }],
        },
      });
      await h.render(
        <MergeApprovalNeedsYouCard
          environmentId={ENV}
          item={item}
          queues={h.queues}
          onOpenMergeRules={mocks.openMergeRules}
        />,
      );
      expect(h.buttonByText("View merge rules")).toBeUndefined();
      expect(h.buttonByText("Approve and merge")).toBeDefined();
      expect(h.buttonByText("Decline")).toBeDefined();
    }
  });

  it("uses the latest Constitution and hides the link while the role is unknown", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    const render = () =>
      h.render(
        <MergeApprovalNeedsYouCard
          environmentId={ENV}
          item={item}
          queues={h.queues}
          onOpenMergeRules={mocks.openMergeRules}
        />,
      );
    mocks.summary.mockReturnValue(undefined);
    await render();
    expect(h.buttonByText("View merge rules")).toBeUndefined();
    mocks.summary.mockReturnValue({ threadRole: "owner", revision: 1 });
    await render();
    expect(h.buttonByText("View merge rules")).toBeDefined();
    act(() => {
      h.registry.set(cachedConstitution, { threadRole: "orch", revision: 2 });
    });
    expect(h.buttonByText("View merge rules")).toBeUndefined();
    mocks.summary.mockReturnValue({ threadRole: "owner", revision: 3 });
    await render();
    expect(h.buttonByText("View merge rules")).toBeDefined();
    expect(mocks.constitutionGet).not.toHaveBeenCalled();
  });

  it("sends one call on tap and double tap, disables both buttons while running, and announces once", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    const deferred = Promise.withResolvers<{ item: CoordinatorNeedsYouItem; decision: unknown }>();
    mocks.resolveNeedsYou.mockReturnValue(Effect.promise(() => deferred.promise));
    const onResult = vi.fn();

    await h.render(
      <MergeApprovalNeedsYouCard
        environmentId={ENV}
        item={item}
        queues={h.queues}
        onOpenPullRequest={mocks.openPr}
        onOpenMergeRules={mocks.openMergeRules}
        onResult={onResult}
      />,
    );

    expect(h.container.textContent).toContain("Merge #412 into main, shop-app");
    expect(h.container.textContent).toContain("Fix the login timeout");
    expect(h.container.textContent).toContain("84 lines, 12 of 12 checks");
    expect(h.container.textContent).toContain("Commit abcdef1");
    expect(h.container.textContent).toContain("Why you:");

    const approveBtn = h.buttonByAria("Approve and merge #412 into main, shop-app")!;
    const declineBtn = h.buttonByAria("Decline #412 into main, shop-app")!;
    expect(approveBtn).toBeDefined();
    expect(declineBtn).toBeDefined();
    h.advanceGuard(600);

    await act(async () => {
      approveBtn.click();
      approveBtn.click();
    });

    expect(mocks.resolveNeedsYou).toHaveBeenCalledTimes(1);
    expect(mocks.resolveNeedsYou.mock.calls[0]?.[1]).toEqual({
      environmentId: ENV,
      input: {
        id: item.id,
        chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
        steerThread: true,
      },
    });
    const mergingBtn = h.buttonByText("Merging...")!;
    const disabledDeclineBtn = h.buttonByText("Decline")!;
    expect(mergingBtn.disabled).toBe(true);
    expect(mergingBtn.className).toContain("bg-primary");
    expect(mergingBtn.className).not.toContain("opacity-50");
    expect(mergingBtn.querySelector("i[data-spinner]")?.getAttribute("data-color")).toBe(
      "accent-primary-foreground",
    );
    expect(disabledDeclineBtn.disabled).toBe(true);
    expect(disabledDeclineBtn.className).toContain("bg-subtle-strong");
    expect(disabledDeclineBtn.className).toContain("opacity-50");
    expect(mocks.announce).toHaveBeenCalledTimes(1);
    expect(mocks.announce).toHaveBeenCalledWith("Merging #412 into main, shop-app.");

    await act(async () => {
      deferred.resolve({
        item: { ...item, status: "resolved", steerStatus: "sent" },
        decision: {},
      });
    });
    expect(onResult).toHaveBeenCalledWith({
      outcome: "merged",
      steerStatus: "sent",
      prNumber: 412,
      baseRef: "main",
    });
  });

  it("declines without merging and never labels the merge button as Merging", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    const deferred = Promise.withResolvers<{ item: CoordinatorNeedsYouItem; decision: unknown }>();
    mocks.resolveNeedsYou.mockReturnValue(Effect.promise(() => deferred.promise));

    await h.render(
      <MergeApprovalNeedsYouCard
        environmentId={ENV}
        item={item}
        queues={h.queues}
        onOpenPullRequest={mocks.openPr}
      />,
    );
    h.advanceGuard(600);

    await act(async () => {
      h.buttonByText("Decline")!.click();
    });

    expect(mocks.resolveNeedsYou).toHaveBeenCalledTimes(1);
    expect(mocks.resolveNeedsYou.mock.calls[0]?.[1]).toEqual({
      environmentId: ENV,
      input: {
        id: item.id,
        chosenOptionId: MERGE_APPROVAL_DECLINE_OPTION_ID,
        steerThread: true,
      },
    });
    const decliningBtn = h.buttonByText("Declining...")!;
    const disabledApproveBtn = h.buttonByText("Approve and merge")!;
    expect(decliningBtn.disabled).toBe(true);
    expect(decliningBtn.className).toContain("bg-danger");
    expect(decliningBtn.className).not.toContain("opacity-50");
    expect(decliningBtn.querySelector("i[data-spinner]")?.getAttribute("data-color")).toBe(
      "accent-danger-foreground",
    );
    expect(disabledApproveBtn.disabled).toBe(true);
    expect(disabledApproveBtn.className).toContain("bg-subtle-strong");
    expect(disabledApproveBtn.className).toContain("opacity-50");
    expect(h.buttonByText("Merging...")).toBeUndefined();

    await act(async () => {
      deferred.resolve({
        item: { ...item, status: "dismissed", steerStatus: "sent" },
        decision: {},
      });
    });
  });

  it("shows failure cause, Try again, and Open computer settings only from lastErrorCode", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    mocks.resolveNeedsYou.mockReturnValue(
      Effect.fail(
        new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: item.id,
          reason: "Pause main merges is on.",
        }),
      ),
    );

    await h.render(
      <MergeApprovalNeedsYouCard
        environmentId={ENV}
        item={item}
        queues={h.queues}
        onOpenMergeRules={mocks.openMergeRules}
      />,
    );

    // Local error before snapshot: shows cause and Try again, but no Open computer settings yet.
    h.advanceGuard(600);
    await act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });
    expect(h.container.textContent).toContain("Not merged: Pause main merges is on.");
    expect(h.buttonByText("Try again")).toBeDefined();
    expect(h.buttonByText("Open computer settings")).toBeUndefined();

    // New snapshot arrives with lastErrorCode: now Open computer settings appears and navigates.
    const paused = makeMergeItem({
      updatedAt: IsoDateTime.make("2026-12-24T10:01:00.000Z"),
      mergeApproval: {
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    });
    await h.render(
      <MergeApprovalNeedsYouCard
        environmentId={ENV}
        item={paused}
        queues={h.queues}
        onOpenMergeRules={mocks.openMergeRules}
      />,
    );
    const rulesBtn = h.buttonByText("Open computer settings")!;
    expect(rulesBtn).toBeDefined();
    await act(async () => {
      rulesBtn.click();
    });
    expect(mocks.openMergeRules).toHaveBeenCalledOnce();
  });

  it("keeps both buttons off after connection loss until a fresh server snapshot arrives", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    mocks.resolveNeedsYou.mockReturnValue(Effect.interrupt);

    await h.render(<MergeApprovalNeedsYouCard environmentId={ENV} item={item} queues={h.queues} />);
    h.advanceGuard(600);

    await act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });

    expect(h.container.textContent).toContain("Connection lost. Deva Code checks the result.");
    expect(h.buttonByText("Approve and merge")?.disabled).toBe(true);
    expect(h.buttonByText("Decline")?.disabled).toBe(true);

    // A second tap while disconnected sends nothing.
    await act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });
    expect(mocks.resolveNeedsYou).toHaveBeenCalledTimes(1);

    // Fresh snapshot after reconnect releases the card.
    await act(async () => {
      h.publish([item]);
    });
    expect(h.container.textContent).not.toContain("Connection lost. Deva Code checks the result.");
    expect(h.buttonByText("Approve and merge")?.disabled).toBe(false);
    expect(h.buttonByText("Decline")?.disabled).toBe(false);
  });

  it("turns off both cards of the same approval when one is tapped", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    const deferred = Promise.withResolvers<{ item: CoordinatorNeedsYouItem; decision: unknown }>();
    mocks.resolveNeedsYou.mockReturnValue(Effect.promise(() => deferred.promise));

    const governance = {
      listApprovals: { run: mocks.listApprovals, permissionAtom: () => Atom.make(false) },
      decideApproval: { run: mocks.decideApproval, permissionAtom: () => Atom.make(true) },
      executeMerge: { run: mocks.executeMerge, permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["governance"];
    const constitution = {
      get: { run: mocks.constitutionGet },
      update: { run: mocks.constitutionUpdate, permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["constitution"];

    await h.render(
      <>
        <MergeApprovalNeedsYouCard environmentId={ENV} item={item} queues={h.queues} />
        <GovernanceMergeApprovalCard
          environmentId={ENV}
          threadId={THREAD}
          queues={h.queues}
          governance={governance}
          constitution={constitution}
        />
      </>,
    );

    const approveButtons = h.buttons().filter((b) => b.textContent === "Approve and merge");
    expect(approveButtons).toHaveLength(2);
    h.advanceGuard(600);
    await act(async () => {
      approveButtons[0]!.click();
    });
    const mergingButtons = h.buttons().filter((b) => b.textContent === "Merging...");
    const declineButtons = h.buttons().filter((b) => b.textContent === "Decline");
    expect(mergingButtons).toHaveLength(2);
    expect(mergingButtons.every((b) => b.disabled)).toBe(true);
    expect(declineButtons.every((b) => b.disabled)).toBe(true);

    await act(async () => {
      deferred.resolve({
        item: { ...item, status: "resolved", steerStatus: "sent" },
        decision: {},
      });
    });
  });

  it("turns off the thread card while its computer is not connected or its data is a saved copy", async () => {
    using h = createHarness([makeMergeItem()]);
    const governance = {
      listApprovals: { run: mocks.listApprovals, permissionAtom: () => Atom.make(false) },
      decideApproval: { run: mocks.decideApproval, permissionAtom: () => Atom.make(true) },
      executeMerge: { run: mocks.executeMerge, permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["governance"];
    const constitution = {
      get: { run: mocks.constitutionGet },
      update: { run: mocks.constitutionUpdate, permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["constitution"];
    await h.render(
      <GovernanceMergeApprovalCard
        environmentId={ENV}
        threadId={THREAD}
        queues={h.queues}
        governance={governance}
        constitution={constitution}
      />,
    );
    expect(h.buttonByText("Approve and merge")?.disabled).toBe(false);

    h.advanceGuard(600);
    await act(async () => {
      h.buttonByText("Approve and merge")!.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true }),
      );
    });
    const fresh = makeSnapshot(1, [makeMergeItem()]);
    for (const connection of [null, new WeakSet([fresh])]) {
      await act(async () => h.registry.set(h.session, connection));
      expect(h.container.textContent).toContain("Not connected");
      expect(h.buttonByText("Approve and merge")?.disabled).toBe(true);
      expect(h.buttonByText("Decline")?.disabled).toBe(true);
    }

    await act(async () => h.registry.set(h.threadAtom, AsyncResult.success(fresh)));
    expect(h.container.textContent).not.toContain("Not connected");
    expect(h.buttonByText("Approve and merge")?.disabled).toBe(false);
    expect(h.buttonByText("Decline")?.disabled).toBe(false);
    h.advanceGuard(600);
    await act(async () => h.buttonByText("Approve and merge")!.click());
    expect(mocks.resolveNeedsYou).not.toHaveBeenCalled();

    // A new tap works. A late list from the old session cannot settle its missing reply.
    mocks.resolveNeedsYou.mockReturnValue(Effect.interrupt);
    await act(async () => h.buttonByText("Approve and merge")!.click());
    expect(mocks.resolveNeedsYou).toHaveBeenCalledOnce();
    const lost = "Connection lost. Deva Code checks the result.";
    expect(h.container.textContent).toContain(lost);
    await act(async () =>
      h.registry.set(h.threadAtom, AsyncResult.success(makeSnapshot(2, [makeMergeItem()]))),
    );
    expect(h.container.textContent).toContain(lost);
    const reply = makeSnapshot(1, [makeMergeItem()]);
    await act(async () => {
      h.registry.get(h.session)?.add(reply);
      h.registry.set(h.threadAtom, AsyncResult.success(reply));
    });
    expect(h.container.textContent).not.toContain(lost);
    expect(h.buttonByText("Approve and merge")?.disabled).toBe(false);
  });

  it("shows read-only state without permission and keeps 48 dp buttons at font scales 1.0 and 1.5", async () => {
    const item = makeMergeItem();
    for (const scale of [1, 1.5]) {
      using h = createHarness([item]);
      mocks.fontScale = scale;
      h.registry.set(h.permission, false);
      await h.render(
        <MergeApprovalNeedsYouCard
          environmentId={ENV}
          item={item}
          queues={h.queues}
          onOpenPullRequest={mocks.openPr}
        />,
      );
      expect(h.container.textContent).toContain("This connection is read-only.");
      const approveBtn = h.buttonByText("Approve and merge")!;
      const declineBtn = h.buttonByText("Decline")!;
      const openPrBtn = h.buttonByText("Open PR")!;
      expect(approveBtn.disabled).toBe(true);
      expect(declineBtn.disabled).toBe(true);
      expect(openPrBtn.disabled).toBe(false);
      expect(approveBtn.className).toContain("min-h-[48px]");
      expect(declineBtn.className).toContain("min-h-[48px]");
      expect(approveBtn.querySelector("span")?.getAttribute("data-lines")).toBe("unbounded");
      expect(declineBtn.querySelector("span")?.getAttribute("data-lines")).toBe("unbounded");
    }
  });

  it("falls back to the two-call path on older servers in GovernanceMergeApprovalCard", async () => {
    const legacyApproval: GovernanceMergeApproval = {
      id: "legacy-1",
      threadId: THREAD,
      prUrl: "https://github.com/acme/shop-app/pull/55",
      headSha: "1234567890abcdef",
      baseRef: "main",
      cappingOwnerThreadIds: [],
      ownerDecisions: {},
      status: "pending",
      decidedByActor: null,
      decisionNote: null,
      createdAt: IsoDateTime.make("2026-12-24T09:00:00.000Z"),
      decidedAt: null,
      mainRequest: {
        prNumber: NonNegativeInt.make(55),
        prTitle: "Older server PR",
        changedLines: NonNegativeInt.make(20),
        reasons: ["Human only."],
      },
    };
    using h = createHarness([]);
    mocks.listApprovals.mockReturnValue(Effect.succeed({ approvals: [legacyApproval] }));
    mocks.decideApproval.mockReturnValue(
      Effect.succeed({ approval: { ...legacyApproval, status: "approved" } }),
    );
    mocks.executeMerge.mockReturnValue(Effect.succeed({ merged: true, mergeCommitSha: "9999999" }));
    mocks.constitutionGet.mockReturnValue(Effect.succeed({ constitution: null }));

    const governance = {
      listApprovals: { run: mocks.listApprovals, permissionAtom: () => Atom.make(true) },
      decideApproval: { run: mocks.decideApproval, permissionAtom: () => Atom.make(true) },
      executeMerge: { run: mocks.executeMerge, permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["governance"];
    const constitution = {
      get: { run: mocks.constitutionGet },
      update: { run: mocks.constitutionUpdate, permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["constitution"];

    await h.render(
      <GovernanceMergeApprovalCard
        environmentId={ENV}
        threadId={THREAD}
        threadRole="owner"
        queues={h.queues}
        governance={governance}
        constitution={constitution}
      />,
    );

    expect(h.container.textContent).toContain("Merge #55 into main, shop-app");
    const reload = Promise.withResolvers<{ approvals: GovernanceMergeApproval[] }>();
    mocks.listApprovals.mockReturnValueOnce(Effect.promise(() => reload.promise));
    await act(async () => h.registry.set(h.session, null));
    const next = makeSnapshot(1, []);
    await act(async () => {
      h.registry.set(h.session, new WeakSet([next]));
      h.registry.set(h.threadAtom, AsyncResult.success(next));
    });
    expect(h.buttonByText("Approve and merge")?.disabled).toBe(true);
    await act(async () => reload.resolve({ approvals: [legacyApproval] }));
    expect(h.buttonByText("Approve and merge")?.disabled).toBe(false);
    h.advanceGuard(600);
    await act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });
    expect(mocks.decideApproval).toHaveBeenCalledOnce();
    expect(mocks.executeMerge).toHaveBeenCalledOnce();
    expect(mocks.resolveNeedsYou).not.toHaveBeenCalled();
    expect(h.container.querySelector("output")?.textContent).toContain("Merged #55 into main.");
  });

  it("keeps the refusal cause in chat when error arrives before the closing snapshot", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    mocks.resolveNeedsYou.mockReturnValue(
      Effect.fail(
        new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: item.id,
          reason: "This pull request has new commits (head is now 9999999).",
        }),
      ),
    );
    const governance = {
      listApprovals: { run: mocks.listApprovals, permissionAtom: () => Atom.make(false) },
      decideApproval: { run: mocks.decideApproval, permissionAtom: () => Atom.make(true) },
      executeMerge: { run: mocks.executeMerge, permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["governance"];
    const constitution = {
      get: { run: mocks.constitutionGet },
      update: { run: mocks.constitutionUpdate, permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["constitution"];

    await h.render(
      <GovernanceMergeApprovalCard
        environmentId={ENV}
        threadId={THREAD}
        threadRole="orch"
        queues={h.queues}
        governance={governance}
        constitution={constitution}
      />,
    );

    // Error returns while snapshot still lists the item open.
    h.advanceGuard(600);
    await act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });
    expect(h.container.textContent).toContain(
      "Not merged: This pull request has new commits (head is now 9999999).",
    );

    // Closing snapshot arrives next: chat card must stay with the cause, Open PR, then Dismiss aligned right.
    await act(async () => {
      h.publish([]);
    });
    expect(h.container.textContent).toContain(
      "Not merged: This pull request has new commits (head is now 9999999).",
    );
    const closedButtons = h.buttons().map((button) => button.textContent);
    expect(closedButtons).toEqual(["Open PR", "Dismiss"]);
    expect(h.buttonByText("Open PR")?.parentElement?.className).toContain("justify-end");
  });

  it("reads the resolved note after a lost connection when the server finished the merge, and preserves open minHeight", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    mocks.resolveNeedsYou.mockReturnValue(Effect.interrupt);

    await h.render(
      <MergeApprovalNeedsYouCard
        environmentId={ENV}
        item={item}
        queues={h.queues}
        onOpenPullRequest={mocks.openPr}
      />,
    );
    const cardRoot = h.container.firstElementChild as HTMLElement;
    // Open idle cards remember their latest natural height without setting minHeight.
    mocks.layoutHeight = 264;
    await act(async () => {
      cardRoot.click();
    });
    expect(cardRoot.getAttribute("data-min-height")).toBeNull();
    mocks.layoutHeight = 224;
    await act(async () => {
      cardRoot.click();
    });
    expect(cardRoot.getAttribute("data-min-height")).toBeNull();
    h.advanceGuard(600);

    await act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });
    expect(h.container.textContent).toContain("Connection lost. Deva Code checks the result.");
    expect(cardRoot.getAttribute("data-min-height")).toBe("224");

    // Server finished merging while disconnected; reconnect sends empty open snapshot and resolved item with note.
    const merged: CoordinatorNeedsYouItem = {
      ...item,
      status: "resolved",
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      humanNote: "Merged at abc1234.",
    };
    await act(async () => {
      h.publishResolved([merged]);
      h.publish([]);
    });
    await h.render(
      <MergeApprovalNeedsYouCard
        environmentId={ENV}
        item={item}
        closedOutcome="closed"
        queues={h.queues}
        onOpenPullRequest={mocks.openPr}
      />,
    );
    expect(h.container.textContent).toContain("Merged at abc1234.");
    expect(cardRoot.getAttribute("data-min-height")).toBe("224");
    expect(h.buttonByText("Open PR")?.parentElement?.className).toContain("justify-end");

    // Rotating the phone changes the width: drops the old minHeight so the closed card takes its natural height.
    mocks.layoutWidth = 740;
    mocks.layoutHeight = 116;
    await act(async () => {
      cardRoot.click();
    });
    expect(cardRoot.getAttribute("data-min-height")).toBeNull();
  });

  it("ignores presses for 500 ms when a card grows, including a press that starts inside 500 ms and ends later (F2)", async () => {
    const item = makeMergeItem();
    using h = createHarness([item]);
    mocks.resolveNeedsYou.mockReturnValue(
      Effect.succeed({ item: { ...item, status: "resolved", steerStatus: "sent" }, decision: {} }),
    );

    await h.render(<MergeApprovalNeedsYouCard environmentId={ENV} item={item} queues={h.queues} />);
    const cardRoot = h.container.firstElementChild as HTMLElement;
    const approveBtn = h.buttonByText("Approve and merge")!;

    // Measure initial height at t=0, then settle past 500 ms.
    await act(async () => {
      cardRoot.click();
    });
    h.advanceGuard(600);

    // Card grows taller (e.g. a cause banner appears): bumps the 500 ms tap guard.
    mocks.layoutHeight = 288;
    await act(async () => {
      cardRoot.click();
    });
    expect(approveBtn.disabled).toBe(false);

    // Press starts at 200 ms and ends at 700 ms -> does nothing.
    h.advanceGuard(200);
    await act(async () => {
      approveBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    h.advanceGuard(500);
    await act(async () => {
      approveBtn.click();
    });
    expect(mocks.resolveNeedsYou).not.toHaveBeenCalled();

    // Fresh tap now that 500 ms passed -> succeeds.
    await act(async () => {
      approveBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      approveBtn.click();
    });
    expect(mocks.resolveNeedsYou).toHaveBeenCalledTimes(1);
  });

  it("hides legacy cards while the first snapshot still loads, hides chat card immediately on fast reply, and retries only executeMerge on older servers (F3, F4, F5)", async () => {
    const legacyApproval: GovernanceMergeApproval = {
      id: "legacy-retry",
      threadId: THREAD,
      prUrl: "https://github.com/acme/shop-app/pull/77",
      headSha: "1234567890abcdef",
      baseRef: "main",
      cappingOwnerThreadIds: [],
      ownerDecisions: {},
      status: "pending",
      decidedByActor: null,
      decisionNote: null,
      createdAt: IsoDateTime.make("2026-12-24T09:00:00.000Z"),
      decidedAt: null,
      mainRequest: {
        prNumber: NonNegativeInt.make(77),
        prTitle: "Retry merge PR",
        changedLines: NonNegativeInt.make(20),
        reasons: ["Human only."],
      },
    };
    const staleApproved: GovernanceMergeApproval = {
      ...legacyApproval,
      id: "legacy-old-approved",
      prUrl: "https://github.com/acme/shop-app/pull/78",
      status: "approved",
      mainRequest: {
        prNumber: NonNegativeInt.make(78),
        prTitle: "Old merged PR",
        changedLines: NonNegativeInt.make(10),
        reasons: ["Human only."],
      },
    };
    let serverApproval: GovernanceMergeApproval = legacyApproval;
    let failFirstMerge = true;

    // F3: Start with snapshot still loading (AsyncResult.initial). Legacy card must stay hidden!
    using h = createHarness([], { initialLoading: true });
    mocks.listApprovals.mockImplementation(() => {
      const pendingList = serverApproval.status === "pending" ? [serverApproval] : [];
      return Effect.succeed({ approvals: [...pendingList, staleApproved] });
    });
    mocks.decideApproval.mockImplementation(() => {
      serverApproval = { ...serverApproval, status: "approved" };
      return Effect.succeed({ approval: serverApproval });
    });
    mocks.executeMerge.mockImplementation(() => {
      if (failFirstMerge) {
        failFirstMerge = false;
        return Effect.fail(
          new GovernanceMergeDeniedError({
            threadId: THREAD,
            prUrl: legacyApproval.prUrl,
            reasons: ["GitHub timeout."],
          }),
        );
      }
      serverApproval = { ...serverApproval, status: "expired" };
      return Effect.succeed({ merged: true, mergeCommitSha: "9999999" });
    });
    mocks.constitutionGet.mockReturnValue(Effect.succeed({ constitution: null }));

    const governance = {
      listApprovals: { run: mocks.listApprovals, permissionAtom: () => Atom.make(true) },
      decideApproval: { run: mocks.decideApproval, permissionAtom: () => Atom.make(true) },
      executeMerge: { run: mocks.executeMerge, permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["governance"];
    const constitution = {
      get: { run: mocks.constitutionGet },
      update: { run: mocks.constitutionUpdate, permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["constitution"];

    await h.render(
      <GovernanceMergeApprovalCard
        environmentId={ENV}
        threadId={THREAD}
        threadRole="owner"
        queues={h.queues}
        governance={governance}
        constitution={constitution}
      />,
    );
    expect(h.container.textContent).not.toContain("Merge #77 into main, shop-app");

    // First empty snapshot arrives -> older server legacy card now shows, but stale approved never shows.
    await act(async () => {
      h.publish([]);
    });
    expect(h.container.textContent).toContain("Merge #77 into main, shop-app");
    expect(h.container.textContent).not.toContain("Merge #78 into main, shop-app");
    expect(h.buttonByText("View merge rules")).toBeDefined();
    expect(mocks.listApprovals.mock.calls[0]?.[1]).toEqual({
      environmentId: ENV,
      input: { threadId: THREAD, status: "pending" },
    });
    h.advanceGuard(600);

    // F5: First tap runs decideApproval (succeeds) and executeMerge (fails); remembered approved card stays with Try again.
    await act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });
    expect(mocks.decideApproval).toHaveBeenCalledTimes(1);
    expect(mocks.executeMerge).toHaveBeenCalledTimes(1);
    expect(h.container.textContent).toContain("GitHub timeout.");
    expect(h.buttonByText("Try again")).toBeDefined();

    // Retry tap sends ONLY executeMerge, never decideApproval again, and clears the card on success.
    await act(async () => {
      h.buttonByText("Try again")!.click();
    });
    expect(mocks.decideApproval).toHaveBeenCalledTimes(1);
    expect(mocks.executeMerge).toHaveBeenCalledTimes(2);
    expect(h.container.textContent).not.toContain("Merge #77 into main, shop-app");
    expect(h.container.querySelector("output")?.textContent).toContain("Merged #77 into main.");

    // F4 + stale approved on a new server: fast reply hides chat card immediately and stale approved stays hidden.
    const queueItem = makeMergeItem({
      mergeApproval: { approvalId: "appr-chat-fast", prNumber: NonNegativeInt.make(440) },
    });
    mocks.resolveNeedsYou.mockReturnValue(
      Effect.succeed({
        item: { ...queueItem, status: "resolved", steerStatus: "sent" },
        decision: {},
      }),
    );
    await act(async () => {
      h.publish([queueItem]);
    });
    expect(h.container.textContent).toContain("Merge #440 into main, shop-app");
    expect(h.container.textContent).not.toContain("Merge #78 into main, shop-app");
    h.advanceGuard(600);
    await act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });
    expect(h.container.textContent).not.toContain("Merge #440 into main, shop-app");
    expect(h.container.querySelector("output")?.textContent).toContain("Merged #440 into main.");
  });

  it("does not show Not merged in chat after push-before-reply pause followed by a merge on another device (F1)", async () => {
    const openItem = makeMergeItem({
      updatedAt: IsoDateTime.make("2026-12-24T10:00:00.000Z"),
    });
    const pausedItem = makeMergeItem({
      updatedAt: IsoDateTime.make("2026-12-24T10:01:00.000Z"),
      mergeApproval: {
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    });
    using h = createHarness([openItem]);
    const gate = Promise.withResolvers<void>();
    mocks.resolveNeedsYou.mockImplementation(() =>
      Effect.promise(() => gate.promise).pipe(
        Effect.flatMap(() =>
          Effect.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: openItem.id,
              reason: "Pause main merges is on.",
            }),
          ),
        ),
      ),
    );
    const governance = {
      listApprovals: { run: mocks.listApprovals, permissionAtom: () => Atom.make(false) },
      decideApproval: { run: mocks.decideApproval, permissionAtom: () => Atom.make(true) },
      executeMerge: { run: mocks.executeMerge, permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["governance"];
    const constitution = {
      get: { run: mocks.constitutionGet },
      update: { run: mocks.constitutionUpdate, permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["constitution"];

    await h.render(
      <GovernanceMergeApprovalCard
        environmentId={ENV}
        threadId={THREAD}
        threadRole="orch"
        queues={h.queues}
        governance={governance}
        constitution={constitution}
      />,
    );
    h.advanceGuard(600);

    // Tap starts, server pushes pausedItem (different updatedAt) BEFORE reply arrives.
    const clickPromise = act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });
    await act(async () => {
      h.publish([pausedItem], 51);
      gate.resolve();
    });
    await clickPromise;

    // Later merged on another device (even after a server restart with sequence 0): chat shows no stale refusal notice.
    await act(async () => {
      h.publish([], 0);
    });
    expect(h.container.textContent).not.toContain("Not merged:");
    expect(h.buttonByText("Dismiss")).toBeUndefined();
  });

  it("checks includeResolved in chat on a closed refusal so a PR merged on another device never shows Not merged (R2-2)", async () => {
    const openItem = makeMergeItem({
      mergeApproval: { approvalId: "appr-mobile-r2-2", prNumber: NonNegativeInt.make(456) },
    });
    const mergedElsewhere: CoordinatorNeedsYouItem = {
      ...openItem,
      status: "resolved",
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      humanNote: "Merged at abc1234.",
      updatedAt: IsoDateTime.make("2026-12-24T10:05:00.000Z"),
    };
    using h = createHarness([openItem]);
    let requestedIncludeResolved = false;
    const baseQueues = h.queues!;
    const trackedQueues = {
      ...baseQueues,
      threadSnapshotAtom: (
        env: EnvironmentId,
        tid: ThreadId,
        options?: { readonly includeResolved?: boolean },
      ) => {
        if (options?.includeResolved) requestedIncludeResolved = true;
        return baseQueues.threadSnapshotAtom(env, tid, options);
      },
    } as typeof h.queues;

    mocks.resolveNeedsYou.mockReturnValue(
      Effect.fail(
        new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: openItem.id,
          reason: "already resolved",
        }),
      ),
    );
    const governance = {
      listApprovals: { run: mocks.listApprovals, permissionAtom: () => Atom.make(false) },
      decideApproval: { run: mocks.decideApproval, permissionAtom: () => Atom.make(true) },
      executeMerge: { run: mocks.executeMerge, permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["governance"];
    const constitution = {
      get: { run: mocks.constitutionGet },
      update: { run: mocks.constitutionUpdate, permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["constitution"];

    await h.render(
      <GovernanceMergeApprovalCard
        environmentId={ENV}
        threadId={THREAD}
        threadRole="orch"
        queues={trackedQueues}
        governance={governance}
        constitution={constitution}
      />,
    );
    h.advanceGuard(600);

    // User taps Approve and merge while the open snapshot still shows the card, server refuses "already resolved" and closes it.
    await act(async () => {
      h.buttonByText("Approve and merge")!.click();
    });
    await act(async () => {
      h.publish([]);
    });
    expect(requestedIncludeResolved).toBe(true);

    // Resolved snapshot arrives with the merged item -> chat clears the closed refusal notice.
    await act(async () => {
      h.publishResolved([mergedElsewhere]);
    });
    expect(h.container.textContent).not.toContain("Not merged:");
    expect(h.container.textContent).not.toContain("Merge #456 into main, shop-app");
    expect(h.buttonByText("Dismiss")).toBeUndefined();
  });

  it("uses standard solid danger and warning notice surfaces instead of translucent /15 fills on mobile", async () => {
    const refusedItem = makeMergeItem({
      mergeApproval: {
        lastError: "GitHub refused the merge (HTTP 409).",
        lastErrorCode: "github_merge_refused",
      },
    });
    using h = createHarness([refusedItem]);
    mocks.resolveNeedsYou.mockReturnValue(Effect.interrupt);
    await h.render(
      <MergeApprovalNeedsYouCard environmentId={ENV} item={refusedItem} queues={h.queues} />,
    );
    const dangerBox = [...h.container.querySelectorAll("div")].find(
      (div) =>
        div.className.includes("rounded-xl") &&
        div.textContent?.includes("Not merged: GitHub refused the merge (HTTP 409)."),
    );
    expect(dangerBox?.className).toContain("bg-danger");
    expect(dangerBox?.className).toContain("border-danger-border");
    expect(dangerBox?.className).not.toContain("bg-danger/15");

    // Trigger connection_lost to check the warning notice surface too.
    h.advanceGuard(600);
    await act(async () => {
      h.buttonByText("Try again")!.click();
    });
    const warningBox = [...h.container.querySelectorAll("div")].find(
      (div) =>
        div.className.includes("rounded-xl") &&
        div.textContent?.includes("Connection lost. Deva Code checks the result."),
    );
    expect(warningBox?.className).toContain("bg-warning");
    expect(warningBox?.className).toContain("border-warning-border");
    expect(warningBox?.className).not.toContain("bg-warning/15");
  });

  it("navigates GovernanceMergeApprovalCard to Merge rules with the card's machine among two machines", async () => {
    const envB = EnvironmentId.make("env-2");
    const itemA = makeMergeItem({
      mergeApproval: { approvalId: "appr-env-a", prNumber: NonNegativeInt.make(461) },
    });
    const itemB = makeMergeItem({
      mergeApproval: {
        approvalId: "appr-env-b",
        prNumber: NonNegativeInt.make(462),
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    });
    using h = createHarness([itemA]);
    mocks.summary.mockImplementation(({ environmentId, threadId }) => ({
      threadRole: environmentId === ENV && threadId === THREAD ? "owner" : "orch",
      revision: 1,
    }));
    const snapA = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
      AsyncResult.success(makeSnapshot(1, [itemA])),
    ).pipe(Atom.keepAlive);
    const snapB = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
      AsyncResult.success(makeSnapshot(1, [itemB])),
    ).pipe(Atom.keepAlive);
    for (const atom of [snapA, snapB]) {
      const snapshot = h.registry.get(atom);
      if (AsyncResult.isSuccess(snapshot)) h.registry.get(h.session)?.add(snapshot.value);
    }
    const queuesByEnv = {
      ...h.queues!,
      threadSnapshotAtom: (env: EnvironmentId) => (env === envB ? snapB : snapA),
    } as unknown as typeof h.queues;
    const governance = {
      listApprovals: { run: mocks.listApprovals, permissionAtom: () => Atom.make(false) },
      decideApproval: { run: mocks.decideApproval, permissionAtom: () => Atom.make(true) },
      executeMerge: { run: mocks.executeMerge, permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["governance"];
    const constitution = {
      get: { run: mocks.constitutionGet },
      update: { run: mocks.constitutionUpdate, permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as Parameters<typeof GovernanceMergeApprovalCard>[0]["constitution"];

    await h.render(
      <>
        <GovernanceMergeApprovalCard
          environmentId={ENV}
          threadId={THREAD}
          threadRole="owner"
          queues={queuesByEnv}
          governance={governance}
          constitution={constitution}
        />
        <GovernanceMergeApprovalCard
          environmentId={envB}
          threadId={THREAD}
          threadRole="orch"
          queues={queuesByEnv}
          governance={governance}
          constitution={constitution}
        />
      </>,
    );

    await act(async () => {
      expect(
        h.buttons().filter((button) => button.textContent === "View merge rules"),
      ).toHaveLength(1);
      h.buttonByText("View merge rules")!.click();
    });
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("ThreadConstitution", {
      environmentId: ENV,
      threadId: THREAD,
      focusSection: "main-merges",
    });
    mocks.navigate.mockClear();
    await act(async () => {
      h.buttonByText("Open computer settings")!.click();
    });
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("SettingsGovernance", {
      environmentId: envB,
    });
  });
});
