import { act, type CSSProperties, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type NativeProps = {
  children?: ReactNode;
  className?: string;
  accessibilityLabel?: string;
  style?: unknown;
};

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real title. */
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  View: ({ children, className, accessibilityLabel, style }: NativeProps) => (
    <div
      aria-label={accessibilityLabel}
      className={className}
      style={Object.assign({}, ...[style].flat().filter(Boolean)) as CSSProperties}
    >
      {children}
    </div>
  ),
  useWindowDimensions: () => ({ width: 841, height: 701, fontScale: 2 }),
}));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: { appVariant: "development" } } },
}));
vi.mock("../native/NativeWorkspaceColumns", () => ({ NATIVE_WORKSPACE_COLUMNS_SUPPORTED: false }));
vi.mock("./ui/AppText", () => ({
  AppText: ({ children }: NativeProps) => <span>{children}</span>,
}));
vi.mock("./DevaWordmark", () => ({ DevaWordmark: () => <span>Deva</span> }));
vi.mock("./ui/useAndroidControlSizing", () => ({ useAndroidControlSizing: () => ({ scale: 1 }) }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { CompactBrandTitle } from "./CompactBrandTitle";

it("wraps the parts that do not fit below the edge of one line, the badge first", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<CompactBrandTitle allowFontScaling={false} fit />));

  const title = container.querySelector<HTMLElement>("[aria-label]")!;
  expect(title.getAttribute("aria-label")).toBe("Deva Code, Threads");
  expect(title.className.split(" ")).toEqual(
    expect.arrayContaining(["flex-wrap", "content-start", "overflow-hidden"]),
  );
  // The first item holds the line, so "Deva" itself can wrap out of sight.
  const [start, ...parts] = [...title.children] as HTMLElement[];
  expect(start!.textContent).toBe("");
  expect(start!.style.height).toBe(title.style.height);
  expect(title.style.height).toBe("30px");
  expect(parts.map((part) => part.textContent)).toEqual(["Deva", "Code", "Dev"]);
  await act(async () => root.unmount());
});
