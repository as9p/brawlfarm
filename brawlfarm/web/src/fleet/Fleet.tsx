/**
 * The board: home once the farm has two or more instances (home/Home.tsx sends a farm of
 * one straight to its instance view).
 *
 * The list comes from useInstances, which carries the 15 s visible poll: `session` and
 * `today` only exist on GET /api/instances, and the instance events carry the
 * supervisor's view alone, so without the poll a lane's numbers would freeze between
 * route changes. Placement, farmed time, the sparkline and the recent games come from
 * GET /api/stats for today across every instance.
 *
 * Regions meet on hairlines, edge to edge: the header, the farm's figures, one lane per
 * instance, then the merged feed beside the recent games.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";

import { queryKeys } from "../api/queries";
import { getStatsToday } from "../api/stats";
import { useInstances } from "../api/useInstances";
import { buttonClass } from "../components/ui/Button";
import { ErrorBlock } from "../components/ui/ErrorBlock";
import { Lane } from "../home/Lane";
import { RecentList } from "../home/RecentList";
import { TodayKpis } from "../home/TodayKpis";
import { Feed } from "../instance/Feed";
import { sessionLine } from "../instance/Instance";
import { NO_INSTANCES_YET } from "../lib/copy";
import { FleetActions } from "./FleetActions";
import { plural } from "../lib/format";

/** A lane's shape before the first list arrives, so the page does not jump when the real
 * lanes land. aria-hidden because there is nothing to read here yet, and the lanes that
 * arrive are what a screen reader should announce. */
function SkeletonLane() {
  return (
    <div
      data-testid="fleet-skeleton-card"
      aria-hidden="true"
      className="flex animate-pulse items-center gap-4 border-b border-line px-4 py-3"
    >
      <div data-block="" className="aspect-video w-[128px] rounded-[6px] bg-panel-2" />
      <div data-block="" className="h-[18px] w-[120px] rounded-[4px] bg-panel-2" />
      <div data-block="" className="h-[32px] flex-1 rounded-[4px] bg-panel-2" />
    </div>
  );
}

export function Fleet() {
  const { data: instances, error, refetch } = useInstances();
  const stats = useQuery({
    queryKey: queryKeys.statsToday(),
    queryFn: () => getStatsToday(),
  });

  if (error !== null) {
    return (
      <div className="p-4">
        <ErrorBlock
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      </div>
    );
  }

  if (instances !== undefined && instances.length === 0) {
    return (
      <section className="max-w-[560px] p-4">
        <h1 className="text-[28px] font-semibold tracking-tight">{NO_INSTANCES_YET}</h1>
        <p className="mt-2 text-[13px] text-muted">
          Open setup to find your BlueStacks instances.
        </p>
        <div className="mt-4">
          {/* A link, not a Button with a navigate: it goes somewhere, so it should open in
              a new tab on a middle click like every other link does. */}
          <Link to="/setup" className={buttonClass("primary", "md")}>
            Open setup
          </Link>
        </div>
      </section>
    );
  }

  // Nothing numeric before the first response: an empty fleet and a fleet that has not
  // arrived yet look identical here, and "0 instances" would be a claim about a list the
  // panel has not seen.
  const loading = instances === undefined;
  const fleet = instances ?? [];
  const summary = stats.data?.summary;

  return (
    <section className="flex flex-col">
      <header className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2">
        <h1 className="text-[17px] leading-none font-semibold">Farm</h1>
        <span className="rounded-chip bg-panel-2 px-2 py-0.5 text-[12px] text-muted">
          {loading ? "Loading fleet" : plural(fleet.length, "instance")}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {loading ? null : <span className="text-[13px] text-muted">{sessionLine(fleet)}</span>}
          {/* A farm of one never reaches the board, so the pair always means more than a
              lane's own Stop and Start. */}
          {loading ? null : <FleetActions fleet={fleet} />}
          <Link to="/settings/instances" className={buttonClass("secondary", "sm")}>
            Add instance
          </Link>
        </div>
      </header>

      {loading ? null : (
        <div className="border-b border-line p-4">
          <h2 className="sr-only">Today</h2>
          {stats.isError ? (
            <ErrorBlock error={stats.error} onRetry={() => void stats.refetch()} />
          ) : (
            <TodayKpis
              band
              figures={{
                games: fleet.reduce((total, inst) => total + inst.today.games, 0),
                trophies: fleet.reduce((total, inst) => total + inst.today.trophies, 0),
                avgPlacement: summary?.avg_placement ?? null,
                hours: summary?.hours_farmed ?? 0,
                disconnects: fleet.reduce(
                  (total, inst) => total + (inst.session?.disconnect_count ?? 0),
                  0,
                ),
                series: stats.data?.series ?? [],
              }}
            />
          )}
        </div>
      )}

      <div>
        {loading
          ? [0, 1, 2].map((i) => <SkeletonLane key={i} />)
          : fleet.map((inst) => <Lane key={inst.name} inst={inst} />)}
      </div>

      {loading ? null : (
        <div className="grid grid-cols-1 min-[1100px]:grid-cols-[minmax(0,62fr)_minmax(0,38fr)]">
          <div className="border-b border-line min-[1100px]:border-r min-[1100px]:border-b-0">
            <Feed names={fleet.map((inst) => inst.name)} title="Feed, all instances" />
          </div>
          <RecentList rows={stats.data?.recent ?? []} />
        </div>
      )}
    </section>
  );
}
