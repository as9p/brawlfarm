/**
 * The Stats screen.
 *
 * The URL is the single source of the range and the instance selection, so a reload keeps
 * the view and a link carries it. A name in ?instances= that is not configured is dropped
 * before the request goes out, which turns a stale link into a narrower selection rather
 * than a 404 from the route's own _selected. Every change is a replace, not a push, so
 * Back leaves Stats instead of walking the ranges.
 *
 * The stats query waits for GET /api/instances: dropping an unknown name needs the
 * configured list, and firing once without it and again with it would double every load.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router";

import { BrawlerTable } from "./BrawlerTable";
import { ConnectionStrip } from "./ConnectionStrip";
import { MetricsRow } from "./MetricsRow";
import { PlacementBars } from "./PlacementBars";
import { RecentGames } from "./RecentGames";
import { SessionBand } from "./SessionBand";
import { StatsToolbar } from "./StatsToolbar";
import { TrophiesByPlacement } from "./TrophiesByPlacement";
import { type StatsView, TrophyChart } from "./TrophyChart";
import { getConnection } from "../api/connection";
import { queryKeys } from "../api/queries";
import { getStats, statsCsvHref } from "../api/stats";
import type { StatsRange } from "../api/types";
import { useInstances } from "../api/useInstances";
import { Button } from "../components/ui/Button";
import { ErrorBlock } from "../components/ui/ErrorBlock";
import { toast } from "../lib/toast";

export const RANGES: readonly StatsRange[] = ["today", "7d", "30d", "all"];
export const VIEWS: readonly StatsView[] = ["chart", "table"];
const DEFAULT_RANGE: StatsRange = "7d";
const DEFAULT_VIEW: StatsView = "chart";
/** The server caches its answer for five minutes, so asking again inside that window only
 * costs a round trip to be told the same thing. */
const CONNECTION_STALE_MS = 300_000;

/** An absent or unparsable range is 7 days: Today is empty every morning until the first
 * match, and an empty page is a worse first impression than a slightly wider one. */
export function parseRange(raw: string | null): StatsRange {
  return RANGES.includes((raw ?? "") as StatsRange) ? (raw as StatsRange) : DEFAULT_RANGE;
}

/** An absent or unparsable view is the chart: it is what the page is for, and the table
 * is the second look at the same numbers. */
export function parseView(raw: string | null): StatsView {
  return VIEWS.includes((raw ?? "") as StatsView) ? (raw as StatsView) : DEFAULT_VIEW;
}

/** A region of the page: a hairline under it, edge to edge. */
const REGION = "border-b border-line";

/** The KPI band's six cells at the height a figure and its label take, then the body, so
 * the page does not jump when the numbers land. */
function Skeleton() {
  return (
    <div data-testid="stats-skeleton" className="flex flex-col">
      <div className={`grid grid-cols-2 gap-3 px-4 py-3 min-[600px]:grid-cols-3 min-[1024px]:grid-cols-6 ${REGION}`}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} data-block="" className="h-[40px] rounded-[4px] bg-panel-2" />
        ))}
      </div>
      <div className="px-4 py-3">
        <div data-block="" className="h-[180px] rounded-[4px] bg-panel-2" />
      </div>
    </div>
  );
}

