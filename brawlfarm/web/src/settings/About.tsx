/**
 * Settings > About: theme, version and links.
 *
 * Three rows in the settings grid: the running version, the theme and the links. The theme
 * is a radio group drawn as a segmented row; each option's sentence stays inside it as
 * visually hidden text, so it is still part of the option's name. It keeps Segmented's
 * keyboard: one tab stop into the group, arrows between the options, and selection follows
 * focus, which is what a radio group does everywhere else.
 *
 * Picking one writes app.theme, and useSettingsPatch puts the answer straight into the
 * ["settings"] cache, which is the same query App.tsx's theme bootstrap reads: the shell
 * changes colour without a reload and without this component touching the document element.
 */
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useRef, useState } from "react";

import { SettingGrid } from "./SettingRow";
import { type SettingsPatch, fieldError, saveSetting } from "./useSettingsPatch";
import { getHealth } from "../api/health";
import { queryKeys } from "../api/queries";
import type { AppSettings } from "../api/types";
import { ErrorBlock } from "../components/ui/ErrorBlock";

type Theme = AppSettings["app"]["theme"];

const THEMES: readonly { value: Theme; label: string; subtitle: string }[] = [
  { value: "system", label: "System", subtitle: "Follows Windows." },
  { value: "light", label: "Light", subtitle: "Always light." },
  { value: "dark", label: "Dark", subtitle: "Always dark." },
];

const LINKS: readonly { label: string; href: string }[] = [
  { label: "GitHub", href: "https://github.com/as9pa/brawlfarm" },
  // The README's own sections, until docs/setup.md arrives in phase 7.
  { label: "Setup guide", href: "https://github.com/as9pa/brawlfarm#requirements" },
  { label: "Safety rails", href: "https://github.com/as9pa/brawlfarm#safety-rails" },
];

const ATTRIBUTION =
  "brawlfarm is not affiliated with or endorsed by Supercell. Brawl Stars and its art " +
  "belong to Supercell. MIT licensed.";

/** Which way each arrow moves along the group; both ends wrap. */
const ARROW_STEP: Record<string, number> = {
  ArrowLeft: -1,
  ArrowUp: -1,
  ArrowRight: 1,
  ArrowDown: 1,
};

export function About({ settingsPatch }: { settingsPatch: SettingsPatch }) {
  const { settings, patch, fieldErrors } = settingsPatch;
  const [failure, setFailure] = useState<unknown>(null);
  const group = useRef<HTMLDivElement>(null);
  const { data: health } = useQuery({ queryKey: queryKeys.health(), queryFn: getHealth });

  if (settings === undefined) return null;

  const theme = settings.app.theme;
  const at = THEMES.findIndex((entry) => entry.value === theme);
  const tabStop = at < 0 ? 0 : at;

  const choose = (next: Theme) => {
    saveSetting(
      patch,
      (document) => {
        document.app.theme = next;
      },
      setFailure,
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = ARROW_STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const to = (tabStop + step + THEMES.length) % THEMES.length;
    choose(THEMES[to].value);
    // Read from the DOM rather than waiting for the re-render, so the key press lands on
    // one frame.
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[to]?.focus();
  };

  const themeError = fieldError(fieldErrors, "app.theme");
  const cell = "flex min-h-[49px] min-w-0 items-center gap-2.5 border-b border-line py-2.5";
  const key = "w-[116px] shrink-0 text-[13px] font-medium";

  return (
    <div>
      {failure !== null && <ErrorBlock error={failure} />}

      <SettingGrid>
        <div className={cell}>
          <h3 className={key}>Version</h3>
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] tabular-nums text-muted">
            {health === undefined ? null : `brawlfarm ${health.version}`}
          </span>
        </div>

        <div className="min-w-0 border-b border-line py-2.5">
          <div className="flex min-h-[28px] items-center gap-2.5">
            <h3 className={key}>Theme</h3>
            <div
              ref={group}
              role="radiogroup"
              aria-label="Theme"
              onKeyDown={onKeyDown}
              className="inline-flex gap-0.5 rounded-[6px] border border-line p-0.5"
            >
              {THEMES.map((entry, index) => {
                const selected = entry.value === theme;
                return (
                  <button
                    key={entry.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={index === tabStop ? 0 : -1}
                    onClick={() => choose(entry.value)}
                    className={`h-6 rounded-[4px] px-2.5 text-[12px] press ${
                      selected ? "bg-accent font-medium text-accent-ink" : "text-muted hover:text-text"
                    }`}
                  >
                    {entry.label}
                    <span className="sr-only">{entry.subtitle}</span>
                  </button>
                );
              })}
            </div>
          </div>
          {themeError !== undefined && <p className="mt-1 text-[12px] text-bad">{themeError}</p>}
        </div>

        <div className={cell}>
          <h3 className={key}>Links</h3>
          <ul className="flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-1">
            {LINKS.map((link) => (
              <li key={link.label}>
                <a
                  href={link.href}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[13px] text-accent hover:underline"
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      </SettingGrid>

      <p className="mt-3 text-[12px] text-muted">{ATTRIBUTION}</p>
    </div>
  );
}
