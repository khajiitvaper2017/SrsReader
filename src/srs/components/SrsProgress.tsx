import { TaskAlerts } from "@/shared/ui/TaskAlerts";
import { useSrsProgress } from "@/srs/progress";

/** Reports optimizing, rescheduling and RWKV preparation on every page. */
export function SrsProgress() {
  const progress = useSrsProgress();
  return <TaskAlerts busy={!!progress} progress={progress} />;
}
