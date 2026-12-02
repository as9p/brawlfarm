/**
 * The page frame: a 56 px icon rail and the page beside it, or below 820 px the page alone
 * over a tab bar fixed to the bottom edge.
 *
 * The document scrolls, not a region inside it, so the browser's own scroll, find and
 * restore all work; the rail is sticky and full height so it stays put beside a long page.
 * Regions meet on 1 px hairlines in the line colour, edge to edge, rather than sitting in
 * bordered cards. On a phone the page is padded at the bottom by the tab bar's height plus
 * the safe area, so its last row never hides under the bar.
 */
import type { ReactNode } from "react";
import { useLocation } from "react-router";

import { AlertsDrawer } from "./AlertsDrawer";
import { ConnectionLine } from "./ConnectionLine";
import { Rail, TabBar } from "./Rail";

/** First path segments whose pages run edge to edge: "" is home. */
const FLUSH_SECTIONS: ReadonlySet<string> = new Set([
  "",
  "instances",
  "stats",
  "settings",
  "calibration",
]);

export interface ShellProps {
  children: ReactNode;
}

export function Shell({ children }: ShellProps) {
  const section = useLocation().pathname.split("/")[1] ?? "";
  return (
    <div className="min-h-screen bg-ground text-text">
      {/* First in the DOM, so it is the first tab stop. sr-only rather than display:none:
          a hidden-by-display link is not focusable and would never appear. */}
      <a
        href="#main-content"
        className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:left-3 focus-visible:top-3 focus-visible:z-50 focus-visible:rounded-control focus-visible:border focus-visible:border-line focus-visible:bg-panel focus-visible:px-3 focus-visible:py-2 focus-visible:text-[13px] focus-visible:text-text"
      >
        Skip to content
      </a>
      <div className="min-h-screen pb-[calc(60px+env(safe-area-inset-bottom,0px))] min-[820px]:grid min-[820px]:grid-cols-[56px_minmax(0,1fr)] min-[820px]:pb-0">
        <Rail />
        <div className="min-w-0">
          <ConnectionLine />
          {/* tabIndex -1 so the skip link moves focus here and not only the scroll
              position. */}
          {/* Home, the instance pages and Stats lay their regions edge to edge on
              hairlines, so they take the main region unpadded. */}
          <main
            id="main-content"
            tabIndex={-1}
            className={`min-w-0 ${FLUSH_SECTIONS.has(section) ? "" : "p-4"}`}
          >
            {/* Keyed by the section, so moving between sections plays the arrival once
                and moving inside one (a settings tab, another instance) does not. */}
            <div key={section} className="page-in">
              {children}
            </div>
          </main>
        </div>
      </div>
      <TabBar />
      <AlertsDrawer />
    </div>
  );
}
