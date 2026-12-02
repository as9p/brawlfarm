/** The settings page: all six sections on one long page, the section list marking the one in
 * view, a click that scrolls and rewrites the URL without a remount, old links that land on
 * their section, and the saved caption under the section that wrote. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Settings } from "./Settings";
import type { AppSettings } from "../api/types";
import { makeInstance, makeSettings } from "../test/fixtures";
import { jsonResponse, stubFetch } from "../test/http";
import { renderWithProviders } from "../test/renderWithProviders";

function stubApi(): void {
  let stored = makeSettings();
  stubFetch((url, init) => {
    if (url === "/api/instances") return jsonResponse({ instances: [makeInstance()] });
    if (url === "/api/settings/defaults") return jsonResponse(makeSettings());
    if (url === "/api/setup/scan") return jsonResponse({ adb_found: true, devices: [] });
    if (url === "/api/health") return jsonResponse({ version: "1.1.0", home: "C:/home" });
    if (url !== "/api/settings") return jsonResponse({});
    if (init?.method !== "PUT") return jsonResponse(stored);
    stored = JSON.parse(String(init.body)) as AppSettings;
    return jsonResponse(stored);
  });
}

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

function mount(route: string) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/settings/:section?" element={<Settings />} />
      </Routes>
      <Where />
    </>,
    { route },
  );
}

/** The observer the page builds, kept so a test can say which sections are in view. */
let observed: { callback: IntersectionObserverCallback; targets: Element[] } | null = null;

class FakeObserver {
  constructor(callback: IntersectionObserverCallback) {
    observed = { callback, targets: [] };
  }
  observe(target: Element) {
    observed?.targets.push(target);
  }
  disconnect() {}
  unobserve() {}
}

const scrolled = vi.fn();

