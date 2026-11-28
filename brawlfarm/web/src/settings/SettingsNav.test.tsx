/** The section nav's narrow-screen edge: the row that scrolls carries a hairline a reader
 * sees and a screen reader ignores, and the row itself still scrolls inside the wrapper. */
import { describe, expect, it } from "vitest";

import { SettingsNav } from "./SettingsNav";
import { renderWithProviders } from "../test/renderWithProviders";

describe("SettingsNav", () => {
  it("marks the scrolling edge with a hairline the reader sees and a screen reader ignores", () => {
    const { container } = renderWithProviders(<SettingsNav />);

    const edge = container.querySelector("[data-edge]");
    expect(edge).not.toBeNull();
    expect(edge?.getAttribute("aria-hidden")).toBe("true");
    expect(edge?.className).toContain("pointer-events-none");
    expect(edge?.className).toContain("w-px");
    expect(edge?.className).not.toContain("gradient");
    expect(edge?.className).toContain("min-[820px]:hidden");
  });

  it("keeps the section row scrolling inside the wrapper", () => {
    const { container } = renderWithProviders(<SettingsNav />);

    const list = container.querySelector("ul");
    expect(list?.className).toContain("overflow-x-auto");
    expect(list?.parentElement?.className).toContain("relative");
  });
});
