/**
 * Whether the panel is hearing from the server. The rail carries a quiet dot and a word;
 * anything but live also gets a full-width sentence above the page, because the panel
 * admitting in words that its figures may be stale is worth a row of its own. The phone
 * tab bar has no room for the dot, so on a phone the sentence is the only sign.
 */
import { type Connection, useConnection } from "../live/useEvents";
import type { Tone } from "../lib/states";

/** `short` is the rail's word: the rail is 56 px wide, and "Reconnecting" at 9 px does not
 * fit in it. The sentence under it says the whole thing. */
export const CONNECTION_STATE: Record<
  Connection,
  { label: string; short: string; line: string | null; tone: Tone }
> = {
  live: { label: "Live", short: "Live", line: null, tone: "ok" },
  reconnecting: {
    label: "Reconnecting",
    short: "Retrying",
    line: "Reconnecting. Figures may be up to 30 s old.",
    tone: "warn",
  },
  connecting: {
    label: "Connecting",
    short: "Connecting",
    line: "Connecting to brawlfarm. Figures may be up to 30 s old.",
    tone: "idle",
  },
};

export function ConnectionLine() {
  const state = CONNECTION_STATE[useConnection()];
  if (state.line === null) return null;
  // A row of its own, not a chip: a stale-figures warning has to be readable from across
  // the desk, and role=status says it without stealing focus.
  return (
    <p
      role="status"
      aria-live="polite"
      className="border-b border-line bg-panel-2 px-4 py-1.5 text-[13px] text-text"
    >
      {state.line}
    </p>
  );
}
