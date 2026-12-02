/**
 * One instance: at /instances/:name, and at / when the farm has exactly one. There is no
 * per-instance GET on the API, so the page reads the fleet list through useInstances and
 * picks its own row out of it. That hook carries the 15 s visible poll, and App's
 * "instance" handler invalidates the same key, so the header, the session line and
 * today's numbers all follow a state change without this page holding any state of its
 * own.
 *
 * Two columns from 1100 px: the screen and the feed on the left, today's figures and the
 * plans on the right. Below that it is one column, reordered so the figures sit right
 * under the screen. Regions meet on hairlines, edge to edge.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";

import { ApiError } from "../api/client";
import {
  restartInstance,
  retryInstance,
  startInstance,
  stopInstance,
} from "../api/instances";
import { queryKeys } from "../api/queries";
import { screenshotUrl } from "../api/screens";
import { getStatsToday } from "../api/stats";
import type { InstancePayload, InstanceState } from "../api/types";
import { useInstances } from "../api/useInstances";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { ErrorBlock } from "../components/ui/ErrorBlock";
import { PanelSkeleton } from "../components/ui/PanelSkeleton";
import { StateChip } from "../components/ui/StateChip";
import { RecentList } from "../home/RecentList";
import { TodayKpis } from "../home/TodayKpis";
import { plural, signed } from "../lib/format";
import { duration } from "../lib/time";
import { failureMessage, toast } from "../lib/toast";
import { FarmPlan } from "./FarmPlan";
import { Feed } from "./Feed";
import { LiveScreen } from "./LiveScreen";
import { Schedule } from "./Schedule";

/** Stop, Restart and Retry only mean something in some states (brief section 9). */
const NOT_RUNNING: ReadonlySet<InstanceState> = new Set<InstanceState>([
  "stopped",
  "scheduled_break",
  "offline",
]);

/** A region of the page: a hairline under it, and on a phone its place in the one column. */
const REGION = "border-b border-line";

/** "This session: 34 games, +67 trophies, 1 h 17 min", summed over the instances that have
 * one. The unit is spelled out: a fresh session reads "0 games, 0, 2 min" without it. */
export function sessionLine(instances: InstancePayload[]): string {
  const live = instances.filter((inst) => inst.session !== null);
  if (live.length === 0) return "No session yet";
  let games = 0;
  let trophies = 0;
  let minutes = 0;
  for (const inst of live) {
    games += inst.games_played ?? 0;
    const start = inst.session?.start_trophies ?? null;
    const last = inst.session?.last_trophies ?? null;
    if (start !== null && last !== null) trophies += last - start;
    minutes = Math.max(minutes, inst.session?.minutes_elapsed ?? 0);
  }
  return `This session: ${plural(games, "game")}, ${signed(trophies)} trophies, ${duration(minutes)}`;
}

