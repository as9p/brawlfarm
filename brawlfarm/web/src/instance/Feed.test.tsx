/** This session's narration: what it loads per chip, what it appends from the stream, and
 * what Follow does when the reader scrolls back to read. */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FEED_PAGE, Feed, appendRecord } from "./Feed";
import { createQueryClient, queryKeys } from "../api/queries";
import type { FeedResponse } from "../api/types";
import { makeFeedRecord } from "../test/fixtures";
import { type FetchCall, jsonResponse, stubFetch } from "../test/http";
import { renderWithProviders } from "../test/renderWithProviders";

const handlers: ((payload: unknown) => void)[] = [];

// Feed installs its own "feed" subscriber, so the test delivers frames straight to it.
// The real stream, its backoff and its de-duplication are task 2's own tests.
vi.mock("../live/useEvents", () => ({
  subscribe: (_kind: string, handler: (payload: unknown) => void) => {
    handlers.push(handler);
    return () => {
      handlers.splice(handlers.indexOf(handler), 1);
    };
  },
  useConnection: () => "live" as const,
}));

const SESSION = "session-20260911-101500.jsonl";
const FEED = "/api/instances/Pie64/feed";

function query(url: string): URLSearchParams {
  return new URLSearchParams(url.slice(url.indexOf("?") + 1));
}

/** Answer every feed request with whatever `records` makes of the chip it asked for. */
function stubFeed(records: (kind: string) => ReturnType<typeof makeFeedRecord>[]): FetchCall[] {
  return stubFetch((url) =>
    jsonResponse({ session: SESSION, records: records(query(url).get("kind") ?? "all") }),
  ).calls;
}

function lastFeedQuery(calls: FetchCall[]): URLSearchParams {
  return query(calls.filter((call) => call.url.startsWith(FEED)).at(-1)?.url ?? "");
}

function emit(record: ReturnType<typeof makeFeedRecord>, session = SESSION): void {
  act(() => {
    for (const handler of [...handlers]) {
      handler({ instance: "Pie64", session, record });
    }
  });
}

