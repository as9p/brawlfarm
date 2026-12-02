/**
 * Today's six figures, for one instance or the whole farm. Games and trophies come from
 * the instance payload, so they agree with the board's lanes; placement and farmed time
 * come from the stats route for today, the one place games.csv is read. The two sparklines
 * are drawn from that route's series, one point per logged game.
 */
import type { StatsSeries } from "../api/types";
import { NO_GAMES_YET } from "../lib/copy";
import { num, signed } from "../lib/format";
import { hoursText } from "../lib/time";

export interface TodayFigures {
  games: number;
  trophies: number;
  avgPlacement: number | null;
  hours: number;
  disconnects: number;
  series: StatsSeries[];
}

/** Every instance's points merged into one running total, in time order. */
export function mergedSeries(series: StatsSeries[]): number[] {
  const steps = series.flatMap((s) =>
    s.points.map((p, i) => ({ t: p.t, delta: p.cum - (i === 0 ? 0 : (s.points[i - 1]?.cum ?? 0)) })),
  );
  steps.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  let total = 0;
  return steps.map((step) => (total += step.delta));
}

function Spark({ values, stroke }: { values: number[]; stroke: string }) {
  if (values.length < 2) return null;
  const lo = Math.min(...values);
  const span = Math.max(...values) - lo || 1;
  const points = values
    .map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(2)},${(22 - ((v - lo) / span) * 20).toFixed(2)}`)
    .join(" ");
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 24"
      preserveAspectRatio="none"
      className="mt-1 h-[24px] w-full"
    >
      <polyline points={points} fill="none" stroke={stroke} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function tone(n: number): string {
  if (n > 0) return "text-ok";
  if (n < 0) return "text-bad";
  return "text-text";
}

export function TodayKpis({ figures, band = false }: { figures: TodayFigures; band?: boolean }) {
  const { games, trophies, avgPlacement, hours, disconnects, series } = figures;
  const trophyLine = mergedSeries(series);
  const tiles: { label: string; value: string; className?: string; spark?: number[]; stroke?: string }[] = [
    { label: "Games today", value: num(games) },
    {
      label: "Trophies today",
      value: games === 0 ? "0" : signed(trophies),
      className: tone(trophies),
      spark: trophyLine,
      stroke: "var(--ok)",
    },
    {
      label: "Avg placement",
      value: avgPlacement === null ? NO_GAMES_YET : avgPlacement.toFixed(1),
      className: avgPlacement === null ? "font-sans text-[13px] leading-[26px] text-muted" : undefined,
    },
    { label: "Farmed", value: hoursText(hours) },
    { label: "Games per hour", value: hours > 0 ? (games / hours).toFixed(1) : "0" },
    { label: "Disconnects", value: num(disconnects) },
  ];
  return (
    <dl
      className={`grid gap-x-6 gap-y-4 ${
        band ? "grid-cols-2 min-[820px]:grid-cols-3 min-[1100px]:grid-cols-6" : "grid-cols-2 min-[600px]:grid-cols-3"
      }`}
    >
      {tiles.map((tile) => (
        <div key={tile.label} className="min-w-0">
          <dt className="text-[11px] text-muted">{tile.label}</dt>
          {/* A phrase in the figure's place is set as prose, so it does not read as data. */}
          <dd
            className={`leading-[26px] ${
              tile.className?.includes("font-sans") === true
                ? tile.className
                : `t-figure text-[20px] ${tile.className ?? "text-text"}`
            }`}
          >
            {tile.value}
          </dd>
          {tile.spark !== undefined && tile.stroke !== undefined ? (
            <Spark values={tile.spark} stroke={tile.stroke} />
          ) : null}
        </div>
      ))}
    </dl>
  );
}