function Header({ inst, onDone }: { inst: InstancePayload; onDone: () => void }) {
  const client = useQueryClient();
  const [confirmRestart, setConfirmRestart] = useState(false);
  const stoppable = !NOT_RUNNING.has(inst.state);

  /** Stopping, starting and restarting all write the schedule's override, and nothing on
   * that route arrives over the event stream. The panel below asks again once the request
   * has settled either way: a refused stop may still have cleared an override on its way
   * out, so success is not the only outcome worth a refetch. */
  const settled = <T,>(call: Promise<T>): Promise<T> =>
    call.finally(() => {
      void client.invalidateQueries({ queryKey: queryKeys.schedule(inst.name) });
    });

  /** Nothing is announced until the request has settled. A rejection speaks the ApiError's
   * own detail -- the API's sentence, or the "cannot reach brawlfarm" one a dead server
   * produces -- and the success toast never fires. */
  const run = async (call: Promise<unknown>, done: () => void) => {
    try {
      await call;
    } catch (error) {
      toast(failureMessage(error));
      return;
    }
    onDone();
    done();
  };
  return (
    <header className={`flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 ${REGION}`}>
      <h1 className="text-[17px] leading-none font-semibold">{inst.name}</h1>
      <StateChip state={inst.state} />
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-muted">{sessionLine([inst])}</span>
        <Button
          variant="secondary"
          size="sm"
          disabled={!stoppable}
          disabledReason="Already stopped"
          onClick={() => {
            void run(settled(stopInstance(inst.name)), () => {
              toast(`Stopping ${inst.name} after this match`, {
                undo: async () => {
                  await settled(startInstance(inst.name));
                  onDone();
                },
              });
            });
          }}
        >
          Stop
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setConfirmRestart(true)}>
          Restart
        </Button>
        {/* The raw PNG, for a closer look or a copied URL; the live screen has its own
            Refresh and Full size controls under the frame. A button rather than a link,
            so the header is one control shape all the way across. */}
        <Button
          variant="quiet"
          size="sm"
          onClick={() => {
            window.open(screenshotUrl(inst.name), "_blank", "noopener");
          }}
        >
          Screenshot
        </Button>
        {inst.state === "offline" ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void run(retryInstance(inst.name), () => toast(`Retrying ${inst.name} now`));
            }}
          >
            Retry now
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirmRestart}
        onClose={() => setConfirmRestart(false)}
        title={`Restart ${inst.name}?`}
        body="The current match is abandoned."
        confirmLabel="Restart"
        tone="bad"
        onConfirm={() => {
          void run(settled(restartInstance(inst.name)), () =>
            toast(`Restarting ${inst.name}`, { tone: "info" }),
          );
          setConfirmRestart(false);
        }}
      />
    </header>
  );
}

export function InstanceView({ name }: { name: string }) {
  const client = useQueryClient();
  const fleet = useInstances();
  const stats = useQuery({
    queryKey: queryKeys.statsToday(name),
    queryFn: () => getStatsToday(name),
  });
  const refresh = () => {
    void client.invalidateQueries({ queryKey: queryKeys.instances() });
  };

  if (fleet.isPending) return <PanelSkeleton label={name} rows={6} />;
  if (fleet.isError) {
    return <ErrorBlock error={fleet.error} onRetry={() => void fleet.refetch()} />;
  }
  const inst = fleet.data.find((row) => row.name === name);
  if (inst === undefined) return <ErrorBlock error={new ApiError(404, "No instance by that name. Pick one from Farm.")} />;

  const summary = stats.data?.summary;
  return (
    <div className="flex flex-col">
      <Header inst={inst} onDone={refresh} />
      {/* DOM order is the desktop's two columns; on a phone the columns dissolve into
          one and `order` puts today's figures and the plan above the feed. */}
      <div className="flex flex-col min-[1100px]:grid min-[1100px]:grid-cols-[minmax(0,62fr)_minmax(0,38fr)]">
        <div className="contents min-[1100px]:flex min-[1100px]:flex-col min-[1100px]:border-r min-[1100px]:border-line">
          <div className={`order-1 ${REGION}`}>
            <LiveScreen name={inst.name} state={inst.state} phase={inst.phase} />
          </div>
          <div className="order-4 border-b border-line min-[1100px]:border-b-0">
            <Feed names={[inst.name]} />
          </div>
        </div>
        <div className="contents min-[1100px]:flex min-[1100px]:flex-col">
          <section className={`order-2 flex flex-col gap-3 p-4 ${REGION}`}>
            <h2 className="text-[13px] font-semibold">Today</h2>
            {stats.isError ? (
              <ErrorBlock error={stats.error} onRetry={() => void stats.refetch()} />
            ) : (
              <TodayKpis
                figures={{
                  games: inst.today.games,
                  trophies: inst.today.trophies,
                  avgPlacement: summary?.avg_placement ?? null,
                  hours: summary?.hours_farmed ?? 0,
                  disconnects: inst.session?.disconnect_count ?? 0,
                  series: stats.data?.series ?? [],
                }}
              />
            )}
          </section>
          <div className={`order-3 ${REGION}`}>
            <FarmPlan name={inst.name} />
          </div>
          <div className={`order-5 ${REGION}`}>
            <Schedule name={inst.name} />
          </div>
          <div className="order-6">
            <RecentList rows={stats.data?.recent ?? []} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The routed page: the name comes from the URL. */
export function Instance() {
  const { name = "" } = useParams();
  return <InstanceView name={name} />;
}
