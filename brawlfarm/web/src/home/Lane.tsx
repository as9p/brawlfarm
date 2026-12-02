/**
 * One instance on the board: thumbnail, name and status, today's two counts, the current
 * brawler's climb to its goal, today's schedule, and the controls.
 *
 * The whole row opens the instance, so the most likely click needs no aim; a click that
 * lands on a button or a link is left to that control. The name is also a real link, so
 * the keyboard and a middle click reach the same page.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";

import { restartInstance, startInstance, stopInstance } from "../api/instances";
import { getPlan } from "../api/plans";
import { queryKeys } from "../api/queries";
import { getSchedule } from "../api/schedule";
import type { InstancePayload } from "../api/types";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { StateChip } from "../components/ui/StateChip";
import { Thumb } from "../components/ui/Thumb";
import { breakCaption } from "../fleet/InstanceCard";
import { useVisiblePolling } from "../live/useVisiblePolling";
import { NO_BRAWLER_YET, NOT_SET } from "../lib/copy";
import { num, signed } from "../lib/format";
import { timeline } from "../lib/schedule";
import { STOPPABLE_STATES, phaseLabel } from "../lib/states";
import { age } from "../lib/time";
import { failureMessage, toast } from "../lib/toast";

const THUMB_MS = 5000;
const AGE_TICK_MS = 1000;

/** What the instance is doing, in one line under its name. */
function statusLine(inst: InstancePayload, frameAge: string | null): string {
  if (inst.state === "scheduled_break") return breakCaption(inst.until);
  if (inst.state === "offline") return inst.note === "" ? NOT_SET : inst.note;
  if (inst.state === "stopped") return "Stopped";
  return [phaseLabel(inst.phase), frameAge === null ? "" : `frame ${frameAge}`]
    .filter((part) => part !== "")
    .join(", ");
}

function DayBar({ name }: { name: string }) {
  const { data } = useQuery({ queryKey: queryKeys.schedule(name), queryFn: () => getSchedule(name) });
  const bar = data === undefined ? null : timeline(data, data.now);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-muted">Today</span>
      <div
        role="img"
        aria-label={bar?.description ?? "No schedule yet"}
        className="relative h-[14px] w-full overflow-hidden rounded-[3px] bg-panel-2"
      >
        {bar?.blocks.map((block) => (
          <span
            key={`${block.leftPct}-${block.widthPct}`}
            className={`absolute top-0 h-full ${block.state === "past" ? "bg-accent/40" : "bg-accent"}`}
            style={{ left: `${block.leftPct}%`, width: `${block.widthPct}%` }}
          />
        ))}
      </div>
      <div className="flex justify-between text-[10px] tabular-nums text-muted" aria-hidden="true">
        {[0, 6, 12, 18, 24].map((hour) => (
          <span key={hour}>{hour}</span>
        ))}
      </div>
    </div>
  );
}

