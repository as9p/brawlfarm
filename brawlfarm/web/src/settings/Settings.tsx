/**
 * The settings screen: one long page.
 *
 * Every section renders in order under its own h2, with the section list on the left (a chip
 * row under 820 px) marking the one in view. An IntersectionObserver works out which that is
 * as the page scrolls; a click on the list scrolls to the section and rewrites the URL to
 * /settings/<section> with replace, which is the same route, so nothing remounts.
 *
 * Old links keep working: /settings/<section> scrolls to that section once the settings
 * document has landed, because the sections above it only reach their real height then.
 * A section id that is not one of the six stays at the top.
 *
 * useSettingsPatch is called once here and handed down, so the captions, the field errors
 * and the write queue are shared by all six sections. It is told which section the reader
 * last touched, worked out from where a pointer, key, focus or change event landed, so the
 * one saved time it keeps is captioned under the section that wrote it and nowhere else.
 */
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, type SyntheticEvent, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";

import { About } from "./About";
import { Behavior } from "./Behavior";
import { Connection } from "./Connection";
import { Data } from "./Data";
import { Instances } from "./Instances";
import { Notifications } from "./Notifications";
import { SETTINGS_SECTIONS, type SectionId, SettingsNav } from "./SettingsNav";
import { type SettingsPatch, useSettingsPatch } from "./useSettingsPatch";
import { queryKeys } from "../api/queries";
import { getSettings } from "../api/settings";

/** Every section takes the same one prop, so the table below can hold all six. Null is
 * in the return type because a section whose rows all read the settings document renders
 * nothing until the first GET lands, rather than a half-built row of empty controls. */
type SectionView = (props: { settingsPatch: SettingsPatch }) => ReactElement | null;

/** Total, not Partial: every id in SETTINGS_SECTIONS has a view, and the compiler is what
 * says so. Adding a section to the list without writing it now fails typecheck. */
const SECTION_VIEWS: Record<SectionId, SectionView> = {
  instances: Instances,
  connection: Connection,
  behavior: Behavior,
  notifications: Notifications,
  data: Data,
  about: About,
};

function isSectionId(value: string | null | undefined): value is SectionId {
  return SETTINGS_SECTIONS.some((entry) => entry.id === value);
}

/** Smooth unless the reader asked for less motion. */
function scrollBehavior(): ScrollBehavior {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
    ? "auto"
    : "smooth";
}

/** How long a scroll this page started is still its own when the browser never says it
 * ended: no scrollend support, or nothing to scroll because the section is already there. */
const OWN_SCROLL_MS = 1000;

/** The band a section has to reach to count as in view: the top part of the screen, so the
 * section being read is the one whose heading has scrolled up, not the next one peeking in. */
const IN_VIEW_MARGIN = "0px 0px -55% 0px";

