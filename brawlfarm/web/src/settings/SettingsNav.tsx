/**
 * The section list, and the table that names the six sections.
 *
 * The table lives here rather than in Settings.tsx so the list and the section headings read
 * the same labels and the same sentences from one place, and so the import only ever points
 * one way. Settings is one long page, so the link marked is the section in view rather than
 * the route: the page tells this list which one that is, and a plain click scrolls instead
 * of navigating. Each link still carries its /settings/<section> href, so a modified click
 * or a copied link opens that section.
 *
 * Under 820 px the column becomes a horizontal chip row that scrolls and stays under the
 * page header, which is the same move the shell rail makes at the same width. The scrolling
 * edge carries a hairline, the same cue the recent games table draws, so the sections past
 * it, About last, read as cut off rather than absent.
 */
import { Link } from "react-router";

export type SectionId =
  | "instances"
  | "connection"
  | "behavior"
  | "notifications"
  | "data"
  | "about";

export interface SettingsSection {
  id: SectionId;
  label: string;
  description: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    id: "instances",
    label: "Instances",
    description: "Which BlueStacks and MuMu instances brawlfarm farms.",
  },
  {
    id: "connection",
    label: "Connection",
    description: "How brawlfarm reaches BlueStacks and the Brawl Stars API.",
  },
  {
    id: "behavior",
    label: "Behavior",
    description: "How an instance plays, and the schedule new instances start with.",
  },
  { id: "notifications", label: "Notifications", description: "Where alerts go." },
  { id: "data", label: "Data", description: "Files on this machine." },
  { id: "about", label: "About", description: "Theme, version and links." },
];

function linkClass(isActive: boolean): string {
  return `block h-7 rounded-[6px] px-2.5 text-[13px] leading-7 whitespace-nowrap press ${
    isActive ? "bg-panel-2 font-medium text-text" : "text-muted hover:text-text"
  }`;
}

export interface SettingsNavProps {
  /** The section in view, which the page works out from the scroll position. */
  active: SectionId;
  /** Scroll to a section. A plain click lands here; a modified click opens the link. */
  onPick: (id: SectionId) => void;
}

export function SettingsNav({ active, onPick }: SettingsNavProps) {
  return (
    <nav
      aria-label="Settings sections"
      className="sticky top-0 z-[5] border-b border-line bg-ground min-[820px]:self-start min-[820px]:border-b-0 min-[820px]:bg-transparent min-[820px]:p-4"
    >
      <div className="relative min-w-0">
        <ul className="flex gap-1 overflow-x-auto px-4 py-2 min-[820px]:grid min-[820px]:gap-0.5 min-[820px]:p-0">
          {SETTINGS_SECTIONS.map((section) => {
            const on = section.id === active;
            return (
              <li key={section.id} className="shrink-0">
                <Link
                  to={`/settings/${section.id}`}
                  replace
                  aria-current={on ? "true" : undefined}
                  onClick={(event) => {
                    if (
                      event.button !== 0 ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    ) {
                      return;
                    }
                    event.preventDefault();
                    onPick(section.id);
                  }}
                  className={linkClass(on)}
                >
                  {section.label}
                </Link>
              </li>
            );
          })}
        </ul>
        <span
          aria-hidden="true"
          data-edge=""
          className="pointer-events-none absolute inset-y-0 right-0 w-px bg-line min-[820px]:hidden"
        />
      </div>
    </nav>
  );
}
