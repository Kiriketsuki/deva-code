import { EnvironmentId, ThreadId } from "@deva/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";

const mocks = vi.hoisted(() => ({
  views: [] as SelectableMarkdownTextProps[],
  browser: vi.fn(async (_url: string) => true),
}));
/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for the native views. */
vi.mock("react-native", () => ({
  Linking: { openURL: mocks.browser },
  Pressable: () => null,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className }: { children: ReactNode; className?: string }) => (
    <span className={className}>{children}</span>
  ),
}));
vi.mock("../../native/SelectableMarkdownText", async () => {
  const support = await import("./agentText.test-support");
  return {
    SelectableMarkdownText: (props: SelectableMarkdownTextProps) => {
      mocks.views.push(props);
      return <support.SelectableMarkdownText {...props} />;
    },
  };
});
vi.mock(
  "../files/FileMarkdownPreview",
  async () => (await import("./agentText.test-support")).settings,
);
vi.mock(
  "../settings/appearance/AppearancePreferencesProvider",
  async () => (await import("./agentText.test-support")).settings,
);
/* oxlint-enable deva/no-mock-soup-in-tests */
import { AgentLinkContext, AgentText, agentTextLabel, type OpenAgentLink } from "./AgentText";

const thread = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

async function show(
  value: string,
  open?: OpenAgentLink,
  options?: { look?: "summary" | "body"; threadLinks?: boolean },
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.views.length = 0;
  mocks.browser.mockClear();
  const container = document.createElement("div");
  const text = (
    <AgentText
      look={options?.look ?? "summary"}
      threadLinks={options?.threadLinks}
      value={value}
      thread={thread}
    />
  );
  await act(async () =>
    createRoot(container).render(
      open ? <AgentLinkContext value={open}>{text}</AgentLinkContext> : text,
    ),
  );
  const tap = (url: string) =>
    act(async () => container.querySelector<HTMLElement>(`[aria-label="${url}"]`)!.click());
  return { container, tap, view: mocks.views.at(-1) };
}

it("keeps the plain element for a text without Markdown", async () => {
  const { container, view } = await show("First line\n2 * 3 * 4 in my_file_name.ts");
  expect(view).toBeUndefined();
  expect(container.innerHTML).toBe(
    '<span class="text-foreground-secondary">First line\n2 * 3 * 4 in my_file_name.ts</span>',
  );
});

it("shows Markdown with its line breaks, and no heading above the size of the text", async () => {
  const { view } = await show("# Steps\none\ntwo");
  expect(view).toMatchObject({ preserveSoftBreaks: true, linkFilePaths: false });
  expect(new Set(view!.textStyle.headingFontSizes)).toEqual(new Set([view!.textStyle.fontSize]));
});

it("loads nothing and opens nothing by itself", async () => {
  const open = vi.fn();
  const { view } = await show(
    '![a](https://example.com/a.png) <img src="https://example.com/b.png"> [x](https://example.com)',
    open,
  );
  expect(view!.markdown).not.toMatch(/!\[|<img/);
  expect(
    view!.resolveImageSource!({ href: "https://example.com/a.png", alt: null, title: null }),
  ).toEqual({ uri: "" });
  expect(open).not.toHaveBeenCalled();
  expect(mocks.browser).not.toHaveBeenCalled();
});

it("opens the real address of a link, also when its text shows another one", async () => {
  const open = vi.fn();
  const { tap } = await show("[https://example.com](https://example.org/real)", open);
  await tap("https://example.org/real");
  expect(open).toHaveBeenCalledExactlyOnceWith("https://example.org/real", thread);
});

it("has only the browser outside the navigator, and only for a web link", async () => {
  const { tap, view } = await show("[a](https://example.com/a) and [b](javascript:alert(1))");
  await tap("https://example.com/a");
  view!.onLinkPress!("javascript:alert(1)");
  view!.onLinkPress!("file:///etc/hosts");
  expect(mocks.browser.mock.calls).toEqual([["https://example.com/a"]]);
});

it("names a control without the signs, and leaves a plain one to name itself", () => {
  expect(agentTextLabel(["Now", null, "Runs `vp test` **at once**"])).toBe(
    "Now, Runs vp test at once",
  );
  expect(agentTextLabel(["Now", null, "Runs at once"])).toBeUndefined();
});

it("keeps thread links active in body look while blocking images and unsafe schemes", async () => {
  const open = vi.fn();
  const { tap, view } = await show(
    "[Build: Parser Fix](deva-thread://v2/env/child-1) completed.\n\n- ![pic](https://example.com/a.png)\n- [bad](javascript:alert(1))",
    open,
    { look: "body", threadLinks: true },
  );
  expect(view?.linkCustomization).toBeTypeOf("function");
  expect(view?.markdown).not.toMatch(/!\[|javascript:/i);
  await tap("deva-thread://v2/env/child-1");
  expect(open).toHaveBeenCalledExactlyOnceWith("deva-thread://v2/env/child-1", thread);
});
