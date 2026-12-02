/**
 * The wizard's page.
 *
 * Its own chrome, not the Shell's: someone on this page has no fleet, and a rail listing
 * nothing is worse than a plain page. A slim top bar carries the same wordmark the shell
 * rail does, so it is recognisably the same program, and a way back out to the panel.
 *
 * Under the bar is one block about 930 px wide, centred: the step rail in a 180 px column
 * on the left from 820 px up, and the step beside it. Below 820 px the rail is a row of
 * numbers above the step.
 */
import type { ReactElement } from "react";
import { Link } from "react-router";

import { StepBlueStacks } from "./StepBlueStacks";
import { StepDisplay } from "./StepDisplay";
import { StepDone } from "./StepDone";
import { StepInstances } from "./StepInstances";
import { StepRail } from "./StepRail";
import { StepStats } from "./StepStats";
import { type StepId, type StepProps, useSetupState } from "./useSetupState";
import { buttonClass } from "../components/ui/Button";
import { useSettingsPatch } from "../settings/useSettingsPatch";

type StepView = (props: StepProps) => ReactElement;

/** Total, not Partial: every id in SETUP_STEPS has a view, and the compiler is what says
 * so. Adding a step to the rail without writing it now fails typecheck. */
const STEP_VIEWS: Record<StepId, StepView> = {
  bluestacks: StepBlueStacks,
  instances: StepInstances,
  display: StepDisplay,
  stats: StepStats,
  done: StepDone,
};

export function Setup() {
  const settingsPatch = useSettingsPatch();
  const setup = useSetupState(settingsPatch);
  const View = STEP_VIEWS[setup.step];

  return (
    <div className="min-h-screen bg-ground text-text">
      <header
        data-testid="setup-bar"
        className="flex h-12 items-center justify-between gap-2 border-b border-line px-4"
      >
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[2px] bg-accent" />
          <span className="text-[15px] font-semibold tracking-tight">brawlfarm</span>
        </div>
        {/* Everything is saved as each step goes, so leaving loses nothing. */}
        <Link to="/" className={buttonClass("secondary", "sm")}>
          Leave setup
        </Link>
      </header>

      <main className="mx-auto w-full max-w-[930px] px-4 pb-16 pt-8 min-[820px]:grid min-[820px]:grid-cols-[180px_minmax(0,1fr)] min-[820px]:gap-8">
        <div className="mb-6 min-[820px]:mb-0">
          <StepRail index={setup.index} done={setup.done} onGo={setup.go} />
        </div>
        <section className="min-w-0">
          {settingsPatch.sectionErrors.map((line) => (
            <p key={line} className="mb-2 text-[12px] text-bad">
              {line}
            </p>
          ))}
          {setup.ready && <View setup={setup} />}
        </section>
      </main>
    </div>
  );
}
