import { describe, expect, it } from "vite-plus/test";

import { buttonVariants } from "./button";

describe("buttonVariants sizes", () => {
  it("keeps existing button sizes unchanged", () => {
    expect(buttonVariants({ size: "default" })).toContain("h-9 px-[calc(--spacing(3)-1px)] sm:h-8");
    expect(buttonVariants({ size: "sm" })).toContain(
      "h-8 gap-1.5 px-[calc(--spacing(2.5)-1px)] sm:h-7",
    );
    expect(buttonVariants({ size: "sm-touch" })).toContain(
      "h-11 gap-1.5 px-[calc(--spacing(2.5)-1px)] sm:h-7",
    );
    expect(buttonVariants({ size: "lg" })).toContain("h-10 px-[calc(--spacing(3.5)-1px)] sm:h-9");
  });

  it("provides touch-lg with 48px minimum height on narrow or coarse-pointer screens and sm height on wide fine-pointer screens", () => {
    const classes = buttonVariants({ size: "touch-lg" });
    expect(classes).toContain("min-h-12");
    expect(classes).toContain("whitespace-normal");
    expect(classes).toContain("sm:pointer-fine:h-7");
    expect(classes).toContain("sm:pointer-fine:min-h-0");
  });
});
