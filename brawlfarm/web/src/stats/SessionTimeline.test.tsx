/** The day strip on Stats: a fixed evening of games and sessions, drawn and measured. */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SessionTimeline, sessionTimeline } from "./SessionTimeline";
import type { ScheduleSession, StatsGame, StatsPoint } from "../api/types";

/** Five games: +8, -3, +11, +2, +6, so the session sums to +24. */
const POINTS: StatsPoint[] = [
  { t: "2026-09-12T20:40:00", cum: 8 },
  { t: "2026-09-12T21:05:00", cum: 5 },
  { t: "2026-09-12T21:30:00", cum: 16 },
  { t: "2026-09-12T21:55:00", cum: 18 },
  { t: "2026-09-12T22:20:00", cum: 24 },
];

function game(t: string, placement: number, change: number): StatsGame {
  return {
    instance: "Pie64",
    t,
    brawler: "NORI",
    placement,
    trophy_change: change,
    map: null,
    mode: "soloShowdown",
  };
}

/** Placement only for the newest three, as `recent` would carry it. */
const RECENT: StatsGame[] = [
  game("2026-09-12T22:20:00", 1, 6),
  game("2026-09-12T21:55:00", 4, 2),
  game("2026-09-12T21:30:00", 3, 11),
];

const SESSIONS: ScheduleSession[] = [
  { start: "2026-09-12T18:00:00", end: "2026-09-12T19:00:00" },
  { start: "2026-09-12T20:30:00", end: "2026-09-12T23:00:00" },
];

const NOW = "2026-09-12T22:30:00";

function draw(running: boolean, points = POINTS) {
  const geometry = sessionTimeline({ points, recent: RECENT, sessions: SESSIONS, now: NOW, running });
  render(<SessionTimeline geometry={geometry} summary="5 games this session, +24 trophies, 1 h 50 min" />);
  return geometry;
}

describe("sessionTimeline", () => {
  it("frames the running session in whole hours, not the whole day", () => {
    const g = sessionTimeline({ points: POINTS, recent: RECENT, sessions: SESSIONS, now: NOW, running: true });
    expect(g.hours.map((h) => h.hour)).toEqual([20, 21, 22, 23]);
    expect(g.hours[0]?.leftPct).toBe(0);
    expect(g.hours.at(-1)?.leftPct).toBe(100);
  });

  it("draws the session around now as the running one and leaves the earlier one out", () => {
    const g = sessionTimeline({ points: POINTS, recent: RECENT, sessions: SESSIONS, now: NOW, running: true });
    expect(g.blocks.map((b) => b.state)).toEqual(["active"]);
  });

  it("frames the window around the last game once the farm stopped", () => {
    const g = sessionTimeline({ points: POINTS, recent: RECENT, sessions: SESSIONS, now: "2026-09-12T23:40:00", running: false });
    expect(g.hours.map((h) => h.hour)).toEqual([20, 21, 22, 23]);
    expect(g.nowPct).toBeNull();
  });

  it("leaves out games from an earlier session and counts from the window", () => {
    const morning: StatsPoint[] = [
      { t: "2026-09-12T08:10:00", cum: 30 },
      { t: "2026-09-12T08:40:00", cum: 40 },
      ...POINTS.map((p) => ({ t: p.t, cum: p.cum + 40 })),
    ];
    const g = sessionTimeline({ points: morning, recent: RECENT, sessions: SESSIONS, now: NOW, running: true });
    expect(g.hours[0]?.hour).toBe(20);
    expect(g.games).toHaveLength(POINTS.length);
    expect(g.count).toBe(5);
    expect(g.total).toBe(24);
    expect(g.end?.cum).toBe(24);
  });

  it("frames unscheduled play by its own stretch and the running session's age", () => {
    const g = sessionTimeline({
      points: [
        { t: "2026-09-12T09:00:00", cum: 5 },
        { t: "2026-09-12T21:50:00", cum: 9 },
        { t: "2026-09-12T22:10:00", cum: 12 },
      ],
      recent: [],
      sessions: [],
      now: NOW,
      running: true,
      runningMinutes: 90,
    });
    expect(g.hours.map((h) => h.hour)).toEqual([21, 22, 23]);
    expect(g.games).toHaveLength(2);
    expect(g.total).toBe(7);
  });

  it("takes a placement from the newest games and leaves the older ones without", () => {
    const g = sessionTimeline({ points: POINTS, recent: RECENT, sessions: SESSIONS, now: NOW, running: true });
    expect(g.games.map((t) => t.placement)).toEqual([null, null, 3, 4, 1]);
    expect(g.games[4]?.label).toBe("22:20, place 1, +6");
    expect(g.games[1]?.label).toBe("21:05, -3");
  });
});

describe("SessionTimeline", () => {
  it("draws one tick per game", () => {
    draw(true);
    expect(screen.getAllByTestId("timeline-game")).toHaveLength(POINTS.length);
  });

  it("ends the trophy line on the session's sum", () => {
    draw(true);
    expect(screen.getByTestId("timeline-end")).toHaveTextContent("+24");
  });

  it("draws the now line while a session runs", () => {
    draw(true);
    expect(screen.getByTestId("timeline-now")).toBeInTheDocument();
  });

  it("leaves the now line out once the session is over", () => {
    draw(false);
    expect(screen.queryByTestId("timeline-now")).toBeNull();
  });

  it("keeps the axis and the bar with no games, and draws no games or line", () => {
    const g = draw(true, []);
    expect(g.path).toBe("");
    expect(screen.queryAllByTestId("timeline-game")).toHaveLength(0);
    expect(screen.queryByTestId("timeline-end")).toBeNull();
    expect(screen.getAllByTestId("timeline-block")).toHaveLength(1);
  });

  it("says the whole strip in one sentence", () => {
    draw(true);
    expect(
      screen.getByRole("img", { name: "5 games this session, +24 trophies, 1 h 50 min" }),
    ).toBeInTheDocument();
  });

  it("colours a win in the accent and a tick with no placement muted", () => {
    draw(true);
    const games = screen.getAllByTestId("timeline-game");
    expect(games[4]).toHaveAttribute("stroke", "var(--accent)");
    expect(games[0]).toHaveAttribute("stroke", "var(--muted)");
  });
});
