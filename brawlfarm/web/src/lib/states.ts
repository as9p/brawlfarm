/**
 * The panel's word-and-colour vocabulary.
 *
 * Colour alone never carries meaning, so every mapping here comes in pairs: a word for
 * the reader and a tone for the dot beside it. The tone names match the theme's colour
 * tokens, and TONE_DOT / TONE_TEXT are the only place a tone becomes a class.
 */
import type { FeedCategory, InstanceState } from "../api/types";

export type Tone = "ok" | "warn" | "bad" | "idle";

const STATE_LABELS: Record<InstanceState, string> = {
  farming: "Farming",
  starting: "Starting",
  stopping: "Stopping after this match",
  stopped: "Stopped",
  scheduled_break: "Scheduled break",
  reconnecting: "Reconnecting",
  offline: "Offline",
};

const STATE_TONES: Record<InstanceState, Tone> = {
  farming: "ok",
  starting: "idle",
  stopping: "warn",
  stopped: "idle",
  scheduled_break: "idle",
  reconnecting: "warn",
  offline: "bad",
};

/** The states a stop can still be asked for: what a card's Stop button offers, and what
 * the fleet header counts as running. */
export const STOPPABLE_STATES: ReadonlySet<InstanceState> = new Set<InstanceState>([
  "farming",
  "starting",
  "stopping",
  "reconnecting",
]);

const PHASE_LABELS: Record<string, string> = {
  at_menu: "At the menu",
  queuing: "Queuing",
  playing: "Playing",
  returning: "Returning",
};

const ALERT_KIND_LABELS: Record<string, string> = {
  offline: "Offline",
  crash: "Crash",
  bad_resolution: "Wrong resolution",
  recover: "Recover",
  wrong_mode: "Wrong mode",
  recalibrate: "Recalibrate",
};

const ALERT_KIND_TONES: Record<string, Tone> = {
  offline: "bad",
  crash: "bad",
  bad_resolution: "bad",
  recover: "warn",
  wrong_mode: "warn",
  recalibrate: "warn",
};

const FEED_TONES: Record<FeedCategory, Tone> = {
  matches: "ok",
  interrupts: "warn",
  errors: "bad",
  other: "idle",
};

export const TONE_DOT: Record<Tone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  bad: "bg-bad",
  idle: "bg-idle",
};

export const TONE_TEXT: Record<Tone, string> = {
  ok: "text-ok",
  warn: "text-warn",
  bad: "text-bad",
  idle: "text-idle",
};

/** The tone a net trophy change reads in, so a day and a brawler agree on a gain. */
export function netTone(net: number): string {
  if (net > 0) return "text-accent";
  if (net < 0) return "text-bad";
  return "text-muted";
}

export function stateLabel(state: InstanceState): string {
  return STATE_LABELS[state];
}

export function stateTone(state: InstanceState): Tone {
  return STATE_TONES[state];
}

/** The state to show for an instance the supervisor has not listed yet, or one whose state
 * is a word we do not have: neither is running, and "stopped" is the honest reading of
 * that. Falling through to the first key of the table would say "Scheduled break", which
 * claims a reason nobody gave. */
export function knownState(state: string | undefined): InstanceState {
  return state !== undefined && state in STATE_LABELS ? (state as InstanceState) : "stopped";
}

/** The worker writes its own phase strings; one it has not taught us is left out rather
 * than printed as it arrived, because a raw token tells a reader nothing. The status line
 * that shows this then carries the frame age alone. */
export function phaseLabel(phase: string | null): string {
  if (phase === null || phase === "") return "No status yet";
  return PHASE_LABELS[phase] ?? "";
}

export function alertKindLabel(kind: string): string {
  return ALERT_KIND_LABELS[kind] ?? kind;
}

export function alertKindTone(kind: string): Tone {
  return ALERT_KIND_TONES[kind] ?? "idle";
}

export function feedTone(category: FeedCategory): Tone {
  return FEED_TONES[category];
}
