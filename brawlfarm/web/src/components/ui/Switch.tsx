/** A real button[role=switch]: the keyboard, the screen reader and the pointer all get
 * the same control, and the visible label is its accessible name. */
export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  /** The id of a help line rendered next to the switch, read out after the label. */
  describedBy?: string;
}

/** The one focus ring, restated on the control so it survives an ancestor that sets
 * outline-none. theme.css carries the same rule as the fallback. */
const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** The four looks, keyed by `${checked}-${disabled}`. A disabled switch goes grey in both
 * positions, so being off limits is its own signal rather than a dimming of the accent,
 * and the hover border is offered on the enabled control only. */
const TONES: Record<`${boolean}-${boolean}`, { track: string; thumb: string }> = {
  "true-false": { track: "bg-accent hover:border-muted", thumb: "bg-accent-ink" },
  "false-false": { track: "bg-panel-2 hover:border-muted", thumb: "bg-muted" },
  "true-true": { track: "bg-idle", thumb: "bg-muted" },
  "false-true": { track: "bg-idle", thumb: "bg-muted" },
};

export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  describedBy,
}: SwitchProps) {
  // A server that predates the field sends nothing for it, and a key of `undefined-false`
  // has no tone: read the prop once, off unless it is truly on.
  const on = checked === true;
  const tone = TONES[`${on}-${disabled}`];

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`group inline-flex items-center gap-2 rounded-[6px] text-[12px] text-muted select-none disabled:cursor-not-allowed ${FOCUS_RING}`}
    >
      <span
        aria-hidden="true"
        className={`relative h-4 w-7 shrink-0 rounded-full border border-line transition-colors duration-150 ease-[var(--ease-fluid)] ${tone.track}`}
      >
        {/* The thumb rides on transform rather than `left`, so the compositor moves it, and
            it stretches a little while the pointer holds the switch, the way a physical
            toggle gives under a finger before it flips. */}
        <span
          className={`absolute left-0.5 top-0.5 h-2.5 w-2.5 rounded-full transition-[translate,scale,background-color] duration-150 ease-[var(--ease-fluid)] group-enabled:group-active:scale-x-125 ${on ? "translate-x-3 origin-right" : "translate-x-0 origin-left"} ${tone.thumb}`}
        />
      </span>
      {label}
    </button>
  );
}
