/** The home page's activity feed: three filters, newest first, a page of lines at a time,
 * and the live appends that keep the list moving between the once-per-filter loads. */
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { getFeed } from "../api/feed";
import { queryKeys } from "../api/queries";
import type { FeedEvent, FeedKind, FeedRecord, FeedResponse } from "../api/types";
import { Button } from "../components/ui/Button";
import { ErrorBlock } from "../components/ui/ErrorBlock";
import { PanelSkeleton } from "../components/ui/PanelSkeleton";
import { Segmented } from "../components/ui/Segmented";
import { withDays } from "../lib/feedDays";
import { collapseMirrors } from "../lib/feedMirrors";
import { feedText } from "../lib/feedText";
import { dateTime } from "../lib/format";
import { TONE_DOT, type Tone } from "../lib/states";
import { hhmmss } from "../lib/time";
import { subscribe } from "../live/useEvents";

/** Interrupts still land under All; they no longer get a filter of their own. */
const KINDS: { value: FeedKind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "matches", label: "Matches" },
  { value: "errors", label: "Errors" },
];

const EMPTY: Record<FeedKind, string> = {
  all: "No lines yet. The feed fills as the instance plays.",
  matches: "No matches this session.",
  interrupts: "No interrupts this session.",
  errors: "No errors this session.",
};

const INITIAL_LIMIT = 200;
/** Lines shown at first and added by each Show older. The list grows the page rather than
 * scrolling inside a box of its own, so it starts short. */
export const FEED_PAGE = 14;
/** A long session writes thousands of lines; the reader scrolls back a screen or two, not
 * a whole afternoon, so the list keeps the newest 500 and lets the rest go. */
const MAX_RECORDS = 500;

/** The word a tone says out loud. A dot is a colour and nothing else to a reader who
 * cannot see it, so the two tones that mean something went wrong name themselves. */
const TONE_WORD: Partial<Record<Tone, string>> = {
  warn: "Interrupt",
  bad: "Error",
};

/** A line's identity: its 1-based seq inside the session file that produced it. */
export function feedKey(session: string | null, record: FeedRecord): string {
  return `${session ?? ""}:${record.seq}`;
}

/**
 * Append one live record. A seq already in the list is dropped, so an SSE replay after a
 * reconnect cannot double a match; a different session filename means the worker rolled
 * the file, so the list starts again from that line. The list is capped at MAX_RECORDS,
 * oldest dropped first.
 */
export function appendRecord(
  prev: FeedResponse | undefined,
  session: string | null,
  record: FeedRecord,
): FeedResponse {
  if (prev === undefined || prev.session !== session) return { session, records: [record] };
  const seen = new Set(prev.records.map((r) => feedKey(session, r)));
  if (seen.has(feedKey(session, record))) return prev;
  return { session, records: [...prev.records, record].slice(-MAX_RECORDS) };
}

/** One drawn line and the instance it came from. */
type Row = FeedRecord & { instance: string; session: string | null };

export interface FeedProps {
  /** One name for an instance's own feed, every name for the board's. */
  names: string[];
  title?: string;
}

/**
 * This session's narration, for one instance or several. History comes from the API once
 * per filter and instance; everything after that arrives on the event stream and is
 * written into the cache for All AND for the record's own filter, so switching filters
 * never loses a line. Only a filter that has already loaded is written to, though: see
 * the stream handler.
 *
 * What is drawn is the list minus the narration mirrors (lib/feedMirrors.ts), newest
 * first, merged across instances by time. Those records stay in the cache, so every count
 * that reads them is unchanged.
 */