function Climb({ name }: { name: string }) {
  const { data } = useQuery({ queryKey: queryKeys.plan(name), queryFn: () => getPlan(name) });
  const current = data?.current;
  const brawler = current?.brawler ?? null;
  const trophies = current?.trophies ?? null;
  const goal = current?.goal ?? 0;
  const pct = trophies === null || goal <= 0 ? 0 : Math.min(100, Math.round((trophies / goal) * 100));
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-[13px]">
          {brawler ?? <span className="text-muted">{NO_BRAWLER_YET}</span>}
        </span>
        {trophies === null ? null : (
          <span className="t-figure text-[12px] text-muted">
            {num(trophies)} / {num(goal)}
          </span>
        )}
      </div>
      <div className="h-[3px] w-full rounded-full bg-panel-2">
        <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function Lane({ inst }: { inst: InstancePayload }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const refreshMs = useVisiblePolling(THUMB_MS);
  const [confirming, setConfirming] = useState(false);
  const [frameAt, setFrameAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (frameAt === null) return;
    const tick = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(tick);
  }, [frameAt]);

  const refresh = () => {
    void client.invalidateQueries({ queryKey: queryKeys.instances() });
  };

  /** Stop, Start and Restart all write the schedule's override, which no event carries,
   * so the lane's day bar asks again once the request has settled either way. */
  const settled = <T,>(call: Promise<T>): Promise<T> =>
    call.finally(() => {
      void client.invalidateQueries({ queryKey: queryKeys.schedule(inst.name) });
    });

  const act = (run: () => Promise<void>) => {
    void run().catch((failure: unknown) => {
      toast(failureMessage(failure));
    });
  };

  const onStop = () =>
    act(async () => {
      await settled(stopInstance(inst.name));
      refresh();
      toast(`Stopping ${inst.name} after this match`, {
        undo: async () => {
          await settled(startInstance(inst.name));
          refresh();
        },
      });
    });

  const onStart = () =>
    act(async () => {
      await settled(startInstance(inst.name));
      refresh();
      toast(`Starting ${inst.name}`);
    });

  const onRestart = () =>
    act(async () => {
      await settled(restartInstance(inst.name));
      refresh();
      toast(`Restarting ${inst.name}`);
    });

  const href = `/instances/${encodeURIComponent(inst.name)}`;
  const running = STOPPABLE_STATES.has(inst.state);
  const status = statusLine(inst, frameAt === null ? null : age(frameAt, now));

  return (
    <article
      data-testid={`lane-${inst.name}`}
      onClick={(event) => {
        // React bubbles a click in the portalled restart dialog through this row too, so
        // only a click that is really inside the row's own DOM counts.
        const target = event.target as Element;
        if (!event.currentTarget.contains(target)) return;
        if (target.closest("button, a") !== null) return;
        void navigate(href);
      }}
      className="grid cursor-pointer grid-cols-[128px_minmax(0,1fr)] items-center gap-x-4 gap-y-3 border-b border-line px-4 py-3 transition-colors duration-150 hover:bg-panel min-[1100px]:grid-cols-[128px_minmax(0,1.4fr)_minmax(0,0.6fr)_minmax(0,0.6fr)_minmax(0,1.3fr)_minmax(0,1.3fr)_auto]"
    >
      <div className="w-[128px]">
        {/* A thumbnail is only worth a capture while the instance plays; otherwise the
            box says in a few words why there is nothing to see. */}
        {running ? (
          <Thumb name={inst.name} refreshMs={refreshMs} onFrame={setFrameAt} bare />
        ) : (
          <div className="flex aspect-video items-center justify-center bg-panel-2 p-2 text-center text-[11px] text-muted">
            <span className="line-clamp-3">{inst.state === "offline" ? "Offline" : status}</span>
          </div>
        )}
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={href} className="text-[15px] font-semibold hover:underline">
            {inst.name}
          </Link>
          <StateChip state={inst.state} />
        </div>
        <p className="mt-1 truncate text-[12px] text-muted">{status}</p>
      </div>
      {/* On a phone the two counts share one row: games under the thumbnail, trophies
          under the name. */}
      <div className="max-[1099px]:col-start-1">
        <div className="text-[11px] text-muted">Games today</div>
        <div className="t-figure text-[20px] leading-[26px]">{num(inst.today.games)}</div>
      </div>
      <div className="max-[1099px]:col-start-2">
        <div className="text-[11px] text-muted">Trophies today</div>
        <div
          className={`t-figure text-[20px] leading-[26px] ${
            inst.today.trophies > 0 ? "text-ok" : inst.today.trophies < 0 ? "text-bad" : "text-text"
          }`}
        >
          {inst.today.games === 0 ? "0" : signed(inst.today.trophies)}
        </div>
      </div>
      <div className="max-[1099px]:col-span-2">
        <Climb name={inst.name} />
      </div>
      <div className="max-[1099px]:col-span-2">
        <DayBar name={inst.name} />
      </div>
      <div className="flex justify-end gap-2 max-[1099px]:col-span-2">
        {running ? (
          <>
            <Button variant="quiet" size="sm" onClick={onStop}>
              Stop
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setConfirming(true)}>
              Restart
            </Button>
          </>
        ) : (
          <Button variant="secondary" size="sm" onClick={onStart}>
            Start
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Restart ${inst.name}?`}
        body="The current match is abandoned."
        confirmLabel="Restart"
        tone="bad"
        onConfirm={() => {
          onRestart();
          setConfirming(false);
        }}
      />
    </article>
  );
}
