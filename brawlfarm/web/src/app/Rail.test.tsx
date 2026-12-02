/** The section switcher in both its shapes, the rail and the phone tab bar: four sections
 * and Alerts, the current one marked, the unread count on Alerts, and the connection state
 * as a dot on the rail and a sentence above the page. */
import { renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AlertsDrawer } from "./AlertsDrawer";
import { ConnectionLine } from "./ConnectionLine";
import { Rail, TabBar, alertsLabel } from "./Rail";
import { closeAlertsDrawer, useAlertsDrawerOpen } from "../lib/alertsDrawer";
import type { Connection } from "../live/useEvents";
import { jsonResponse, stubFetch } from "../test/http";
import { makeAlert } from "../test/fixtures";
import { renderWithProviders } from "../test/renderWithProviders";

// The stream is module state, so the connection is stubbed rather than driven: these
// tests are about what the shell says, not about how the stream gets there.
const live = vi.hoisted(() => ({ connection: "connecting" as Connection }));

vi.mock("../live/useEvents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../live/useEvents")>()),
  useConnection: () => live.connection,
}));

function alertsDrawerIsOpen(): boolean {
  return renderHook(() => useAlertsDrawerOpen()).result.current;
}

function stubAlerts(unread: number): void {
  stubFetch(() => jsonResponse({ alerts: [], unread }));
}

afterEach(() => {
  live.connection = "connecting";
  closeAlertsDrawer();
  vi.unstubAllGlobals();
});

const SHAPES = [
  ["Rail", Rail],
  ["TabBar", TabBar],
] as const;

describe.each(SHAPES)("%s", (_, Component) => {
  it("links the four sections and offers Alerts with the unread count", async () => {
    stubAlerts(5);
    renderWithProviders(<Component />);
    const nav = screen.getByRole("navigation", { name: "Sections" });
    expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/",
      "/stats",
      "/calibration",
      "/settings",
    ]);
    expect(within(nav).getByRole("link", { name: "Farm" })).toHaveTextContent("Farm");
    expect(within(nav).getByRole("link", { name: "Stats" })).toHaveTextContent("Stats");
    // The word under the icon is shortened; the name a screen reader hears is not.
    expect(within(nav).getByRole("link", { name: "Calibration" })).toHaveTextContent("Calib");
    expect(within(nav).getByRole("link", { name: "Settings" })).toHaveTextContent("Settings");
    const alerts = await within(nav).findByRole("button", { name: "Alerts, 5 unread" });
    expect(alerts).toHaveTextContent("5");
    expect(alerts).toHaveTextContent("Alerts");
  });

  it.each([
    ["/", "Farm"],
    ["/instances/Rvc64", "Farm"],
    ["/stats", "Stats"],
    ["/calibration", "Calibration"],
    ["/settings/notifications", "Settings"],
  ])("marks the section that owns %s", (route, current) => {
    stubAlerts(0);
    renderWithProviders(<Component />, { route });
    const marked = screen
      .getAllByRole("link")
      .filter((a) => a.getAttribute("aria-current") === "page");
    expect(marked).toHaveLength(1);
    expect(marked[0]).toHaveAccessibleName(current);
    expect(marked[0].className).toContain("before:opacity-100");
  });

  it("hides the badge at zero and caps it at 99+ while the name says the true count", async () => {
    stubFetch(() => jsonResponse({ alerts: [makeAlert(), makeAlert({ id: 2 })], unread: 2 }));
    const { client } = renderWithProviders(<Component />);
    expect(await screen.findByText("2")).toBeInTheDocument();
    client.setQueryData(["alerts"], { alerts: [], unread: 120 });
    expect(await screen.findByText("99+")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Alerts, 120 unread" })).toBeInTheDocument();
    client.setQueryData(["alerts"], { alerts: [], unread: 0 });
    await vi.waitFor(() => {
      expect(screen.queryByText("99+")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Alerts, no unread" })).toBeInTheDocument();
  });

  it("opens the alerts drawer", async () => {
    stubAlerts(0);
    renderWithProviders(<Component />);
    expect(alertsDrawerIsOpen()).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /Alerts/ }));
    expect(alertsDrawerIsOpen()).toBe(true);
  });

  it("carries the shared focus ring and sets nothing but the badge in mono", async () => {
    stubAlerts(3);
    const { container } = renderWithProviders(<Component />);
    expect(screen.getByRole("link", { name: "Farm" }).className).toContain(
      "focus-visible:outline-accent",
    );
    expect(await screen.findByText("3")).toHaveClass("font-mono");
    expect(container.querySelectorAll(".font-mono")).toHaveLength(1);
  });
});