export function Stats() {
  const [params, setParams] = useSearchParams();
  const instancesQuery = useInstances();
  const configured = (instancesQuery.data ?? []).map((inst) => inst.name);

  const range = parseRange(params.get("range"));
  const view = parseView(params.get("view"));
  const asked = (params.get("instances") ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const narrowed = configured.filter((name) => asked.includes(name));
  const dropped = asked.filter((name) => !configured.includes(name));
  const droppedNames = dropped.join(", ");
  const droppedMessage =
    dropped.length === 1
      ? `${droppedNames} is no longer configured`
      : `${droppedNames} are no longer configured`;
  const selected = narrowed.length === 0 ? configured : narrowed;
  // Empty means "every configured instance", which is the API's own default, so a full
  // selection and no selection share one URL and one cache entry.
  const scope = selected.length === configured.length ? [] : selected;

  // A stale link is narrowed quietly in the request, so the dropped names are said out
  // loud once. Only after the list has arrived: a pending list drops every asked name.
  // The ref keys the telling on the dropped names, so a re-render says nothing again.
  const told = useRef("");
  useEffect(() => {
    if (!instancesQuery.isSuccess || droppedNames === "") return;
    if (told.current === droppedNames) return;
    told.current = droppedNames;
    toast(droppedMessage, { tone: "info" });
  }, [droppedMessage, droppedNames, instancesQuery.isSuccess]);

  const stats = useQuery({
    queryKey: queryKeys.stats(range, scope),
    queryFn: () => getStats(range, scope),
    enabled: instancesQuery.isSuccess,
  });
  // A narrowed view that came back empty asks once for all time, so a farm that has never
  // played says so instead of offering a wider range that is just as empty. The default
  // range is 7 days, so a fresh install lands here on its first visit.
  const isNarrowView = range !== "all" || scope.length > 0;
  const allTime = useQuery({
    queryKey: queryKeys.stats("all", []),
    queryFn: () => getStats("all", []),
    enabled: isNarrowView && stats.data?.summary.games === 0,
  });
  const neverPlayed = isNarrowView ? allTime.data?.summary.games === 0 : true;
  const waitingOnAllTime =
    stats.data?.summary.games === 0 &&
    isNarrowView &&
    allTime.data === undefined &&
    !allTime.isError;
  const connection = useQuery({
    queryKey: queryKeys.connection(),
    queryFn: getConnection,
    staleTime: CONNECTION_STALE_MS,
    refetchOnWindowFocus: false,
  });

  const write = (next: { range?: StatsRange; instances?: string[]; view?: StatsView }) => {
    const params2 = new URLSearchParams();
    const wantRange = next.range ?? range;
    const wantInstances = next.instances ?? selected;
    const wantView = next.view ?? view;
    if (wantRange !== DEFAULT_RANGE) params2.set("range", wantRange);
    if (wantInstances.length !== configured.length) {
      params2.set("instances", wantInstances.join(","));
    }
    if (wantView !== DEFAULT_VIEW) params2.set("view", wantView);
    setParams(params2, { replace: true });
  };

  const instanceWithoutTag =
    (instancesQuery.data ?? []).find(
      (inst) => selected.includes(inst.name) && inst.player_tag.trim() === "",
    )?.name ?? null;

  const toolbar = (
    <StatsToolbar
      range={range}
      instances={configured}
      selected={selected}
      onRange={(next) => write({ range: next })}
      onInstances={(next) => write({ instances: next })}
      csvHref={statsCsvHref(range, scope)}
    />
  );
  const strip = (
    <ConnectionStrip
      status={connection.data?.status ?? "ok"}
      instanceWithoutTag={instanceWithoutTag}
    />
  );

  // Without the instance list there is nothing to pick and nothing to scope, so the
  // toolbar stays out of this one and the skeleton is left to the pending state alone:
  // a failed list would otherwise sit on the skeleton forever.
  const header = (
    <header className={`flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 ${REGION}`}>
      <h1 className="text-[17px] leading-none font-semibold">Stats</h1>
      {/* A row of its own on a phone: beside the title it wraps into a column the title
          would then centre against. */}
      {instancesQuery.isError ? null : (
        <div className="min-w-0 flex-1 max-[819px]:basis-full">{toolbar}</div>
      )}
    </header>
  );

  if (instancesQuery.isError) {
    return (
      <section className="flex flex-col">
        {header}
        <div className="p-4">
          <ErrorBlock
            error={instancesQuery.error}
            onRetry={() => void instancesQuery.refetch()}
          />
        </div>
      </section>
    );
  }

  if (stats.isError) {
    return (
      <section className="flex flex-col">
        {header}
        <div className="p-4">
          <ErrorBlock error={stats.error} onRetry={() => void stats.refetch()} />
        </div>
      </section>
    );
  }

  const selectedInstances = (instancesQuery.data ?? []).filter((inst) =>
    selected.includes(inst.name),
  );

  return (
    <section className="flex flex-col">
      {header}
      {/* Above the empty state on purpose: a missing token explains the empty page. The
          wrapper collapses when the strip has nothing to say. */}
      <div className="px-4 pt-3 empty:hidden">{strip}</div>
      {stats.data === undefined || waitingOnAllTime ? (
        <Skeleton />
      ) : stats.data.summary.games === 0 && !neverPlayed ? (
        // A narrowed view that came back empty says so and offers the widest one, rather
        // than claiming the farm has never played.
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px] text-muted">
          <p>No games in this range.</p>
          <Button size="sm" onClick={() => write({ range: "all", instances: configured })}>
            Show all time
          </Button>
        </div>
      ) : stats.data.summary.games === 0 ? (
        <p className="px-4 py-3 text-[13px] text-muted">Stats appear after the first match.</p>
      ) : (
        <>
          <div data-testid="metrics-row" className={`px-4 py-3 ${REGION}`}>
            <MetricsRow summary={stats.data.summary} placements={stats.data.placements} />
          </div>
          <div className={REGION}>
            <SessionBand instances={selectedInstances} />
          </div>
          {/* Two columns from 820 px, the right one as wide as the mock's 380 px. Below
              that both columns dissolve (contents) into one, and the order classes put
              placement and trophies by placement between the chart and the brawlers.
              min-w-0 on both columns: a grid item's minimum is its content's width, so the
              brawler table would otherwise widen the column past a phone screen instead of
              scrolling inside its own overflow wrapper. */}
          <div
            data-testid="stats-body"
            className="flex flex-col min-[820px]:grid min-[820px]:grid-cols-[minmax(0,1fr)_380px]"
          >
            <div
              data-testid="stats-left"
              className="flex min-w-0 flex-col max-[819px]:contents min-[820px]:border-r min-[820px]:border-line"
            >
              <div className={`order-1 min-w-0 ${REGION}`}>
                <TrophyChart
                  series={stats.data.series}
                  instances={selected}
                  range={range}
                  view={view}
                  onView={(next) => write({ view: next })}
                />
              </div>
              <section
                className={`order-4 flex min-w-0 flex-col gap-2 px-4 py-3 ${REGION} min-[820px]:border-b-0`}
              >
                <h2 className="text-[13px] font-semibold">Brawlers</h2>
                <BrawlerTable rows={stats.data.brawlers} />
              </section>
            </div>
            <div data-testid="stats-right" className="flex min-w-0 flex-col max-[819px]:contents">
              <div className={`order-2 min-w-0 ${REGION}`}>
                <PlacementBars rows={stats.data.placements} />
              </div>
              <div className={`order-3 min-w-0 ${REGION}`}>
                <TrophiesByPlacement rows={stats.data.summary.trophies_by_placement} />
              </div>
              <div className="order-5 min-w-0">
                <RecentGames rows={stats.data.recent} range={range} />
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
