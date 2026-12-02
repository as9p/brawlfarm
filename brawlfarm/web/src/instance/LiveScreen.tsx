/**
 * The instance's screen, refreshed once a second while the tab is visible, edge to edge
 * over a caption strip. "Refresh" bumps refreshKey, which is Thumb's "fetch one now"
 * signal; "Full size" is a real link, so it opens in a tab, can be copied, and reaches the
 * keyboard like any other link.
 *
 * The button is the only sign that a capture is in flight: the label changes and the
 * control goes dead until the frame it asked for lands, which costs no icon and no
 * spinner. The once-a-second poll behind it says nothing, or the button would flicker.
 */
import { useEffect, useState } from "react";

import { screenshotUrl } from "../api/screens";
import type { InstanceState } from "../api/types";
import { Button } from "../components/ui/Button";
import { StateChip } from "../components/ui/StateChip";
import { Thumb } from "../components/ui/Thumb";
import { ELLIPSIS } from "../lib/copy";
import { phaseLabel } from "../lib/states";
import { age } from "../lib/time";
import { useVisiblePolling } from "../live/useVisiblePolling";

// The worker writes a frame a second, so this is as live as the page can be; a poll that
// lands between two frames is a 304 with no body.
const REFRESH_MS = 1000;
const AGE_TICK_MS = 1000;

export interface LiveScreenProps {
  name: string;
  /** The caption strip's chip and phase. Left out, the strip carries the controls alone. */
  state?: InstanceState;
  phase?: string | null;
}

export function LiveScreen({ name, state, phase = null }: LiveScreenProps) {
  const refreshMs = useVisiblePolling(REFRESH_MS);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [frameAt, setFrameAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // The frame's age ticks once a second, and not at all before the first frame lands.
  useEffect(() => {
    if (frameAt === null) return;
    const tick = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(tick);
  }, [frameAt]);

  // An empty half drops out with its comma rather than leaving the line on one.
  const caption = [
    phase === null ? "" : phaseLabel(phase),
    frameAt === null ? "" : `frame ${age(frameAt, now)}`,
  ]
    .filter((part) => part !== "")
    .join(", ");

  return (
    <section>
      <h2 className="sr-only">Live screen</h2>
      <Thumb
        name={name}
        refreshMs={refreshMs}
        refreshKey={refreshKey}
        onBusyChange={setBusy}
        onFrame={setFrameAt}
        bare
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-4 py-2">
        {state === undefined ? null : <StateChip state={state} />}
        <span className="min-w-0 flex-1 truncate text-[13px]">
          {caption === "" ? null : caption.charAt(0).toUpperCase() + caption.slice(1)}
        </span>
        <Button
          variant="quiet"
          size="sm"
          disabled={busy}
          disabledReason="Refreshing the screen"
          onClick={() => setRefreshKey((k) => k + 1)}
        >
          {busy ? `Refreshing${ELLIPSIS}` : "Refresh"}
        </Button>
        <a
          className="rounded-[6px] px-2 py-1 text-[12px] text-accent hover:underline focus-visible:outline-2"
          href={screenshotUrl(name)}
          target="_blank"
          rel="noreferrer"
        >
          Full size
        </a>
      </div>
    </section>
  );
}