export function Feed({ names, title = "Feed" }: FeedProps) {
  const client = useQueryClient();
  const [kind, setKind] = useState<FeedKind>("all");
  const [limit, setLimit] = useState(FEED_PAGE);

  const queries = useQueries({
    queries: names.map((name) => ({
      queryKey: queryKeys.feed(name, kind),
      queryFn: () => getFeed(name, kind, INITIAL_LIMIT),
    })),
  });

  const watched = names.join("\n");
  useEffect(
    () =>
      subscribe("feed", (payload: unknown) => {
        const event = payload as FeedEvent;
        if (!watched.split("\n").includes(event.instance)) return;
        // "other" has no filter of its own, so those lines land under All alone.
        const targets: FeedKind[] =
          event.record.category === "other" ? ["all"] : ["all", event.record.category];
        for (const target of targets) {
          const key = queryKeys.feed(event.instance, target);
          // A filter nobody has opened is left alone. Seeding it here would leave a
          // one-line list that setQueryData keeps marking fresh on every append, so the
          // filter would never fetch its own history; that fetch carries this record anyway.
          if (client.getQueryData(key) === undefined) continue;
          client.setQueryData<FeedResponse>(key, (prev) =>
            appendRecord(prev, event.session, event.record),
          );
        }
      }),
    [client, watched],
  );

  const failed = queries.find((q) => q.isError);
  const pending = queries.some((q) => q.isPending);
  const rows: Row[] = queries
    .flatMap((q, i) =>
      collapseMirrors(q.data?.records ?? []).map((record) => ({
        ...record,
        instance: names[i] ?? "",
        session: q.data?.session ?? null,
      })),
    )
    // Newest first. Stamps are local ISO strings, so they sort as text; seq breaks a tie
    // inside one session file.
    .sort((a, b) => (a.ts === b.ts ? b.seq - a.seq : a.ts < b.ts ? 1 : -1));
  const shown = rows.slice(0, limit);
  const many = names.length > 1;

  const choose = (next: FeedKind) => {
    setKind(next);
    setLimit(FEED_PAGE);
  };

  return (
    <section className="flex flex-col gap-2 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        <Segmented label="Feed filter" value={kind} options={KINDS} onChange={choose} />
      </div>
      {failed !== undefined ? (
        <ErrorBlock error={failed.error} onRetry={() => void failed.refetch()} />
      ) : pending ? (
        <PanelSkeleton label="the feed" rows={5} bare />
      ) : rows.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3 py-1">
          <p className="text-[13px] text-muted">{EMPTY[kind]}</p>
          {kind === "all" ? null : (
            <Button variant="secondary" size="sm" onClick={() => choose("all")}>
              Show all
            </Button>
          )}
        </div>
      ) : (
        <div data-testid="feed-list" role="log" aria-live="polite" aria-relevant="additions">
          <ul>
            {withDays(shown, new Date().toISOString()).map((item) => {
              if (item.kind === "day") {
                return (
                  <li key={`day-${item.label}`} className="pt-2 text-[11px] text-muted">
                    {item.label}
                  </li>
                );
              }
              const record = item.record;
              const line = feedText(record);
              const word = TONE_WORD[line.tone];
              return (
                <li
                  key={`${record.instance}:${feedKey(record.session, record)}`}
                  className="flex items-baseline gap-2 py-[3px]"
                >
                  <span
                    title={dateTime(record.ts)}
                    className="font-mono text-[11px] tabular-nums text-muted"
                  >
                    {hhmmss(record.ts)}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`h-[6px] w-[6px] shrink-0 rounded-full ${TONE_DOT[line.tone]}`}
                  />
                  {/* On the board several instances share one list, so each line says
                      whose it is. */}
                  {many ? (
                    <span className="w-[72px] shrink-0 truncate text-[12px] text-muted">
                      {record.instance}
                    </span>
                  ) : null}
                  <span className="text-[13px]">
                    {word !== undefined && <b className="font-semibold">{word}</b>}
                    {word !== undefined && " "}
                    {line.text}
                  </span>
                </li>
              );
            })}
          </ul>
          {rows.length > shown.length ? (
            <div className="mt-2 flex items-center gap-3 border-t border-line pt-3">
              <Button variant="secondary" size="sm" onClick={() => setLimit((n) => n + FEED_PAGE)}>
                Show older
              </Button>
              <span className="t-figure text-[12px] text-muted">
                {shown.length} of {rows.length}
              </span>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
