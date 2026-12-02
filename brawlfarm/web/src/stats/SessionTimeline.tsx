/**
 * One session on one strip: an hour axis over the session, the drawn sessions as a bar
 * with the running one in the accent, a tick per match coloured by its placement, the
 * cumulative trophy line with its end figure, and a line at now while a session runs.
 *
 * Everything comes from two routes the panel already reads. Today's stats give one series
 * point per game (its time and the running trophy sum), so the marks and the line are
 * whole. Placement only arrives with the newest games in `recent`, so an older tick has no
 * placement to show and is drawn muted rather than guessed. The schedule gives the
 * session windows and the server's own now.
 *
 * Nothing is measured: x is a percentage of the plot, and the line lives in a nested svg
 * stretched to the plot with a stroke that does not stretch with it, so the strip follows
 * its width with no observer. The plot sits inside padding so the end figure and the last
 * hour label have room on the right. There is no animation, so reduced motion has nothing
 * to turn off.
 */
import type { ScheduleSession, StatsGame, StatsPoint } from "../api/types";
import { signed } from "../lib/format";
import { dayStart } from "../lib/schedule";
import { hhmm } from "../lib/time";

const HOUR_MS = 3_600_000;
/** The strip's height and the rows inside it, in px from the top. */
const HEIGHT = 116;
const BASE = HEIGHT - 30;
const LINE_TOP = 14;
const LINE_SPAN = BASE - 26 - LINE_TOP;
/** Under this many hours the axis is widened, so two games a minute apart are not a wall. */
const MIN_SPAN = 2;

export type TimelineBlock = { leftPct: number; widthPct: number; state: "past" | "active" | "future" };
export type TimelineGame = { leftPct: number; placement: number | null; label: string };
export type TimelineGeometry = {
  hours: { hour: number; leftPct: number }[];
  blocks: TimelineBlock[];
  games: TimelineGame[];
  /** The trophy line in a 1000 by 100 box, or "" with no games. */
  path: string;
  end: { leftPct: number; y: number; cum: number } | null;
  nowPct: number | null;
  /** The games in the window and the trophies they made. */
  count: number;
  total: number;
};

/** The axis step that keeps the labels apart on a desktop width. */
function stepFor(span: number): number {
  if (span <= 8) return 1;
  if (span <= 16) return 2;
  return 3;
}

/** A pause longer than this between two games ends one stretch of play and starts another. */
const GAP_H = 1;

/**
 * The hours the strip frames: the one session that matters now, not the whole day. That is
 * the scheduled window around now while the farm runs (its future part shows what is left),
 * or the window around the last game once it stopped. Play outside any window is framed by
 * its own stretch of games, back to the last pause over an hour, and while running also
 * back to when the running session began.
 */
function focus(
  gameHours: number[],
  spans: { a: number; b: number }[],
  nowH: number,
  running: boolean,
  runningMinutes: number | null,
): [number, number] | null {
  const lastGame = gameHours.at(-1);
  const anchor = running ? nowH : lastGame;
  if (anchor === undefined || !Number.isFinite(anchor)) return null;
  const around = spans.find((s) => s.a <= anchor && anchor <= s.b);
  if (around !== undefined) return [around.a, running ? Math.max(around.b, anchor) : anchor];
  let lo = anchor;
  for (let i = gameHours.length - 1; i >= 0; i -= 1) {
    const h = gameHours[i] as number;
    if (h > anchor) continue;
    if (lo - h > GAP_H) break;
    lo = h;
  }
  if (running && runningMinutes !== null) lo = Math.min(lo, nowH - runningMinutes / 60);
  return [lo, anchor];
}

/**
 * The strip's geometry, with no DOM and no clock: `now` is the server's stamp. The window
 * is the focused session (see `focus`) in whole hours inside the calendar day, at least
 * MIN_SPAN wide. Games before it belong to an earlier session and are left out, and the
 * trophy line and its end figure count from the window's start, so they are this
 * session's, not the day's.
 */
