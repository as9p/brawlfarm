/** The route at /: a farm of one opens its instance, two or more get the board, a lane
 * opens its instance unless the click was on one of its controls, and the recent games
 * stop at a dozen with the rest one link away. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Home } from "./Home";
import { RECENT_CAP } from "./RecentList";
import { closeEvents, setEventSourceFactory } from "../live/useEvents";
import { resetToasts } from "../lib/toast";
import { makeRecent, silentStream, stubFarm } from "../test/farm";
import { makeInstance } from "../test/fixtures";
import { renderWithProviders } from "../test/renderWithProviders";

const ONE = makeInstance({ name: "Rvc64", adb_port: 5591, state: "farming" });
const TWO = [
  ONE,
  makeInstance({ name: "Rvc64_1", adb_port: 5593, state: "stopped" }),
];

/** Where the router is, so a navigation can be read back without a second page. */
function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function mountHome() {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/instances/:name" element={<p>Instance page</p>} />
      </Routes>
      <Where />
    </>,
    { route: "/" },
  );
}

beforeAll(() => {
  Object.defineProperty(URL, "createObjectURL", { value: vi.fn(() => "blob:shot"), writable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), writable: true });
});

beforeEach(() => {
  setEventSourceFactory(silentStream);
});

afterEach(() => {
  closeEvents();
  setEventSourceFactory(null);
  resetToasts();
  vi.unstubAllGlobals();
});

describe("Home", () => {
  it("opens the only instance's own page when the farm has one", async () => {
    stubFarm([ONE]);
    mountHome();
    expect(await screen.findByRole("heading", { level: 1, name: "Rvc64" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Today" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "Farm" })).not.toBeInTheDocument();
  });

  it("shows the board from two instances", async () => {
    stubFarm(TWO);
    mountHome();
    expect(await screen.findByRole("heading", { level: 1, name: "Farm" })).toBeInTheDocument();
    expect(await screen.findByTestId("lane-Rvc64")).toBeInTheDocument();
    expect(screen.getByTestId("lane-Rvc64_1")).toBeInTheDocument();
  });

  it("opens an instance when its lane is clicked", async () => {
    stubFarm(TWO);
    mountHome();
    await userEvent.click(await screen.findByTestId("lane-Rvc64_1"));
    expect(screen.getByTestId("where")).toHaveTextContent("/instances/Rvc64_1");
    expect(screen.getByText("Instance page")).toBeInTheDocument();
  });

  it("leaves a click on a lane's button to the button", async () => {
    const calls = stubFarm(TWO);
    mountHome();
    const lane = await screen.findByTestId("lane-Rvc64_1");
    await userEvent.click(within(lane).getByRole("button", { name: "Start" }));
    await waitFor(() => {
      expect(calls.some((call) => call.url === "/api/instances/Rvc64_1/start")).toBe(true);
    });
    expect(screen.getByTestId("where")).toHaveTextContent(/^\/$/);
  });

  it("caps the recent games at a dozen and links the rest in Stats", async () => {
    stubFarm(TWO, makeRecent(20));
    mountHome();
    const heading = await screen.findByRole("heading", { name: "Recent games" });
    const region = heading.closest("section") as HTMLElement;
    await waitFor(() => {
      // One header row and the capped body.
      expect(within(region).getAllByRole("row")).toHaveLength(RECENT_CAP + 1);
    });
    expect(RECENT_CAP).toBe(12);
    expect(within(region).getByRole("link", { name: "All in Stats" })).toHaveAttribute(
      "href",
      "/stats",
    );
  });
});
