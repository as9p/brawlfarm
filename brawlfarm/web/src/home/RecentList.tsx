/**
 * The newest games, short enough for a column: time, brawler, place and trophies, capped
 * at a dozen rows with the whole log one link away on Stats. The API already orders them
 * newest first, so this never sorts.
 */
import { Link } from "react-router";

import type { StatsGame } from "../api/types";
import { NOT_RECORDED } from "../lib/copy";
import { signed } from "../lib/format";
import { hhmm } from "../lib/time";

export const RECENT_CAP = 12;

function trophyTone(change: number): string {
  if (change > 0) return "text-ok";
  if (change < 0) return "text-bad";
  return "text-muted";
}

export function RecentList({ rows }: { rows: StatsGame[] }) {
  return (
    <section className="flex flex-col gap-2 p-4">
      <div className="flex items-center gap-2">
        <h2 className="text-[13px] font-semibold">Recent games</h2>
        <Link to="/stats" className="ml-auto text-[12px] text-accent hover:underline">
          All in Stats
        </Link>
      </div>
      {rows.length === 0 ? (
        <p className="text-[13px] text-muted">Stats appear after the first match.</p>
      ) : (
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-[11px] text-muted">
              <th className="py-1.5 font-normal">Time</th>
              <th className="py-1.5 font-normal">Brawler</th>
              <th className="py-1.5 font-normal">Place</th>
              <th className="py-1.5 text-right font-normal">Trophies</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, RECENT_CAP).map((game, i) => (
              <tr key={`${game.instance ?? ""}-${game.t}-${i}`} className="border-t border-line">
                <td className="t-figure py-1.5 text-muted">{hhmm(game.t)}</td>
                <td className="py-1.5">{game.brawler ?? <span className="text-muted">{NOT_RECORDED}</span>}</td>
                <td className="py-1.5">
                  {game.placement === null ? null : (
                    <span
                      className={`t-figure inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] px-1 text-[11px] ${
                        game.placement === 1 ? "bg-accent text-accent-ink" : "bg-panel-2 text-text"
                      }`}
                    >
                      {game.placement}
                    </span>
                  )}
                </td>
                <td className={`t-figure py-1.5 text-right ${trophyTone(game.trophy_change ?? 0)}`}>
                  {game.trophy_change === null ? "" : signed(game.trophy_change)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
