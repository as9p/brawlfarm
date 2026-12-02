/**
 * Start all and Stop all for the board header.
 *
 * Each fires one request per instance in parallel; there is no fleet-wide route, and
 * inventing one in the client would hide a partial failure.
 */
import { useQueryClient } from "@tanstack/react-query";

import { startInstance, stopInstance } from "../api/instances";
import { queryKeys } from "../api/queries";
import type { InstancePayload } from "../api/types";
import { Button } from "../components/ui/Button";
import { plural } from "../lib/format";
import { STOPPABLE_STATES } from "../lib/states";
import { failureMessage, toast } from "../lib/toast";

export function FleetActions({ fleet }: { fleet: InstancePayload[] }) {
  const client = useQueryClient();
  const running = fleet.filter((inst) => STOPPABLE_STATES.has(inst.state));

  const refresh = () => {
    void client.invalidateQueries({ queryKey: queryKeys.instances() });
  };

  /** One instance refusing fails the whole fan-out: nothing is announced until every
   * request has settled, and the rejection speaks the ApiError's own detail so a partial
   * failure is not mistaken for a fleet that started. */
  const failed = (failure: unknown) => {
    toast(failureMessage(failure));
  };

  const onStartAll = () => {
    void Promise.all(fleet.map((inst) => startInstance(inst.name)))
      .then(() => {
        refresh();
        toast(`Starting ${plural(fleet.length, "instance")}`);
      })
      .catch(failed);
  };

  const onStopAll = () => {
    // The names are read before the requests go out. By the time the undo is pressed the
    // poll has moved every one of them to stopping, so starting the whole fleet again
    // would also start the instances that were not running when the button was pressed.
    const wasRunning = running.map((inst) => inst.name);
    void Promise.all(fleet.map((inst) => stopInstance(inst.name)))
      .then(() => {
        refresh();
        toast(`Stopping ${plural(fleet.length, "instance")} after their matches`, {
          tone: "ok",
          undo: async () => {
            try {
              await Promise.all(wasRunning.map((name) => startInstance(name)));
              refresh();
            } catch (failure) {
              // The undo's own failure is the last word: a second offer to put it back
              // is a loop the reader has to click their way out of.
              toast(failureMessage(failure), { tone: "bad" });
            }
          },
        });
      })
      .catch(failed);
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        disabled={running.length === fleet.length}
        disabledReason="Everything is running"
        onClick={onStartAll}
      >
        Start all
      </Button>
      <Button
        variant="secondary"
        size="sm"
        disabled={running.length === 0}
        disabledReason="Nothing is running"
        onClick={onStopAll}
      >
        Stop all
      </Button>
    </>
  );
}
