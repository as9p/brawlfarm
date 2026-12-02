/**
 * The sentence an alert row shows.
 *
 * The API's `detail` is the worker's own note ("misses=3"), which tells a reader nothing.
 * Every known kind gets a sentence that says what happened and the one thing to do about
 * it. The instance name already sits beside the chip, so the sentence leaves it out. An
 * unknown kind falls back to the API's title, which is written for people.
 */
import type { Alert } from "../api/types";

import { REQUIRED_SIZE } from "./copy";

const SENTENCES: Record<string, string> = {
  offline:
    "Not answering. Check that the emulator window is open, then press Retry now on its page.",
  recover: "Got stuck on a screen and is working its way back. Nothing to do.",
  wrong_mode: "Picked the wrong mode and switched back. Nothing to do.",
  bad_resolution: `Not at ${REQUIRED_SIZE}. Set the emulator display to ${REQUIRED_SIZE} and restart it.`,
  crash: "Crashed. Press Restart on its page.",
  recalibrate: "Needs recalibration. Open Calibration and record a new session.",
};

/** True when the kind has its own sentence, so the raw detail is only a tooltip. */
export function hasAlertSentence(kind: string): boolean {
  return kind in SENTENCES;
}

export function alertSentence(alert: Alert): string {
  return SENTENCES[alert.kind] ?? alert.title;
}
