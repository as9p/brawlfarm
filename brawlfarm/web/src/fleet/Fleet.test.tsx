/** The board: the header with its count and Add instance, the farm's figures, one lane
 * per instance with its own controls, the merged feed, and the sentences for an empty
 * farm and a list that failed. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Fleet } from "./Fleet";
import { Toaster } from "../components/ui/Toast";
import { closeEvents, setEventSourceFactory } from "../live/useEvents";
import { resetToasts } from "../lib/toast";
import { silentStream, stubFarm } from "../test/farm";
import { makeInstance } from "../test/fixtures";
import { jsonResponse, stubFetch } from "../test/http";
import { renderWithProviders } from "../test/renderWithProviders";

const FLEET = [
  makeInstance({ name: "Rvc64", adb_port: 5591, state: "farming", today: { games: 12, trophies: 86 } }),
  makeInstance({ name: "Rvc64_1", adb_port: 5593, state: "stopped", today: { games: 4, trophies: -12 } }),
  makeInstance({ name: "Rvc64_2", adb_port: 5595, state: "scheduled_break", until: "2026-09-12T21:30:00", today: { games: 0, trophies: 0 } }),
];

/** The KPI band read back as label/value pairs. */
function bandPairs(container: HTMLElement): string[][] {
  return [...container.querySelectorAll("dl > div")].map((pair) => [
    pair.querySelector("dt")?.textContent ?? "",
    pair.querySelector("dd")?.textContent ?? "",
  ]);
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

describe("Fleet", () => {
  it("heads the board with Farm, the instance count and a way to add one", async () => {
    stubFarm(FLEET);
    renderWithProviders(<Fleet />);
    expect(await screen.findByText("3 instances")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Farm" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add instance" })).toHaveAttribute(
      "href",
      "/settings/instances",
    );
  });

  it("shows skeleton lanes, and nothing numeric, before the first response", () => {
    stubFetch(() => new Promise<Response>(() => {}));
    renderWithProviders(<Fleet />);
    expect(screen.getAllByTestId("fleet-skeleton-card")).toHaveLength(3);
    expect(screen.getByText("Loading fleet")).toBeInTheDocument();
    expect(screen.queryByText("Games today")).not.toBeInTheDocument();
  });

  it("adds up the farm's figures in the band", async () => {
    stubFarm(FLEET);
    const { container } = renderWithProviders(<Fleet />);
    await waitFor(() => {
      expect(bandPairs(container)).toEqual([
        ["Games today", "16"],
        ["Trophies today", "+74"],
        ["Avg placement", "3.4"],
        ["Farmed", "4 h 0 min"],
        ["Games per hour", "4.0"],
        ["Disconnects", "3"],
      ]);
    });
  });

  it("draws one lane per instance, each with the controls its state allows", async () => {
    stubFarm(FLEET);
    renderWithProviders(<Fleet />);
    const running = await screen.findByTestId("lane-Rvc64");
    expect(within(running).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    expect(within(running).getByRole("button", { name: "Restart" })).toBeInTheDocument();
    const stopped = screen.getByTestId("lane-Rvc64_1");
    expect(within(stopped).queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
    expect(within(stopped).getByRole("button", { name: "Start" })).toBeInTheDocument();
    expect(within(screen.getByTestId("lane-Rvc64_2")).getAllByText("Break until 21:30").length).toBeGreaterThan(0);
  });

  it("starts one instance from its own lane", async () => {
    const calls = stubFarm(FLEET);
    renderWithProviders(<Fleet />);
    const stopped = await screen.findByTestId("lane-Rvc64_1");
    await userEvent.click(within(stopped).getByRole("button", { name: "Start" }));
    await waitFor(() => {
      expect(calls.some((call) => call.url === "/api/instances/Rvc64_1/start")).toBe(true);
    });
  });

  it("stops every instance from the header, and the undo starts only the one that ran", async () => {
    const calls = stubFarm(FLEET);
    renderWithProviders(
      <>
        <Fleet />
        <Toaster />
      </>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Stop all" }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url.endsWith("/stop")).map((call) => call.url)).toEqual([
        "/api/instances/Rvc64/stop",
        "/api/instances/Rvc64_1/stop",
        "/api/instances/Rvc64_2/stop",
      ]);
    });
    await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url.endsWith("/start")).map((call) => call.url)).toEqual([
        "/api/instances/Rvc64/start",
      ]);
    });
  });

  it("starts every instance from the header", async () => {
    const calls = stubFarm(FLEET);
    renderWithProviders(<Fleet />);
    await userEvent.click(await screen.findByRole("button", { name: "Start all" }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url.endsWith("/start"))).toHaveLength(3);
    });
  });

  it("merges every instance's feed under one heading", async () => {
    const calls = stubFarm(FLEET);
    renderWithProviders(<Fleet />);
    expect(await screen.findByRole("heading", { name: "Feed, all instances" })).toBeInTheDocument();
    await waitFor(() => {
      for (const name of ["Rvc64", "Rvc64_1", "Rvc64_2"]) {
        expect(calls.some((call) => call.url.startsWith(`/api/instances/${name}/feed`))).toBe(true);
      }
    });
  });

  it("tells a new user what to do when there are no instances", async () => {
    stubFarm([]);
    renderWithProviders(<Fleet />);
    expect(await screen.findByText("No instances yet.")).toBeInTheDocument();
    expect(screen.getByText("Open setup to find your BlueStacks instances.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open setup" })).toHaveAttribute("href", "/setup");
  });

  it("shows the API's own sentence when the list cannot be fetched", async () => {
    stubFetch((url) =>
      url === "/api/instances"
        ? jsonResponse({ detail: "adb did not answer" }, 503)
        : jsonResponse({ summary: { hours_farmed: 0 } }),
    );
    renderWithProviders(<Fleet />);
    expect(await screen.findByText("adb did not answer")).toBeInTheDocument();
  });
});
