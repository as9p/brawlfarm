/**
 * Keeps a modal mounted long enough to animate out, and tells it which way it is going.
 *
 * `mounted` says whether to render at all; `shown` says whether the panel should sit at its
 * open look. Opening mounts first and flips `shown` a frame later, so the closed look reaches
 * the screen and the transition has somewhere to start from. Closing flips `shown` at once
 * and unmounts when the panel's own transition ends, with a timer behind it for a browser
 * that never fires transitionend (reduced motion, a hidden tab, jsdom).
 *
 * Reopening while it is still leaving just flips `shown` back: a CSS transition reverses
 * from wherever it is on screen, so the panel turns around mid-flight instead of finishing
 * its exit first.
 */
import { type RefObject, useEffect, useRef, useState } from "react";

export interface Presence {
  mounted: boolean;
  shown: boolean;
}

export function usePresence(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
  exitMs: number,
): Presence {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  // Read inside the effect without making it a dependency. The mounted state, not the
  // returned value: on the render where `open` turns true it is still true only for a panel
  // left on screen by a close that has not finished.
  const leaving = useRef(false);
  leaving.current = mounted;

  useEffect(() => {
    if (open) {
      setMounted(true);
      // Still on screen from a close: it already has a look to turn round from, so flip
      // back at once rather than waiting two frames with the exit still running.
      if (leaving.current) {
        setShown(true);
        return;
      }
      let second = 0;
      // Two frames, as in Toast: some engines fold a lone rAF callback into the first paint.
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => {
          setShown(true);
        });
      });
      return () => {
        cancelAnimationFrame(first);
        cancelAnimationFrame(second);
      };
    }
    setShown(false);
    const panel = ref.current;
    const done = () => {
      setMounted(false);
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target === panel) done();
    };
    panel?.addEventListener("transitionend", onEnd);
    const fallback = setTimeout(done, exitMs + 60);
    return () => {
      panel?.removeEventListener("transitionend", onEnd);
      clearTimeout(fallback);
    };
  }, [open, ref, exitMs]);

  // `open` counts as mounted on the very render it turns true, so the panel exists before
  // the focus trap's effect looks for it rather than one render later.
  return { mounted: open || mounted, shown: open && shown };
}

/**
 * The value from the last render the modal was open, so a leaving panel keeps showing what
 * it showed. A caller that clears its state on close (`setDeleting(null)`) would otherwise
 * blank the title and body for the length of the exit. The held copy is inert, so stale
 * callbacks inside it can never run.
 */
export function useHeldWhileLeaving<T>(open: boolean, value: T): T {
  const held = useRef(value);
  if (open) held.current = value;
  return open ? value : held.current;
}
