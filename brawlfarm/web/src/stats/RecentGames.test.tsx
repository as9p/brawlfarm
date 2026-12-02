/** The last twenty games, newest first, with "Not recorded" where the API had nothing to
 * say. */
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RecentGames } from "./RecentGames";
import type { StatsGame } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";

function game(overrides: Partial<StatsGame> = {}): StatsGame {
  return {
    instance: "Pie64",
    t: "2026-09-12T22:00:00",
    brawler: "NORI",
    placement: 1,
    trophy_change: 17,
    map: "Feast or Famine",
    mode: "soloShowdown",
    ...overrides,
  };
}

describe("RecentGames", () => {
  it("is headed Recent games and shows the seven columns", () => {
    renderWithProviders(<RecentGames rows={[game()]} range="today" />);
    expect(screen.getByRole("heading", { name: "Recent games" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((n) => n.textContent)).toEqual([
      "Time",
      "Brawler",
      "Place",
      "Trophies",
      "Mode",
      "Map",
      "Instance",
    ]);
  });

  it("keeps the API's order, newest first, for twenty rows", () => {
    const rows = Array.from({ length: 20 }, (_, i) =>
      game({ t: `2026-09-12T22:${String(59 - i).padStart(2, "0")}:00`, placement: (i % 10) + 1 }),
    );
    renderWithProviders(<RecentGames rows={rows} range="today" />);
    const body = screen.getAllByRole("row").slice(1);
    expect(body).toHaveLength(20);
    expect(within(body[0]).getAllByRole("cell")[0]).toHaveTextContent("22:59");
    expect(within(body[19]).getAllByRole("cell")[0]).toHaveTextContent("22:40");
  });

  it("renders an icon beside every brawler name", () => {
    renderWithProviders(
      <RecentGames rows={[game(), game({ t: "2026-09-12T21:00:00" })]} range="today" />,
    );
    expect(screen.getAllByTestId("brawler-icon")).toHaveLength(2);
  });

  it("says Not recorded for a null mode, a null map and a null brawler", () => {
    renderWithProviders(
      <RecentGames
        rows={[game({ mode: null, map: null, brawler: null, placement: null })]}
        range="today"
      />,
    );
    const cells = screen.getAllByRole("row")[1].querySelectorAll("td");
    expect(cells[1]).toHaveTextContent("Not recorded");
    expect(cells[4]).toHaveTextContent("Not recorded");
    expect(cells[5]).toHaveTextContent("Not recorded");
    // A missing mode is muted like a missing map, not set as if it were a mode name.
    expect(cells[4].querySelector("span")).toHaveClass("text-muted");
    expect(cells[5].querySelector("span")).toHaveClass("text-muted");
    // A missing placement is the one blank cell.
    expect(cells[2].textContent).toBe("");
    expect(screen.queryByText("none")).not.toBeInTheDocument();
  });

  it("names each placement as an ordinal", () => {
    const rows = [1, 2, 3, 4, 5, 10].map((placement, i) =>
      game({ placement, t: `2026-09-12T22:0${9 - i}:00` }),
    );
    renderWithProviders(<RecentGames rows={rows} range="today" />);
    const body = screen.getAllByRole("row").slice(1);
    expect(body.map((row) => row.querySelectorAll("td")[2].textContent)).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "5th",
      "10th",
    ]);
  });

  it("names the mode the way the game does", () => {
    renderWithProviders(<RecentGames rows={[game({ mode: "trioShowdown" })]} range="today" />);
    const cells = screen.getAllByRole("row")[1].querySelectorAll("td");
    expect(cells[4]).toHaveTextContent("Trio Showdown");
  });

  it("leaves a zero trophy change unsigned and says nothing was recorded for a null", () => {
    renderWithProviders(
      <RecentGames
        rows={[game({ trophy_change: 0 }), game({ trophy_change: null, t: "2026-09-12T21:00:00" })]}
        range="today"
      />,
    );
    const rows = screen.getAllByRole("row");
    const zero = rows[1].querySelectorAll("td")[3];
    expect(zero).toHaveTextContent("0");
    expect(zero.textContent).not.toContain("+");
    expect(rows[2].querySelectorAll("td")[3]).toHaveTextContent("Not recorded");
  });

  it("signs and tints the trophy change", () => {
    renderWithProviders(
      <RecentGames
        rows={[game({ trophy_change: -3, t: "2026-09-12T21:00:00" }), game()]}
        range="today"
      />,
    );
    const values = screen.getAllByTestId("recent-trophies");
    expect(values[0]).toHaveTextContent("-3");
    expect(values[0]).toHaveClass("text-bad");
    expect(values[1]).toHaveTextContent("+17");
    expect(values[1]).toHaveClass("text-accent");
  });

  it("carries the day on a range wider than today and drops it on today", () => {
    const { unmount } = renderWithProviders(<RecentGames rows={[game()]} range="7d" />);
    const wide = within(screen.getAllByRole("row")[1]).getAllByRole("cell")[0];
    expect(wide).toHaveTextContent("Sep 12, 22:00");
    unmount();
    renderWithProviders(<RecentGames rows={[game()]} range="today" />);
    const today = within(screen.getAllByRole("row")[1]).getAllByRole("cell")[0];
    expect(today).toHaveTextContent("22:00");
    expect(today).not.toHaveTextContent("Sep");
  });

  it("overflows and scrolls rather than squeezing its seven columns", () => {
    const { container } = renderWithProviders(<RecentGames rows={[game()]} range="today" />);
    expect(container.querySelector("table")).toHaveStyle({ minWidth: "720px" });
    const cue = container.querySelector('span[aria-hidden="true"].pointer-events-none');
    expect(cue).not.toBeNull();
    expect(cue?.className).toContain("right-0");
    expect(screen.getAllByRole("columnheader")).toHaveLength(7);
  });

  it("keeps a Not recorded trophy cell on one line", () => {
    renderWithProviders(<RecentGames rows={[game({ trophy_change: null })]} range="today" />);
    const cells = screen.getAllByRole("row")[1].querySelectorAll("td");
    expect(cells[3].className).toContain("whitespace-nowrap");
  });

  it("says so when the range has no games", () => {
    renderWithProviders(<RecentGames rows={[]} range="today" />);
    expect(screen.getByText("No games in this range.")).toBeInTheDocument();
  });
});