beforeEach(() => {
  observed = null;
  scrolled.mockReset();
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this.id);
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const sectionList = () => screen.getByRole("navigation", { name: "Settings sections" });

describe("Settings", () => {
  it("renders every section on one page, in order, each with an id and a heading", async () => {
    stubApi();
    mount("/settings");
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Settings",
    ]);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Instances",
      "Connection",
      "Behavior",
      "Notifications",
      "Data",
      "About",
    ]);
    for (const id of ["instances", "connection", "behavior", "notifications", "data", "about"]) {
      expect(document.getElementById(`settings-${id}`)).not.toBeNull();
    }
    expect(within(sectionList()).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Instances",
      "Connection",
      "Behavior",
      "Notifications",
      "Data",
      "About",
    ]);
    expect(within(sectionList()).getByRole("link", { name: "About" })).toHaveAttribute(
      "href",
      "/settings/about",
    );
    // The first section is the one marked before anything has scrolled.
    expect(within(sectionList()).getByRole("link", { name: "Instances" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(await screen.findByRole("switch", { name: "Leave the gas early" })).toBeInTheDocument();
    expect(await screen.findByLabelText("ntfy topic")).toBeInTheDocument();
  });

  it("scrolls an old /settings/behavior link to the Behavior section", async () => {
    stubApi();
    mount("/settings/behavior");
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith("settings-behavior"));
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(within(sectionList()).getByRole("link", { name: "Behavior" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("stays at the top for a section that is not one of the six", async () => {
    stubApi();
    mount("/settings/nope");
    expect(await screen.findByRole("switch", { name: "Leave the gas early" })).toBeInTheDocument();
    expect(scrolled).not.toHaveBeenCalled();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(6);
  });

  it("scrolls to a section on click and replaces the URL without a remount", async () => {
    stubApi();
    mount("/settings");
    const gas = await screen.findByRole("switch", { name: "Leave the gas early" });
    await userEvent.click(within(sectionList()).getByRole("link", { name: "Notifications" }));
    expect(scrolled).toHaveBeenLastCalledWith("settings-notifications");
    expect(screen.getByTestId("where")).toHaveTextContent("/settings/notifications");
    expect(within(sectionList()).getByRole("link", { name: "Notifications" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    // The same element is still mounted, so the page did not rebuild itself.
    expect(screen.getByRole("switch", { name: "Leave the gas early" })).toBe(gas);
  });

  it("marks the section the observer reports in view", async () => {
    stubApi();
    mount("/settings");
    await screen.findByRole("switch", { name: "Leave the gas early" });
    expect(observed?.targets).toHaveLength(6);
    const data = document.getElementById("settings-data") as Element;
    act(() => {
      observed?.callback(
        [{ target: data, isIntersecting: true } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
    expect(within(sectionList()).getByRole("link", { name: "Data" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(within(sectionList()).getByRole("link", { name: "Instances" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  /** Says the observer now sees only `id`, as a scroll would. */
  function report(id: string) {
    const target = document.getElementById(`settings-${id}`) as Element;
    act(() => {
      observed?.callback(
        [{ target, isIntersecting: true } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
  }

  const marked = () =>
    within(sectionList())
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "true")
      .map((link) => link.textContent);

  it("keeps a clicked section marked until a wheel releases it", async () => {
    stubApi();
    mount("/settings");
    await screen.findByRole("switch", { name: "Leave the gas early" });
    await userEvent.click(within(sectionList()).getByRole("link", { name: "About" }));
    report("data");
    expect(marked()).toEqual(["About"]);
    fireEvent.wheel(window);
    report("data");
    expect(marked()).toEqual(["Data"]);
  });

  it("ignores its own scroll but lets a scroll by the reader release the pin", async () => {
    stubApi();
    mount("/settings");
    await screen.findByRole("switch", { name: "Leave the gas early" });
    await userEvent.click(within(sectionList()).getByRole("link", { name: "About" }));
    // Inside the window the page's own scroll is still moving.
    fireEvent.scroll(window);
    report("data");
    expect(marked()).toEqual(["About"]);
    // Once that scroll has ended, a scroll is the reader's, such as a dragged scrollbar.
    fireEvent(window, new Event("scrollend"));
    fireEvent.scroll(window);
    report("data");
    expect(marked()).toEqual(["Data"]);
  });

  it("lands an old link even when the settings document fails to load", async () => {
    stubFetch((url) => {
      if (url === "/api/settings") return jsonResponse({ detail: "boom" }, 500);
      if (url === "/api/instances") return jsonResponse({ instances: [] });
      return jsonResponse({});
    });
    mount("/settings/about");
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith("settings-about"));
    expect(marked()).toEqual(["About"]);
  });

  it("keeps an unknown section at the top when the settings load late", async () => {
    let release: (() => void) | null = null;
    stubFetch((url) => {
      if (url === "/api/settings") {
        return new Promise<Response>((resolve) => {
          release = () => resolve(jsonResponse(makeSettings()));
        });
      }
      if (url === "/api/instances") return jsonResponse({ instances: [makeInstance()] });
      return jsonResponse({});
    });
    mount("/settings/nope");
    await waitFor(() => expect(release).not.toBeNull());
    expect(scrolled).not.toHaveBeenCalled();
    act(() => {
      release?.();
    });
    expect(await screen.findByRole("switch", { name: "Leave the gas early" })).toBeInTheDocument();
    expect(scrolled).not.toHaveBeenCalled();
    expect(marked()).toEqual(["Instances"]);
  });

  it("names the section in the saved caption and announces it politely", async () => {
    stubApi();
    mount("/settings/behavior");
    await userEvent.click(await screen.findByRole("switch", { name: "Leave the gas early" }));
    const caption = await screen.findByText(/^Behavior saved \d\d:\d\d$/);
    expect(caption).toHaveClass("text-[12px]", "text-muted");
    expect(caption.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
  });

  it("moves the caption to whichever section saved last", async () => {
    stubApi();
    mount("/settings");
    expect(screen.queryByText(/saved \d\d:\d\d$/)).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole("switch", { name: "Leave the gas early" }));
    expect(await screen.findByText(/^Behavior saved \d\d:\d\d$/)).toBeInTheDocument();

    const topic = await screen.findByLabelText("ntfy topic");
    fireEvent.change(topic, { target: { value: "brawlfarm-home" } });
    fireEvent.blur(topic);
    expect(await screen.findByText(/^Notifications saved \d\d:\d\d$/)).toBeInTheDocument();
    expect(screen.queryByText(/^Behavior saved \d\d:\d\d$/)).not.toBeInTheDocument();
  });
});