export function sessionTimeline(input: {
  points: StatsPoint[];
  recent: StatsGame[];
  sessions: ScheduleSession[];
  now: string;
  running: boolean;
  /** How long the running session has gone, for play that no scheduled window holds. */
  runningMinutes?: number | null;
}): TimelineGeometry {
  const { recent, sessions, now, running } = input;
  const base = dayStart(now);
  const hourOf = (iso: string) => (Date.parse(iso) - base) / HOUR_MS;
  const nowH = hourOf(now);
  const spans = sessions
    .map((s) => ({ a: hourOf(s.start), b: hourOf(s.end) }))
    .filter((s) => Number.isFinite(s.a) && Number.isFinite(s.b));
  const gameHours = input.points.map((p) => hourOf(p.t)).filter((h) => Number.isFinite(h));
  // Nothing to frame (an unreadable now and no games) leaves the whole day.
  const [lo, hi] = focus(gameHours, spans, nowH, running, input.runningMinutes ?? null) ?? [0, 24];
  let from = Math.max(0, Math.floor(lo));
  let to = Math.min(24, Math.ceil(hi));
  if (to - from < MIN_SPAN) {
    to = Math.min(24, from + MIN_SPAN);
    from = Math.max(0, to - MIN_SPAN);
  }
  // The server sends the points in time order, so the ones before the window come first.
  const firstIn = input.points.findIndex((p) => hourOf(p.t) >= from);
  const before = firstIn <= 0 ? 0 : (input.points[firstIn - 1]?.cum ?? 0);
  const points = (firstIn < 0 ? [] : input.points.slice(firstIn)).map((p) => ({ t: p.t, cum: p.cum - before }));
  const pct = (h: number) => ((Math.min(Math.max(h, from), to) - from) / (to - from)) * 100;

  const step = stepFor(to - from);
  const hours: TimelineGeometry["hours"] = [];
  for (let hour = from; hour <= to; hour += step) hours.push({ hour, leftPct: pct(hour) });

  const blocks: TimelineBlock[] = [];
  for (const session of sessions) {
    const a = hourOf(session.start);
    const b = hourOf(session.end);
    if (!(b > from && a < to)) continue;
    const state = b <= nowH ? "past" : a <= nowH ? "active" : "future";
    blocks.push({ leftPct: pct(a), widthPct: pct(b) - pct(a), state });
  }

  const placeAt = new Map(recent.map((game) => [game.t, game.placement]));
  const games = points.map((point, i) => {
    const delta = point.cum - (points[i - 1]?.cum ?? 0);
    const placement = placeAt.get(point.t) ?? null;
    const where = placement === null ? "" : `, place ${placement}`;
    return {
      leftPct: pct(hourOf(point.t)),
      placement,
      label: `${hhmm(point.t)}${where}, ${signed(delta)}`,
    };
  });

  let path = "";
  let end: TimelineGeometry["end"] = null;
  const last = points.at(-1);
  if (last !== undefined) {
    const sums = points.map((p) => p.cum);
    const lo = Math.min(0, ...sums);
    const hi = Math.max(1, ...sums);
    const frac = (v: number) => 1 - (v - lo) / (hi - lo);
    path = points
      .map((p, i) => `${i === 0 ? "M" : "L"}${(pct(hourOf(p.t)) * 10).toFixed(1)},${(frac(p.cum) * 100).toFixed(1)}`)
      .join("");
    end = { leftPct: pct(hourOf(last.t)), y: LINE_TOP + frac(last.cum) * LINE_SPAN, cum: last.cum };
  }

  return {
    hours,
    blocks,
    games,
    path,
    end,
    nowPct: running ? pct(nowH) : null,
    count: points.length,
    total: last?.cum ?? 0,
  };
}

/** The placement colours the mock uses: a win in the accent, the rest stepping down. */
function placementColour(placement: number | null): string {
  if (placement === null) return "var(--muted)";
  if (placement === 1) return "var(--accent)";
  if (placement === 2) return "var(--text)";
  if (placement === 3) return "var(--idle)";
  return "var(--bad)";
}

const BLOCK_FILL: Record<TimelineBlock["state"], { fill: string; opacity?: number; stroke?: string }> = {
  past: { fill: "var(--idle)", opacity: 0.4 },
  active: { fill: "var(--accent)" },
  future: { fill: "var(--panel-2)", stroke: "var(--line)" },
};

const LABEL = "fill-muted font-mono text-[10px]";

export function SessionTimeline({
  geometry,
  summary,
}: {
  geometry: TimelineGeometry;
  /** The whole strip in one sentence, for a screen reader. */
  summary: string;
}) {
  const { hours, blocks, games, path, end, nowPct } = geometry;
  const many = hours.length > 7;
  return (
    <div data-testid="session-timeline" className="pr-11 pl-2">
      <svg
        role="img"
        aria-label={summary}
        className="block w-full overflow-visible"
        height={HEIGHT}
      >
        {hours.map((h, i) => (
          <g key={h.hour}>
            <line
              x1={`${h.leftPct}%`}
              x2={`${h.leftPct}%`}
              y1={6}
              y2={BASE + 6}
              stroke="var(--line)"
              opacity={h.hour % 6 === 0 ? 1 : 0.5}
            />
            {/* On a phone every other label goes, so the times never run together. */}
            <text
              x={`${h.leftPct}%`}
              y={HEIGHT - 4}
              textAnchor={i === 0 ? "start" : "middle"}
              className={`${LABEL} ${many && i % 2 === 1 ? "max-[819px]:hidden" : ""}`}
            >
              {`${String(h.hour).padStart(2, "0")}:00`}
            </text>
          </g>
        ))}
        {blocks.map((b, i) => (
          <rect
            key={`${i}-${b.leftPct}`}
            data-testid="timeline-block"
            data-state={b.state}
            x={`${b.leftPct}%`}
            y={BASE - 2}
            width={`${b.widthPct}%`}
            height={8}
            rx={2}
            fill={BLOCK_FILL[b.state].fill}
            opacity={BLOCK_FILL[b.state].opacity}
            stroke={BLOCK_FILL[b.state].stroke}
          />
        ))}
        {path === "" ? null : (
          <svg
            x={0}
            y={LINE_TOP}
            width="100%"
            height={LINE_SPAN}
            viewBox="0 0 1000 100"
            preserveAspectRatio="none"
            overflow="visible"
          >
            <path
              d={path}
              fill="none"
              stroke="var(--ok)"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        )}
        {games.map((t, i) => (
          <line
            // Two games can share a minute, so the index keeps the keys apart.
            key={`${i}-${t.leftPct}`}
            data-testid="timeline-game"
            x1={`${t.leftPct}%`}
            x2={`${t.leftPct}%`}
            y1={BASE - 18}
            y2={BASE - 6}
            stroke={placementColour(t.placement)}
            strokeWidth={3}
          >
            <title>{t.label}</title>
          </line>
        ))}
        {end === null ? null : (
          <text
            data-testid="timeline-end"
            x={`${end.leftPct}%`}
            dx={6}
            y={end.y + 3}
            className="fill-ok font-mono text-[10px]"
          >
            {signed(end.cum)}
          </text>
        )}
        {nowPct === null ? null : (
          <line
            data-testid="timeline-now"
            x1={`${nowPct}%`}
            x2={`${nowPct}%`}
            y1={2}
            y2={BASE + 8}
            stroke="var(--text)"
            strokeWidth={2}
          />
        )}
      </svg>
    </div>
  );
}
