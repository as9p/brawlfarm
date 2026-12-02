/** The panel's only button. A disabled control still says why: disabledReason becomes
 * the title, so "Stop" on a stopped instance explains itself instead of just greying. */
import type { MouseEvent, ReactNode } from "react";

export interface ButtonProps {
  variant?: "primary" | "secondary" | "quiet" | "danger" | "danger-text";
  size?: "sm" | "md";
  disabled?: boolean;
  disabledReason?: string;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  type?: "button" | "submit";
  /** For a control whose visible text is shorter than its meaning, such as a count. */
  "aria-label"?: string;
  /** A disclosure button says whether what it opens is open, and which element that is. */
  "aria-expanded"?: boolean;
  "aria-controls"?: string;
}

const VARIANTS: Record<NonNullable<ButtonProps["variant"]>, string> = {
  primary: "bg-accent text-accent-ink hover:brightness-110",
  secondary: "border border-line bg-panel-2 text-text hover:border-accent",
  quiet: "text-accent hover:underline",
  danger: "bg-bad text-text hover:brightness-110",
  /** The quiet text action in the bad colour, for a destructive action in a row of
   * settings, where a filled block would outshout everything around it. */
  "danger-text": "text-bad hover:underline",
};

const SIZES: Record<NonNullable<ButtonProps["size"]>, string> = {
  sm: "h-7 px-2 text-[12px]",
  md: "h-8 px-3 text-[13px]",
};

/** The classes a button carries, for the rare control that has to be an element the
 * component cannot render, such as a download anchor. Same map, so the two never drift. */
export function buttonClass(
  variant: NonNullable<ButtonProps["variant"]>,
  size: NonNullable<ButtonProps["size"]>,
): string {
  // `press` (theme.css) carries the colour transition and the pointer-down shrink, so a
  // press is seen on the frame it lands rather than when the click comes back up.
  return `press inline-flex items-center gap-1.5 rounded-[6px] font-medium select-none disabled:cursor-not-allowed disabled:opacity-50 ${SIZES[size]} ${VARIANTS[variant]}`;
}

export function Button({
  variant = "secondary",
  size = "md",
  disabled = false,
  disabledReason,
  onClick,
  children,
  type = "button",
  "aria-label": ariaLabel,
  "aria-expanded": ariaExpanded,
  "aria-controls": ariaControls,
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled}
      title={disabled ? disabledReason : undefined}
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      onClick={onClick}
      className={buttonClass(variant, size)}
    >
      {children}
    </button>
  );
}
