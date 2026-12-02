import { describe, expect, it } from "vitest";

import type { Alert } from "../api/types";

import { alertSentence, hasAlertSentence } from "./alertText";

const base: Alert = {
  id: 1,
  ts: "2026-12-02T10:00:00Z",
  instance: "Rvc64",
  kind: "offline",
  title: "Instance offline",
  detail: "misses=3",
  dismissed: false,
};

describe("alertSentence", () => {
  it("writes a sentence for a known kind instead of the raw detail", () => {
    const text = alertSentence(base);
    expect(text).toContain("Retry now");
    expect(text).not.toContain("misses");
    expect(hasAlertSentence("offline")).toBe(true);
  });

  it("falls back to the title for a kind it does not know", () => {
    const alert = { ...base, kind: "game_update", title: "Game updated" };
    expect(alertSentence(alert)).toBe("Game updated");
    expect(hasAlertSentence("game_update")).toBe(false);
  });
});
