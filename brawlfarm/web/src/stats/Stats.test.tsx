/** The Stats page: the URL is the only place the range and the selection live, an unknown
 * instance in a stale link is dropped rather than 404ing, and the three states above the
 * data (skeleton, empty, error) are the ones the brief pins. */
import { renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useSearchParams } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Stats } from "./Stats";
import { resetToasts, useToasts } from "../lib/toast";
import { makeConnection, makeInstance, makeSchedule, makeStats } from "../test/fixtures";
import { type FetchCall, jsonResponse, stubFetch } from "../test/http";
import { renderWithProviders } from "../test/renderWithProviders";

afterEach(() => {
  resetToasts();
  vi.unstubAllGlobals();
});

function toastMessages(): string[] {
  return renderHook(() => useToasts()).result.current.map((item) => item.message);
}

/** One session running through the fixture games' evening. */
const SCHEDULE = makeSchedule({
  plan_date: "2026-09-12",
  sessions: [{ start: "2026-09-12T20:30:00", end: "2026-09-12T23:00:00" }],
  day_end: "2026-09-12T23:00:00",
  now: "2026-09-12T22:30:00",
});

/** Two configured instances, an aggregate, and an ok connection. `stats` overrides the
 * aggregate; `statsStatus` makes GET /api/stats fail, `instancesStatus` the list, and
 * `instances` replaces the two. Every schedule is SCHEDULE, on the fixture games' day. */
function server(
  options: {
    stats?: ReturnType<typeof makeStats>;
    /** What `/api/stats?range=all` with no instance filter answers, when it differs. */
    allTimeStats?: ReturnType<typeof makeStats>;
    statsStatus?: number;
    instancesStatus?: number;
    instances?: ReturnType<typeof makeInstance>[];
  } = {},
): FetchCall[] {
  return stubFetch((url) => {
    if (url === "/api/instances") {
      if (options.instancesStatus !== undefined) {
        return jsonResponse({ detail: "config.toml is unreadable" }, options.instancesStatus);
      }
      return jsonResponse({
        instances: options.instances ?? [
          makeInstance({ name: "Pie64", player_tag: "#2P0YLQ9" }),
          makeInstance({ name: "Pie64_1", adb_port: 5565, player_tag: "#2P0YLQ9" }),
        ],
      });
    }
    if (url === "/api/connection/check") return jsonResponse(makeConnection());
    if (url.endsWith("/schedule")) return jsonResponse(SCHEDULE);
    if (url.startsWith("/api/stats")) {
      if (options.statsStatus !== undefined) {
        return jsonResponse({ detail: "games.csv is unreadable" }, options.statsStatus);
      }
      if (url === "/api/stats?range=all" && options.allTimeStats !== undefined) {
        return jsonResponse(options.allTimeStats);
      }
      return jsonResponse(options.stats ?? makeStats());
    }
    throw new Error(`unstubbed request: ${url}`);
  }).calls;
}

/** The query string the page last wrote, so a change with no request behind it, such as
 * the view, is still checkable. */
function Search() {
  const [params] = useSearchParams();
  return <span data-testid="search">{params.toString()}</span>;
}

function mount(route = "/stats") {
  return renderWithProviders(
    <Routes>
      <Route
        path="/stats"
        element={
          <>
            <Stats />
            <Search />
          </>
        }
      />
    </Routes>,
    { route },
  );
}

/** The page's own stats requests. The session band's per-instance today requests are left
 * out: no test here asks the page itself for Today. */
function statsUrls(calls: FetchCall[]): string[] {
  return calls
    .filter((c) => c.url.startsWith("/api/stats?") && !c.url.includes("range=today"))
    .map((c) => c.url);
}

