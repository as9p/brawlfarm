/**
 * The route at /. A farm of one has nothing to compare, so home is that instance's own
 * page; from two instances it is the board. No instances and a list that failed are the
 * board's to say. Until the first list arrives neither page is drawn, so a farm of one
 * never flashes the board's header on the way to its instance.
 */
import { useInstances } from "../api/useInstances";
import { PanelSkeleton } from "../components/ui/PanelSkeleton";
import { Fleet } from "../fleet/Fleet";
import { InstanceView } from "../instance/Instance";

export function Home() {
  const { data, isPending, isError } = useInstances();
  if (isPending && !isError) {
    return (
      <div className="p-4">
        <PanelSkeleton label="the farm" rows={6} />
      </div>
    );
  }
  const only = data?.length === 1 ? data[0] : undefined;
  if (only !== undefined) return <InstanceView name={only.name} />;
  return <Fleet />;
}