export function Settings() {
  const { section } = useParams();
  const navigate = useNavigate();
  const [inView, setInView] = useState<SectionId>(isSectionId(section) ? section : "instances");
  const [writing, setWriting] = useState<SectionId | undefined>(undefined);
  const settingsPatch = useSettingsPatch(writing);
  const sections = useRef<Partial<Record<SectionId, HTMLElement | null>>>({});
  const landed = useRef(false);
  /** The section a click or an old link scrolled to. It stays marked until the reader
   * scrolls by hand, because a short section near the bottom can never reach the top of
   * the screen, and the observer would otherwise mark the one above it. */
  const pinned = useRef<SectionId | null>(null);
  /** True while a scroll this page asked for is still moving, so its own scroll events
   * do not count as the reader scrolling away from the pinned section. */
  const ownScroll = useRef(false);
  const ownScrollTimer = useRef<number | undefined>(undefined);
  /** The same query useSettingsPatch reads, asked here for its status: an old link lands
   * once the first GET settles either way, so a failed load still reaches the section. */
  const { status } = useQuery({ queryKey: queryKeys.settings(), queryFn: getSettings });
  const settled = status !== "pending";

  /** Scroll to a section and pin it. The scroll counts as ours until scrollend, or until
   * OWN_SCROLL_MS passes where scrollend never comes. */
  const scrollToSection = (id: SectionId, behavior: ScrollBehavior) => {
    pinned.current = id;
    ownScroll.current = true;
    window.clearTimeout(ownScrollTimer.current);
    ownScrollTimer.current = window.setTimeout(() => {
      ownScroll.current = false;
    }, OWN_SCROLL_MS);
    sections.current[id]?.scrollIntoView?.({ behavior, block: "start" });
  };

  // Once, when the first GET settles: an old link to /settings/<section> lands on that
  // section, on success or on error.
  // Instant rather than smooth, because this is arriving, not moving.
  useEffect(() => {
    if (landed.current || !settled) return;
    landed.current = true;
    if (!isSectionId(section)) return;
    setInView(section);
    scrollToSection(section, "auto");
    // scrollToSection is left out of the deps: it is recreated each render and reads only refs.
  }, [settled, section]);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.section ?? "";
          if (entry.isIntersecting) visible.add(id);
          else visible.delete(id);
        }
        const first = SETTINGS_SECTIONS.find((entry) => visible.has(entry.id));
        if (first !== undefined && pinned.current === null) setInView(first.id);
      },
      { rootMargin: IN_VIEW_MARGIN },
    );
    for (const element of Object.values(sections.current)) {
      if (element) observer.observe(element);
    }
    const unpin = () => {
      pinned.current = null;
    };
    // A dragged scrollbar or a scroll from assistive tech sends neither wheel nor keys,
    // so any scroll that is not one this page started releases the pin too.
    const onScroll = () => {
      if (!ownScroll.current) unpin();
    };
    const onScrollEnd = () => {
      ownScroll.current = false;
      window.clearTimeout(ownScrollTimer.current);
    };
    window.addEventListener("wheel", unpin, { passive: true });
    window.addEventListener("touchstart", unpin, { passive: true });
    window.addEventListener("keydown", unpin);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("scrollend", onScrollEnd);
    return () => {
      observer.disconnect();
      window.clearTimeout(ownScrollTimer.current);
      window.removeEventListener("wheel", unpin);
      window.removeEventListener("touchstart", unpin);
      window.removeEventListener("keydown", unpin);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("scrollend", onScrollEnd);
    };
  }, []);

  const pick = (id: SectionId) => {
    setInView(id);
    scrollToSection(id, scrollBehavior());
    void navigate(`/settings/${id}`, { replace: true });
  };

  /** Whichever section an interaction landed in owns the next save. A dialog rendered
   * outside the page leaves the owner as it was, which is the section that opened it. */
  const claim = (event: SyntheticEvent) => {
    const target = event.target as Element;
    const owner = target.closest?.("[data-section]")?.getAttribute("data-section");
    if (isSectionId(owner) && owner !== writing) setWriting(owner);
  };

  const { saved, sectionErrors } = settingsPatch;

  return (
    <div>
      <header className="flex min-h-12 items-center border-b border-line px-4 py-2">
        <h1 className="text-[17px] leading-none font-semibold">Settings</h1>
      </header>
      <div className="min-[820px]:grid min-[820px]:grid-cols-[180px_minmax(0,1fr)] min-[820px]:items-start">
        <SettingsNav active={inView} onPick={pick} />
        <div
          className="min-w-0 px-4 pt-4 pb-6 min-[820px]:min-h-[calc(100vh-49px)] min-[820px]:border-l min-[820px]:border-line min-[820px]:px-6 min-[820px]:pb-12"
          onPointerDownCapture={claim}
          onKeyDownCapture={claim}
          onFocusCapture={claim}
          onChangeCapture={claim}
        >
          {SETTINGS_SECTIONS.map((entry, index) => {
            const View = SECTION_VIEWS[entry.id];
            const headingId = `settings-${entry.id}-heading`;
            /** Only the section that wrote gets the caption: the hook keeps one saved time
             * for all six, and a save made in Connection read back under Behavior's name is
             * a lie about what was written. */
            const savedHere = saved !== null && saved.scope === entry.id ? saved.at : null;
            return (
              <section
                key={entry.id}
                id={`settings-${entry.id}`}
                data-section={entry.id}
                aria-labelledby={headingId}
                ref={(element) => {
                  sections.current[entry.id] = element;
                }}
                className={`scroll-mt-[60px] min-[820px]:scroll-mt-4 ${index > 0 ? "mt-7" : ""}`}
              >
                <div className="mb-1 flex flex-wrap items-baseline gap-2">
                  <h2 id={headingId} className="text-[15px] font-semibold">
                    {entry.label}
                  </h2>
                  <p className="sr-only">{entry.description}</p>
                  {/* The caption names its section. The live region stays mounted empty, so
                   * the first save is announced rather than missed as a region that only
                   * just appeared. */}
                  <span aria-live="polite" className="text-[12px] text-muted">
                    {savedHere === null ? null : `${entry.label} saved ${savedHere}`}
                  </span>
                </div>
                {writing === entry.id &&
                  sectionErrors.map((line) => (
                    <p key={line} className="mt-1 text-[12px] text-bad">
                      {line}
                    </p>
                  ))}
                <View settingsPatch={settingsPatch} />
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