describe("Stats", () => {
  it("defaults to 7 days with no query string", async () => {
    const calls = server();
    mount();
    await waitFor(() => {
      expect(statsUrls(calls)).toEqual(["/api/stats?range=7d"]);
    });
    expect(await screen.findByRole("radio", { name: "7 days" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("reads the range and the selection out of the URL", async () => {
    const calls = server();
    mount("/stats?range=30d&instances=Pie64");
    await waitFor(() => {
      expect(statsUrls(calls)).toEqual(["/api/stats?range=30d&instances=Pie64"]);
    });
    expect(screen.getByRole("radio", { name: "30 days" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("button", { name: "Pie64_1" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("falls back to 7 days for an unparsable range", async () => {
    const calls = server();
    mount("/stats?range=fortnight");
    await waitFor(() => {
      expect(statsUrls(calls)).toEqual(["/api/stats?range=7d"]);
    });
  });

  it("drops a name that is not configured", async () => {
    const calls = server();
    mount("/stats?instances=Pie64,Pie32");
    await waitFor(() => {
      expect(statsUrls(calls)).toEqual(["/api/stats?range=7d&instances=Pie64"]);
    });
    // Read outside waitFor: renderHook mounts into the body, and a retry loop watching the
    // body for changes would keep waking itself up.
    expect(toastMessages()).toEqual(["Pie32 is no longer configured"]);
  });

  it("says nothing when every asked name is configured", async () => {
    const calls = server();
    mount("/stats?instances=Pie64");
    await waitFor(() => {
      expect(statsUrls(calls)).toEqual(["/api/stats?range=7d&instances=Pie64"]);
    });
    expect(toastMessages()).toEqual([]);
  });

  it("puts the chart and the brawlers on the left, placement, trophies by placement and recent games on the right", async () => {
    server();
    mount();
    await screen.findByRole("heading", { name: "Brawlers" });
    const left = screen.getByTestId("stats-left");
    const right = screen.getByTestId("stats-right");
    expect(screen.getByTestId("stats-body").children).toHaveLength(2);
    const names = (column: HTMLElement) =>
      within(column)
        .getAllByRole("heading", { level: 2 })
        .map((h) => h.textContent);
    expect(names(left)).toEqual(["Trophies, cumulative, last 7 days", "Brawlers"]);
    expect(names(right)).toEqual(["Placement", "Trophies by placement", "Recent games"]);
    // On a phone the columns dissolve into one, and these orders make it chart,
    // placement, trophies by placement, brawlers, recent games.
    const order = (name: string) =>
      Array.from(
        screen.getByRole("heading", { name }).closest("[class^='order-']")?.classList ?? [],
      ).find((c) => c.startsWith("order-"));
    expect(
      [
        "Trophies, cumulative, last 7 days",
        "Placement",
        "Trophies by placement",
        "Brawlers",
        "Recent games",
      ].map(order),
    ).toEqual(["order-1", "order-2", "order-3", "order-4", "order-5"]);
    expect(left).toHaveClass("max-[819px]:contents");
    expect(right).toHaveClass("max-[819px]:contents");
  });

  it("lets the brawler table scroll inside its column rather than widen the page", async () => {
    server();
    mount();
    await screen.findByRole("heading", { name: "Brawlers" });
    expect(screen.getByTestId("stats-left")).toHaveClass("min-w-0");
    expect(screen.getByTestId("stats-right")).toHaveClass("min-w-0");
  });

  it("shows the session band under the KPIs with a named timeline per instance", async () => {
    server();
    mount();
    const band = await screen.findByTestId("session-band");
    expect(within(band).getByRole("heading", { name: "Today’s session" })).toBeInTheDocument();
    expect(within(band).getByText(/^This session: /)).toBeInTheDocument();
    expect(await within(band).findAllByTestId("session-timeline")).toHaveLength(2);
    expect(within(band).getByRole("heading", { level: 3, name: "Pie64" })).toBeInTheDocument();
    expect(within(band).getByRole("heading", { level: 3, name: "Pie64_1" })).toBeInTheDocument();
    expect(within(band).getAllByRole("img", { name: /this session/ })).toHaveLength(2);
    expect(
      screen.getByTestId("metrics-row").compareDocumentPosition(band),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      band.compareDocumentPosition(screen.getByTestId("stats-body")),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows only the selected instance in the session band, unnamed", async () => {
    server();
    mount("/stats?instances=Pie64_1");
    const band = await screen.findByTestId("session-band");
    expect(await within(band).findAllByTestId("session-timeline")).toHaveLength(1);
    expect(band.querySelector("[data-instance]")).toHaveAttribute("data-instance", "Pie64_1");
    // One row needs no name: the filter chip already says which instance it is.
    expect(within(band).queryByRole("heading", { level: 3 })).toBeNull();
    // Pie64_1 played two games today in the fixture.
    expect(within(band).getAllByTestId("timeline-game")).toHaveLength(2);
  });

  it("says there is no session in one line when no instance played today or runs now", async () => {
    server({
      stats: makeStats({ series: [] }),
      instances: [
        makeInstance({
          name: "Pie64",
          player_tag: "#2P0YLQ9",
          state: "stopped",
          session: null,
          last_session: null,
        }),
      ],
    });
    mount();
    const band = await screen.findByTestId("session-band");
    expect(await within(band).findByText("No session today.")).toBeInTheDocument();
    expect(within(band).queryByText(/^This session: /)).toBeNull();
    expect(within(band).queryByTestId("session-timeline")).toBeNull();
    expect(within(band).queryByRole("heading", { level: 3 })).toBeNull();
  });

  it("rewrites the URL and refetches when a chip is toggled", async () => {
    const calls = server();
    mount();
    await screen.findByRole("button", { name: "Pie64_1" });
    await userEvent.click(screen.getByRole("button", { name: "Pie64_1" }));
    await waitFor(() => {
      expect(statsUrls(calls)).toEqual([
        "/api/stats?range=7d",
        "/api/stats?range=7d&instances=Pie64",
      ]);
    });
    expect(screen.getByRole("link", { name: "Export CSV" })).toHaveAttribute(
      "href",
      "/api/stats/export.csv?range=7d&instances=Pie64",
    );
  });

  it("will not let the last enabled chip be turned off", async () => {
    const calls = server();
    mount("/stats?instances=Pie64");
    await screen.findByRole("button", { name: "Pie64" });
    await userEvent.click(screen.getByRole("button", { name: "Pie64" }));
    await waitFor(() => {
      expect(statsUrls(calls)).toEqual(["/api/stats?range=7d&instances=Pie64"]);
    });
  });

  it("shows the skeleton while the first request is in flight, and the toolbar with it", () => {
    stubFetch(() => new Promise<Response>(() => undefined));
    mount();
    expect(screen.getByTestId("stats-skeleton")).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Range" })).toBeInTheDocument();
    expect(screen.getByTestId("stats-skeleton").querySelectorAll("[data-block]")).toHaveLength(7);
  });

  it("shows the empty sentence and nothing below it when the range has no games", async () => {
    server({
      stats: makeStats({
        summary: {
          games: 0,
          trophies: 0,
          trophies_per_hour: null,
          avg_placement: null,
          win_rate: null,
          hours_farmed: 0,
          trophies_by_placement: [],
        },
        series: [],
        brawlers: [],
        placements: [],
        recent: [],
      }),
    });
    mount("/stats?range=all");
    expect(await screen.findByText("Stats appear after the first match.")).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Range" })).toBeInTheDocument();
    expect(screen.queryByTestId("metrics-row")).toBeNull();
  });

  it("says a narrowed view is empty and offers all time across every instance", async () => {
    const calls = server({
      stats: makeStats({
        summary: {
          games: 0,
          trophies: 0,
          trophies_per_hour: null,
          avg_placement: null,
          win_rate: null,
          hours_farmed: 0,
          trophies_by_placement: [],
        },
        series: [],
        brawlers: [],
        placements: [],
        recent: [],
      }),
      allTimeStats: makeStats(),
    });
    mount("/stats?range=30d&instances=Pie64");
    expect(await screen.findByText("No games in this range.")).toBeInTheDocument();
    expect(screen.queryByText("Stats appear after the first match.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show all time" }));
    await waitFor(() => {
      expect(statsUrls(calls)).toContain("/api/stats?range=all");
    });
  });

  it("says a farm that never played has no stats yet, even on the 7 day default", async () => {
    const calls = server({
      stats: makeStats({
        summary: {
          games: 0,
          trophies: 0,
          trophies_per_hour: null,
          avg_placement: null,
          win_rate: null,
          hours_farmed: 0,
          trophies_by_placement: [],
        },
        series: [],
        brawlers: [],
        placements: [],
        recent: [],
      }),
    });
    mount("/stats");
    expect(await screen.findByText("Stats appear after the first match.")).toBeInTheDocument();
    expect(screen.queryByText("No games in this range.")).toBeNull();
    expect(statsUrls(calls)).toContain("/api/stats?range=all");
  });

  it("shows the failure, not the skeleton, when the instance list cannot load", async () => {
    server({ instancesStatus: 500 });
    mount();
    expect(await screen.findByText("config.toml is unreadable")).toBeInTheDocument();
    expect(screen.queryByTestId("stats-skeleton")).toBeNull();
    // There is nothing to pick and nothing to scope, so the toolbar stays away too.
    expect(screen.queryByRole("radiogroup", { name: "Range" })).toBeNull();
  });

  it("shows an ErrorBlock and nothing else when the request fails", async () => {
    server({ statsStatus: 500 });
    mount();
    expect(await screen.findByText("games.csv is unreadable")).toBeInTheDocument();
    expect(screen.queryByTestId("metrics-row")).toBeNull();
    expect(screen.queryByText("Stats appear after the first match.")).toBeNull();
  });

  it("shows the metrics row and the connection strip above it", async () => {
    stubFetch((url) => {
      if (url === "/api/instances") {
        return jsonResponse({ instances: [makeInstance({ name: "Pie64", player_tag: "" })] });
      }
      if (url === "/api/connection/check") {
        return jsonResponse(makeConnection({ status: "no_tag" }));
      }
      if (url.startsWith("/api/stats")) return jsonResponse(makeStats());
      if (url.endsWith("/schedule")) return jsonResponse(SCHEDULE);
      throw new Error(`unstubbed request: ${url}`);
    });
    mount();
    expect(await screen.findByTestId("metrics-row")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Add a player tag for Pie64 in Settings, Instances to see its games.",
    );
  });

  it("draws the chart for the selection, legend and all", async () => {
    server();
    mount();
    expect(
      await screen.findByRole("img", { name: "Cumulative trophy change" }),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("legend-entry").map((n) => n.textContent)).toEqual([
      "Pie64",
      "Pie64_1",
    ]);
  });

  it("opens in the table view when the URL says so", async () => {
    server();
    mount("/stats?view=table");
    expect(await screen.findByRole("radio", { name: "Table" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByRole("img", { name: "Cumulative trophy change" })).toBeNull();
  });

  it("falls back to the chart for an unparsable view", async () => {
    server();
    mount("/stats?view=pie");
    expect(
      await screen.findByRole("img", { name: "Cumulative trophy change" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Chart" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("writes the table view into the URL and leaves the range and the selection alone", async () => {
    server();
    mount("/stats?range=30d&instances=Pie64");
    await screen.findByRole("radio", { name: "Table" });
    await userEvent.click(screen.getByRole("radio", { name: "Table" }));
    expect(screen.getByTestId("search")).toHaveTextContent(
      "range=30d&instances=Pie64&view=table",
    );
  });

  it("drops the view param again when the chart comes back", async () => {
    server();
    mount("/stats?range=30d&instances=Pie64&view=table");
    await screen.findByRole("radio", { name: "Chart" });
    await userEvent.click(screen.getByRole("radio", { name: "Chart" }));
    expect(screen.getByTestId("search")).toHaveTextContent("range=30d&instances=Pie64");
    expect(screen.getByTestId("search").textContent).not.toContain("view");
  });

  it("shows the brawler table, the placement cards and the recent games", async () => {
    server();
    mount();
    expect(await screen.findByRole("heading", { name: "Brawlers" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Stats",
    ]);
    const placement = screen.getByRole("heading", { name: "Placement" });
    const trophies = screen.getByRole("heading", { name: "Trophies by placement" });
    // Trophies by placement sits under the Placement card, in the same column.
    const right = screen.getByTestId("stats-right");
    expect(right).toContainElement(placement);
    expect(right).toContainElement(trophies);
    expect(
      placement.closest("section")?.compareDocumentPosition(trophies.closest("section") as Node),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByRole("heading", { name: "Recent games" })).toBeInTheDocument();
    expect(screen.getAllByRole("row", { name: /NORI/ }).length).toBeGreaterThan(0);
  });
});
