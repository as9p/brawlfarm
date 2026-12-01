/**
 * Six figures on one line: the value at 18 px and its label at 11 px muted under it,
 * separated by a 1 px rule. No tiles, no big numbers, no sparkline. The row is the
 * summary, so it is the one thing on the page that is always readable at a glance.
 *
 * Nothing here truncates. Below 1024 px the six cells sit in an even grid instead, two
 * columns on a phone and three up to 1024, so every row starts flush left with no rule in
 * front of it and a long value such as "1 h 30 min" keeps its cell's padding. A cell still
 * keeps a floor of 104 px, so it never reads as "37...".
 *
 * Two placeholders stand in for numbers that would be a lie: "After 30 min" while the
 * range is too short for a rate to mean anything, and "Not yet" when there is nothing at
 * all to average. The two placement figures go muted while fewer than ten games have a
 * placement, since an average over a handful of finishes is noise dressed as a figure.
 *
 * No value breaks between its number and its unit: "1 h 51 min" over two lines reads as two
 * figures. That is whitespace-nowrap here rather than a non-breaking space in hoursText,
 * which other screens share.
 */
import type { StatsPlacement, StatsSummary } from "../api/types";
import { NOT_YET } from "../lib/copy";
import { num, signed } from "../lib/format";
import { hoursText } from "../lib/time";

export interface MetricsRowProps {
  summary: StatsSummary;
  /** The placement counts; their sum is the number of placed games. */
  placements: StatsPlacement[];
}

const TOO_SHORT = "After 30 min";

/** Under this many placed games the placement figures read muted. */
const FEW_PLACED = 10;

function trophyTone(trophies: number): string {
  if (trophies > 0) return "text-accent";
  if (trophies < 0) return "text-bad";
  return "text-muted";
}

function rateText(summary: StatsSummary): string {
  if (summary.trophies_per_hour !== null) return num(summary.trophies_per_hour);
  return summary.games > 0 ? TOO_SHORT : NOT_YET;
}

function winRateText(winRate: number | null): string {
  return winRate === null ? NOT_YET : `${Math.round(winRate)}%`;
}

function Figure({
  label,
  value,
  tone,
  note,
}: {
  label: string;
  value: string;
  tone?: string;
  note?: string;
}) {
  return (
    <div
      data-testid={`metric-${label}`}
      className="flex min-w-[104px] flex-1 flex-col gap-0.5 border-l border-line px-3 first:border-l-0 first:pl-0 max-[599px]:odd:border-l-0 max-[599px]:odd:pl-0 min-[600px]:max-[1023px]:nth-[3n+1]:border-l-0 min-[600px]:max-[1023px]:nth-[3n+1]:pl-0"
    >
      <span
        data-testid="metric-value"
        className={`t-figure whitespace-nowrap text-[18px] ${tone ?? "text-text"}`}
      >
        {value}
      </span>
      <span className="flex flex-wrap items-baseline gap-x-1">
        <span data-label="" className="text-[11px] text-muted">
          {label}
        </span>
        {note && (
          <span data-note="" className="text-[10px] text-muted">
            {note}
          </span>
        )}
      </span>
    </div>
  );
}

export function MetricsRow({ summary, placements }: MetricsRowProps) {
  const placed = placements.reduce((sum, row) => sum + row.games, 0);
  const placedTone = placed < FEW_PLACED ? "text-muted" : undefined;
  return (
    <div className="grid grid-cols-2 items-start gap-y-2 rounded-[10px] border border-line bg-panel px-3 py-2 min-[600px]:grid-cols-3 min-[1024px]:flex min-[1024px]:flex-wrap min-[1024px]:gap-y-0">
      <Figure label="Games" value={num(summary.games)} />
      <Figure
        label="Trophies"
        value={signed(summary.trophies)}
        tone={trophyTone(summary.trophies)}
      />
      <Figure label="Trophies per hour" value={rateText(summary)} />
      <Figure
        label="Average placement"
        value={summary.avg_placement === null ? NOT_YET : summary.avg_placement.toFixed(1)}
        tone={placedTone}
      />
      <Figure
        label="Win rate"
        note="first place"
        value={winRateText(summary.win_rate)}
        tone={placedTone}
      />
      <Figure label="Time farmed" value={hoursText(summary.hours_farmed)} />
    </div>
  );
}
