import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load the native field or the theme. The component and its reveal button stay real. */
vi.mock("expo", () => ({
  requireNativeView: () => (props: { readonly revealed: boolean }) => (
    <input data-revealed={props.revealed} />
  ),
}));
vi.mock("react-native", () => ({
  processColor: () => 0,
  View: ({ children }: { readonly children?: ReactNode }) => children,
  Pressable: (props: { readonly accessibilityLabel: string; readonly onPress: () => void }) => (
    <button aria-label={props.accessibilityLabel} onClick={props.onPress} />
  ),
}));
vi.mock("./AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../lib/mobileTheme", () => ({ flattenThemeColor: () => "#000000" }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
/* oxlint-enable deva/no-mock-soup-in-tests */

const { SecretTextInput } = await import("./SecretTextInput.android");

it("offers no way to reveal a field that is not revealable", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  const root = createRoot(element);
  const field = (revealable: boolean) => (
    <SecretTextInput
      accessibilityLabel="Value"
      placeholder=""
      value="fake"
      editable
      revealable={revealable}
      onChangeText={() => {}}
      onSubmitEditing={() => {}}
    />
  );
  await act(async () => root.render(field(true)));
  await act(async () => element.querySelector("button")!.click());
  expect(element.querySelector("input")!.dataset.revealed).toBe("true");
  await act(async () => root.render(field(false)));
  expect(element.querySelector("button")).toBeNull();
  expect(element.querySelector("input")!.dataset.revealed).toBe("false");
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