describe("Rail", () => {
  it("is sticky and full height, and only shows from 820 px up", () => {
    // jsdom lays nothing out, so the classes are the only evidence there is.
    stubAlerts(0);
    renderWithProviders(<Rail />);
    const nav = screen.getByRole("navigation", { name: "Sections" });
    expect(nav.className).toContain("sticky");
    expect(nav.className).toContain("h-screen");
    expect(nav.className).toContain("hidden");
    expect(nav.className).toContain("min-[820px]:flex");
    expect(screen.getByText("brawlfarm")).toBeInTheDocument();
  });

  it("shows the connection as a dot and a short word", () => {
    live.connection = "reconnecting";
    stubAlerts(0);
    renderWithProviders(<Rail />);
    const word = screen.getByText("Retrying");
    expect(word).toHaveAttribute("data-tone", "warn");
    expect(word).toHaveAttribute("title", "Reconnecting");
  });

  it("says Live once the stream is live", () => {
    live.connection = "live";
    stubAlerts(0);
    renderWithProviders(<Rail />);
    expect(screen.getByText("Live")).toHaveAttribute("data-tone", "ok");
  });
});

describe("TabBar", () => {
  it("is fixed to the bottom, clears the safe area, and hides from 820 px up", () => {
    stubAlerts(0);
    renderWithProviders(<TabBar />);
    const nav = screen.getByRole("navigation", { name: "Sections" });
    expect(nav.className).toContain("fixed");
    expect(nav.className).toContain("bottom-0");
    expect(nav.className).toContain("env(safe-area-inset-bottom");
    expect(nav.className).toContain("min-[820px]:hidden");
    // No room for the connection dot: the sentence above the page covers the phone.
    expect(screen.queryByText("Connecting")).not.toBeInTheDocument();
  });
});

describe("alertsLabel", () => {
  it("names the control by the true unread count, capped badge or not", () => {
    expect(alertsLabel(0)).toBe("Alerts, no unread");
    expect(alertsLabel(1)).toBe("Alerts, 1 unread");
    expect(alertsLabel(120)).toBe("Alerts, 120 unread");
  });
});

describe("ConnectionLine", () => {
  it("says in a sentence that it is reconnecting and what that costs", () => {
    live.connection = "reconnecting";
    renderWithProviders(<ConnectionLine />);
    const line = screen.getByRole("status");
    expect(line).toHaveTextContent("Reconnecting. Figures may be up to 30 s old.");
    expect(line).toHaveAttribute("aria-live", "polite");
  });

  it("says it is still connecting before the first event", () => {
    renderWithProviders(<ConnectionLine />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Connecting to brawlfarm. Figures may be up to 30 s old.",
    );
  });

  it("renders nothing once the stream is live", () => {
    live.connection = "live";
    renderWithProviders(<ConnectionLine />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("Alerts badge and drawer", () => {
  it("opens the drawer from the badge, closes it on Escape and hands focus back", async () => {
    stubAlerts(0);
    renderWithProviders(
      <>
        <Rail />
        <AlertsDrawer />
      </>,
    );
    const badge = screen.getByRole("button", { name: /^Alerts/ });
    await userEvent.click(badge);
    const drawer = await screen.findByRole("dialog", { name: "Alerts" });
    expect(drawer).toContainElement(document.activeElement as HTMLElement);
    await userEvent.keyboard("{Escape}");
    expect(alertsDrawerIsOpen()).toBe(false);
    expect(badge).toHaveFocus();
  });
});