beforeEach(() => {
  handlers.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Feed", () => {
  it("loads 200 lines of the chosen kind and reloads when the chip changes", async () => {
    const calls = stubFeed((kind) =>
      kind === "errors"
        ? [makeFeedRecord({ seq: 9, event: "crash", category: "errors", fields: { err: "boom" } })]
        : [makeFeedRecord({ seq: 1 })],
    );
    renderWithProviders(<Feed names={["Pie64"]} />);
    expect(await screen.findByText("Playing")).toBeInTheDocument();
    const first = lastFeedQuery(calls);
    expect([first.get("kind"), first.get("limit")]).toEqual(["all", "200"]);
    await userEvent.click(screen.getByRole("radio", { name: "Errors" }));
    expect(await screen.findByText("Crash: boom")).toBeInTheDocument();
    const second = lastFeedQuery(calls);
    expect([second.get("kind"), second.get("limit")]).toEqual(["errors", "200"]);
  });

  it("says the feed is loading without drawing a box around it", async () => {
    stubFetch(() => new Promise<Response>(() => {}));
    const { container } = renderWithProviders(<Feed names={["Pie64"]} />);
    const panel = await screen.findByRole("status", { name: "Loading the feed" });
    expect(panel).toHaveAttribute("aria-busy", "true");
    // The filter row stays up while the first page loads, and the feed sits between
    // hairlines edge to edge, so no bordered box is drawn at all.
    const boxes = [...container.querySelectorAll("*")].filter((el) =>
      el.className.toString().includes("rounded-[10px]"),
    );
    expect(boxes).toHaveLength(0);
  });

  it("shows the filter's own empty copy, and Show all goes back to every line", async () => {
    stubFeed((kind) => (kind === "all" ? [makeFeedRecord({ seq: 1 })] : []));
    renderWithProviders(<Feed names={["Rvc64"]} />);
    expect(await screen.findByText("Playing")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Interrupts" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Errors" }));
    expect(await screen.findByText("No errors this session.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(await screen.findByText("Playing")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "All" })).toBeChecked();
  });

  it("says when there is nothing at all, with no Show all to offer", async () => {
    stubFeed(() => []);
    renderWithProviders(<Feed names={["Rvc64"]} />);
    expect(
      await screen.findByText("No lines yet. The feed fills as the instance plays."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show all" })).not.toBeInTheDocument();
  });

  it("appends a live line once, however many times it arrives", async () => {
    stubFeed(() => [makeFeedRecord({ seq: 1 })]);
    renderWithProviders(<Feed names={["Pie64"]} />);
    await screen.findByText("Playing");
    const line = makeFeedRecord({
      seq: 2,
      event: "recap",
      category: "matches",
      fields: { trophies: 8, games: 1, skins: 0 },
    });
    emit(line);
    emit(line); // the same seq again: a reconnect replay, not a second line
    expect(await screen.findAllByText("Session ended, 1 game, +8 trophies")).toHaveLength(1);
  });

  // The pair is two real records with two seqs; only the drawing of them collapses.
  it("draws the step mirror of an event once", async () => {
    stubFeed(() => [
      makeFeedRecord({
        ts: "2026-09-11T19:05:40",
        seq: 1,
        event: "launch_game",
        category: "other",
        fields: { method: "monkey" },
      }),
      makeFeedRecord({
        ts: "2026-09-11T19:05:40",
        seq: 2,
        event: "step",
        category: "other",
        fields: { step: "launch", label: "Brawl Stars opened", status: "ok" },
      }),
    ]);
    renderWithProviders(<Feed names={["Pie64"]} />);
    expect(await screen.findAllByText("Brawl Stars opened")).toHaveLength(1);
  });

  it("ignores a line from another instance", async () => {
    stubFeed(() => [makeFeedRecord({ seq: 1 })]);
    renderWithProviders(<Feed names={["Pie64"]} />);
    await screen.findByText("Playing");
    act(() => {
      for (const handler of [...handlers]) {
        handler({
          instance: "Pie64_1",
          session: SESSION,
          record: makeFeedRecord({ seq: 2, event: "farming", fields: { brawler: "TARA" } }),
        });
      }
    });
    await waitFor(() => {
      expect(screen.queryByText("Farming TARA")).not.toBeInTheDocument();
    });
  });

  // The app's own client, not the test one: this is the case staleTime and gcTime decide,
  // and testQueryClient's gcTime of 0 would collect a wrongly seeded entry before the
  // assertion could see it.
  it("leaves a chip nobody has opened to fetch its own history", async () => {
    const calls = stubFeed((kind) =>
      kind === "errors"
        ? [makeFeedRecord({ seq: 2, event: "crash", category: "errors", fields: { err: "boom" } })]
        : [makeFeedRecord({ seq: 1 })],
    );
    const client = createQueryClient();
    renderWithProviders(<Feed names={["Pie64"]} />, { client });
    await screen.findByText("Playing");
    emit(makeFeedRecord({ seq: 2, event: "crash", category: "errors", fields: { err: "boom" } }));
    // All has loaded, so it takes the line; Errors has not, so it is not seeded.
    expect(await screen.findByText("Crash: boom")).toBeInTheDocument();
    expect(client.getQueryData(queryKeys.feed("Pie64", "errors"))).toBeUndefined();

    await userEvent.click(screen.getByRole("radio", { name: "Errors" }));
    // What fills the chip is its own history, in one request. A seeded entry would have
    // counted as fresh and never asked, leaving the matches line on screen.
    await waitFor(() => {
      expect(screen.queryByText("Playing")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Crash: boom")).toBeInTheDocument();
    const asked = calls.filter(
      (call) => call.url.startsWith(FEED) && query(call.url).get("kind") === "errors",
    );
    expect(asked).toHaveLength(1);
    client.clear(); // the app's gcTime would leave this client's timers behind
  });

  it("announces the lines it adds and nothing else", async () => {
    stubFeed(() => [makeFeedRecord({ seq: 1 })]);
    renderWithProviders(<Feed names={["Pie64"]} />);
    await screen.findByText("Playing");
    const list = screen.getByTestId("feed-list");
    expect(list).toHaveAttribute("role", "log");
    expect(list).toHaveAttribute("aria-live", "polite");
    // Without this the reader is read the whole session again on every append.
    expect(list).toHaveAttribute("aria-relevant", "additions");
  });

  it("says in words what the tone dot says in colour, and dates each stamp", async () => {
    stubFeed(() => [
      makeFeedRecord({ seq: 1, event: "popup_close", category: "interrupts", fields: {} }),
      makeFeedRecord({ seq: 2, event: "crash", category: "errors", fields: {} }),
    ]);
    renderWithProviders(<Feed names={["Pie64"]} />);
    expect(await screen.findByText("Interrupt")).toBeInTheDocument();
    expect(screen.getByText("Error")).toBeInTheDocument();
    expect(screen.getAllByText("19:05:40")[0]).toHaveAttribute("title", "Sep 11, 19:05");
  });

  it("keeps the newest 500 lines and drops the oldest", () => {
    let feed: FeedResponse = { session: SESSION, records: [makeFeedRecord({ seq: 1 })] };
    for (let seq = 2; seq <= 520; seq += 1) {
      feed = appendRecord(feed, SESSION, makeFeedRecord({ seq }));
    }
    expect(feed.records).toHaveLength(500);
    expect(feed.records[0].seq).toBe(21);
    expect(feed.records.at(-1)?.seq).toBe(520);
  });

});

describe("Feed paging", () => {
  it("shows the newest 14 lines first, then Show older adds the next page", async () => {
    stubFeed(() =>
      Array.from({ length: 30 }, (_, i) =>
        makeFeedRecord({ seq: i + 1, ts: `2026-09-11T19:${String(10 + i).padStart(2, "0")}:00` }),
      ),
    );
    renderWithProviders(<Feed names={["Rvc64"]} />);
    await screen.findAllByText("Playing");
    const list = screen.getByTestId("feed-list");
    expect(within(list).getAllByText("Playing")).toHaveLength(FEED_PAGE);
    // Newest first: the last stamp in the file heads the list.
    expect(within(list).getAllByText(/^19:\d\d:00$/)[0]).toHaveTextContent("19:39:00");
    expect(screen.getByText("14 of 30")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show older" }));
    expect(within(list).getAllByText("Playing")).toHaveLength(28);
    expect(screen.getByText("28 of 30")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show older" }));
    expect(within(list).getAllByText("Playing")).toHaveLength(30);
    expect(screen.queryByRole("button", { name: "Show older" })).not.toBeInTheDocument();
  });

  it("grows the page instead of scrolling inside a box of its own", async () => {
    stubFeed(() => [makeFeedRecord({ seq: 1 })]);
    renderWithProviders(<Feed names={["Rvc64"]} />);
    await screen.findByText("Playing");
    expect(screen.getByTestId("feed-list").className).not.toContain("overflow-y-auto");
    expect(screen.queryByRole("switch", { name: "Follow" })).not.toBeInTheDocument();
  });
});
