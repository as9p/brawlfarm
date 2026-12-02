/**
 * The section switcher, in two shapes built from one list: a 56 px icon rail down the left
 * edge from 820 px up, and a tab bar fixed to the bottom edge below it. Each item is an
 * icon over a small word, the current one marked with the accent. Alerts sits last in
 * both; the rail also carries the connection dot under it, which the tab bar has no room
 * for (the connection sentence above the page covers the phone).
 *
 * Both shapes are rendered and each hides itself at the other's width, so only one is
 * ever in the accessibility tree and both may carry the same landmark name.
 */
import { useQuery } from "@tanstack/react-query";
import {
  Bell,
  ChartColumn,
  Crosshair,
  type LucideIcon,
  MonitorPlay,
  SlidersHorizontal,
} from "lucide-react";
import { Link, useLocation } from "react-router";

import { listAlerts } from "../api/alerts";
import { queryKeys } from "../api/queries";
import { useConnection } from "../live/useEvents";
import { openAlertsDrawer } from "../lib/alertsDrawer";
import { TONE_DOT } from "../lib/states";
import { CONNECTION_STATE } from "./ConnectionLine";

interface Section {
  to: string;
  /** The word under the icon. */
  label: string;
  /** The accessible name, where the word is a shortening of it. */
  name?: string;
  icon: LucideIcon;
  /** Whether a path belongs to this section, so an instance page still marks Farm. */
  owns: (pathname: string) => boolean;
}

export const SECTIONS: Section[] = [
  {
    to: "/",
    label: "Farm",
    icon: MonitorPlay,
    owns: (p) => p === "/" || p.startsWith("/instances/"),
  },
  { to: "/stats", label: "Stats", icon: ChartColumn, owns: (p) => p.startsWith("/stats") },
  {
    to: "/calibration",
    label: "Calib",
    name: "Calibration",
    icon: Crosshair,
    owns: (p) => p.startsWith("/calibration"),
  },
  {
    to: "/settings",
    label: "Settings",
    icon: SlidersHorizontal,
    owns: (p) => p.startsWith("/settings"),
  },
];

/** The badge caps at 99+, so the name is the only place the true count is readable. */
export function alertsLabel(unread: number): string {
  return unread === 0 ? "Alerts, no unread" : `Alerts, ${unread} unread`;
}

type Shape = "rail" | "tabs";

/** The one focus ring, restated on the control so it survives an ancestor that sets
 * outline-none. theme.css carries the same rule as the fallback. */
const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** The accent mark: a bar on the rail's inner edge, or along the tab bar's top edge. It is
 * always there and only fades, so arriving on a section is opacity and nothing else. */
const MARK: Record<Shape, string> = {
  rail: "before:-left-1.5 before:top-2.5 before:bottom-2.5 before:w-0.5",
  tabs: "before:-top-1.5 before:left-3 before:right-3 before:h-0.5",
};

function itemClass(shape: Shape, active: boolean): string {
  return `press relative grid h-11 w-11 shrink-0 place-content-center justify-items-center gap-0.5 rounded-control text-[9px] leading-[12px] ${FOCUS_RING} before:absolute before:rounded-[2px] before:bg-accent before:transition-opacity before:duration-150 before:ease-[var(--ease-fluid)] before:content-[''] ${MARK[shape]} ${
    active ? "bg-panel-2 text-text before:opacity-100" : "text-muted hover:text-text before:opacity-0"
  }`;
}

function Items({ shape }: { shape: Shape }) {
  const { pathname } = useLocation();
  const { data: alerts } = useQuery({ queryKey: queryKeys.alerts(), queryFn: listAlerts });
  const unread = alerts?.unread ?? 0;

  return (
    <>
      {SECTIONS.map(({ to, label, name, icon: Icon, owns }) => {
        const active = owns(pathname);
        return (
          <Link
            key={to}
            to={to}
            aria-label={name}
            aria-current={active ? "page" : undefined}
            className={itemClass(shape, active)}
          >
            <Icon size={18} strokeWidth={1.7} aria-hidden="true" />
            {label}
          </Link>
        );
      })}
      {shape === "rail" && <span aria-hidden="true" className="flex-1" />}
      <button
        type="button"
        aria-label={alertsLabel(unread)}
        onClick={openAlertsDrawer}
        className={itemClass(shape, false)}
      >
        <Bell size={18} strokeWidth={1.7} aria-hidden="true" />
        {unread > 0 && (
          <span className="absolute right-1 top-1 h-[14px] min-w-[14px] rounded-chip bg-accent px-[3px] text-center font-mono text-[9px] font-medium leading-[14px] tabular-nums text-accent-ink">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
        Alerts
      </button>
    </>
  );
}

function LiveDot() {
  const state = CONNECTION_STATE[useConnection()];
  return (
    <span
      data-tone={state.tone}
      title={state.label}
      className="grid justify-items-center gap-0.5 py-1.5 text-[9px] leading-[12px] text-muted"
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${TONE_DOT[state.tone]}`} />
      {state.short}
    </span>
  );
}

/** The desktop rail: sticky and full height, so the page scrolls beside it. */
export function Rail() {
  return (
    <nav
      aria-label="Sections"
      className="sticky top-0 z-10 hidden h-screen flex-col items-center gap-1 self-start border-r border-line bg-panel py-2.5 min-[820px]:flex"
    >
      <span aria-hidden="true" className="mb-3 mt-1.5 h-3 w-3 rounded-[3px] bg-accent" />
      <span className="sr-only">brawlfarm</span>
      <Items shape="rail" />
      <LiveDot />
    </nav>
  );
}

/** The phone tab bar. The bottom padding grows by the safe area, so the items clear the
 * home indicator; Shell pads the page by the same amount so nothing hides under it. */
export function TabBar() {
  return (
    <nav
      aria-label="Sections"
      className="fixed inset-x-0 bottom-0 z-30 flex justify-around border-t border-line bg-panel px-2 pb-[calc(6px+env(safe-area-inset-bottom,0px))] pt-1.5 min-[820px]:hidden"
    >
      <Items shape="tabs" />
    </nav>
  );
}
