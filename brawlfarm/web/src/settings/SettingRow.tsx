/**
 * One setting: what it is called, the control that changes it, at most one short muted hint,
 * and the API's own message when that control's last save was refused.
 *
 * Every Connection, Behavior, Schedule and Notifications row goes through here, which is
 * what keeps the long settings page reading as one grid of rows rather than six layouts.
 *
 * The sentence saying what a setting does is no longer printed. It is the row's accessible
 * description instead: the row is a group described by that sentence, held in a visually hidden element, so a screen reader still hears the
 * explanation and the page shows only the label, the value and the action. The group is
 * not named after the title: the control already carries those words as its own name, and
 * a second element answering to them would make the label ambiguous.
 *
 * Switch and Field each render their own visible label, and that label is this row's title,
 * so without the arbitrary variants below the reader would see the same words twice: the
 * switch's copy is shrunk to nothing and the field's label is made screen-reader-only. Both
 * stay in the accessibility tree as the control's name, and neither component's props change.
 *
 * Three layouts. "row" is a grid cell: the title in a fixed column, then the control, then
 * an optional action. "stacked" puts the control under the title at the full cell width, for
 * a control that would be cut off mid-word beside it. "switch" puts the switch first with
 * the title and hint beside it, which is how the Behavior grid reads.
 */
import { type ReactNode, useId } from "react";

export interface SettingRowProps {
  /** A node rather than a string, so a row can hang a Chip off its title. */
  title: ReactNode;
  /** The explanation: the row's accessible description, not visible prose. A node, because
   * an advanced row's description is two sentences. */
  description: ReactNode;
  /** At most one short muted hint shown inline, like "over a session away". */
  hint?: string;
  error?: string;
  layout?: "row" | "stacked" | "switch";
  /** A trailing action in a "row" layout, such as a link button. */
  action?: ReactNode;
  children: ReactNode;
}

/** The grid the rows sit in: three across on a wide screen, two in between, one on a phone.
 * Every row draws its own bottom hairline, so the grid needs no borders of its own. */
export function SettingGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-x-8 min-[820px]:grid-cols-2 min-[1180px]:grid-cols-3">
      {children}
    </div>
  );
}

const HIDE_OWN_LABEL = "[&_[role=switch]]:gap-0 [&_[role=switch]]:text-[0px] [&_label]:sr-only";

export function SettingRow({
  title,
  description,
  hint,
  error,
  layout = "row",
  action,
  children,
}: SettingRowProps) {
  const descriptionId = useId();
  const hintNode =
    hint === undefined ? null : (
      <span className="min-w-0 truncate text-[12px] text-muted">{hint}</span>
    );

  let body: ReactNode;
  if (layout === "switch") {
    body = (
      <div className={`flex min-h-[24px] items-center gap-2.5 ${HIDE_OWN_LABEL}`}>
        {children}
        <p className="flex min-w-0 flex-1 items-baseline gap-2 text-[13px]">
          <span className="font-medium whitespace-nowrap">{title}</span>
          {hintNode}
        </p>
      </div>
    );
  } else if (layout === "stacked") {
    body = (
      <>
        <div className="flex min-h-[28px] items-center gap-2.5">
          <p className="text-[13px] font-medium">
            {title}
          </p>
          {hintNode}
        </div>
        <div className="mt-2 w-full [&_label]:sr-only">{children}</div>
      </>
    );
  } else {
    body = (
      <div className="flex min-h-[28px] items-center gap-2.5">
        <p className="w-[116px] shrink-0 text-[13px] font-medium">
          {title}
        </p>
        <div className={`min-w-0 flex-1 ${HIDE_OWN_LABEL}`}>{children}</div>
        {hintNode}
        {action}
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-describedby={descriptionId}
      className={`min-w-0 border-b border-line ${layout === "switch" ? "py-2" : "py-2.5"}`}
    >
      {body}
      <p id={descriptionId} className="sr-only">
        {description}
      </p>
      {error !== undefined && <p className="mt-1 text-[12px] text-bad">{error}</p>}
    </div>
  );
}
