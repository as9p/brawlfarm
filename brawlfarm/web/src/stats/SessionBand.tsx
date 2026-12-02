/**
 * Today's session on Stats: the session timeline for each selected instance that played
 * today or is in a session now, under a heading that sums the live sessions. With two or
 * more rows each one is named; a single row needs no name, the filter chip already says it.
 *
 * Each instance costs two reads the panel already makes elsewhere, under the same keys:
 * today's stats (the per-game points and the newest placements) and its schedule (the
 * session windows and the server's now). A schedule that fails leaves the bar out and
 * keeps the rest; today's stats failing is the band's own error, with a retry.
 *
 * The six session figures stay off the band: they do not fit one row beside the strip at
 * every width, and the KPI band above already carries the range's figures.
 */
import { useQueries } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { SessionTimeline, sessionTimeline, type TimelineGeometry } from "./SessionTimeline";
import { queryKeys } from "../api/queries";
import { getSchedule } from "../api/schedule";
import { getStatsToday } from "../api/stats";
import type { InstancePayload } from "../api/types";
import { ErrorBlock } from "../components/ui/ErrorBlock";
import { sessionLine } from "../instance/Instance";
import { plural, signed } from "../lib/format";
import { duration } from "../lib/time";

export const NO_SESSION = "No session today.";

/** The strip in one sentence: the running session's figures, else the framed session's. */
export function timelineSummary(inst: InstancePayload, geometry: TimelineGeometry): string {
  const session = inst.session;
  if (session !== null) {
    const start = session.start_trophies;
    const last = session.last_trophies;
    const trophies = start === null || last === null ? 0 : last - start;
    return `${plural(inst.games_played ?? 0, "game")} this session, ${signed(trophies)} trophies, ${duration(session.minutes_elapsed ?? 0)}`;
  }
  return `${plural(geometry.count, "game")} last session, ${signed(geometry.total)} trophies`;
}

export function SessionBand({ instances }: { instances: InstancePayload[] }) {
  const today = useQueries({
    queries: instances.map((inst) => ({
      queryKey: queryKeys.statsToday(inst.name),
      queryFn: () => getStatsToday(inst.name),
    })),
  });
  const schedules = useQueries({
    queries: instances.map((inst) => ({
      queryKey: queryKeys.schedule(inst.name),
      queryFn: () => getSchedule(inst.name),
    })),
  });
  const live = instances.some((inst) => inst.session !== null);
  const failed = today.find((query) => query.isError);
  const pending = today.some((query) => query.isPending);

  const rows = instances.flatMap((inst, i) => {
    const stats = today[i]?.data;
    const points = stats?.series.find((s) => s.instance === inst.name)?.points ?? [];
    if (points.length === 0 && inst.session === null) return [];
    const schedule = schedules[i]?.data;
    const geometry = sessionTimeline({
      points,
      recent: (stats?.recent ?? []).filter((g) => g.instance === null || g.instance === inst.name),
      sessions: schedule?.sessions ?? [],
      now: schedule?.now ?? new Date().toISOString(),
      running: inst.session !== null,
      runningMinutes: inst.session?.minutes_elapsed ?? null,
    });
    return [{ inst, geometry, summary: timelineSummary(inst, geometry) }];
  });

  let body: ReactNode;
  if (failed !== undefined) {
    body = <ErrorBlock error={failed.error} onRetry={() => void failed.refetch()} />;
  } else if (pending) {
    // The strip's own height, so the page does not jump when it lands.
    body = <div data-block="" className="h-[116px] rounded-[4px] bg-panel-2" />;
  } else if (rows.length === 0) {
    body = <p className="text-[13px] text-muted">{NO_SESSION}</p>;
  } else {
    body = rows.map(({ inst, geometry, summary }) => (
      <div key={inst.name} data-instance={inst.name} className="flex min-w-0 flex-col gap-1">
        {rows.length > 1 ? (
          <h3 className="t-name text-[12px] text-muted">{inst.name}</h3>
        ) : null}
        <SessionTimeline geometry={geometry} summary={summary} />
      </div>
    ));
  }

  return (
    <section data-testid="session-band" className="flex flex-col gap-3 px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-[13px] font-semibold">Today’s session</h2>
        {live ? (
          <span className="ml-auto text-[12px] text-muted">{sessionLine(instances)}</span>
        ) : null}
      </div>
      {body}
    </section>
  );
}
