/** Every request the home page makes, answered: the fleet list, today's stats, each
 * instance's feed, plan, schedule and preview, and 202 for the controls. Shared by the
 * board's and the home route's tests. */
import type { InstancePayload, StatsGame } from "../api/types";
import { makePlan, makeSchedule, makeStats } from "./fixtures";
import { type FetchCall, jpegResponse, jsonResponse, stubFetch } from "./http";

/** jsdom has no EventSource and the feed subscribes the moment it mounts. What arrives on
 * that stream is App.test.tsx's and Feed.test.tsx's business, so these pages get one
 * that never speaks. */
export function silentStream(): EventSource {
  return {
    addEventListener: () => {},
    removeEventListener: () => {},
    close: () => {},
  } as unknown as EventSource;
}

/** `count` games, newest first, one a minute back from 23:59. */
export function makeRecent(count: number): StatsGame[] {
  return Array.from({ length: count }, (_, i) => ({
    instance: "Rvc64",
    t: `2026-09-12T23:${String(59 - i).padStart(2, "0")}:00`,
    brawler: "NORI",
    placement: (i % 4) + 1,
    trophy_change: i % 4 === 3 ? -4 : 6,
    map: null,
    mode: null,
  }));
}

/** `answer` speaks first: a test that needs one route to fail returns that response and
 * null for the rest. */
export function stubFarm(
  instances: InstancePayload[],
  recent: StatsGame[] = [],
  answer: (url: string) => Response | null = () => null,
): FetchCall[] {
  return stubFetch((url) => {
    const special = answer(url);
    if (special !== null) return special;
    if (url === "/api/instances") return jsonResponse({ instances });
    if (url.startsWith("/api/stats")) {
      return jsonResponse(
        makeStats({
          instances: instances.map((inst) => inst.name),
          summary: {
            games: 16,
            trophies: 74,
            trophies_per_hour: null,
            avg_placement: 3.4,
            win_rate: null,
            hours_farmed: 4,
            trophies_by_placement: [],
          },
          series: [],
          recent,
        }),
      );
    }
    if (url.endsWith("preview.jpg")) return jpegResponse();
    if (/\/feed\?/.test(url)) return jsonResponse({ session: null, records: [] });
    if (url.endsWith("/plan")) return jsonResponse(makePlan());
    if (url.endsWith("/schedule")) return jsonResponse(makeSchedule());
    return jsonResponse({ ok: true }, 202);
  }).calls;
}
