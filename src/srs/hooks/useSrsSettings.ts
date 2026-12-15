import type { Settings } from "@/settings/model";
import { prepareRwkv, srsClient } from "@/srs/client";
import type { Responses } from "@/srs/contracts";
import { useEffect, useState } from "react";
import { optimizeFsrs } from "@/srs/optimize";
import { useSrsProgress } from "@/srs/progress";

export function useSrsSettings({
  settings,
  onError,
}: {
  settings: Settings;
  onError: (message: string) => void;
}) {
  const [working, setBusy] = useState(false);
  // Work started before this page was opened again still counts.
  const progress = useSrsProgress();
  const busy = working || !!progress;
  const [status, setStatus] = useState<Responses["rwkvStatus"]>();
  const [bands, setBands] = useState(settings.retentionBands);
  useEffect(() => setBands(settings.retentionBands), [settings.retentionBands]);
  useEffect(() => {
    void srsClient({ action: "rwkvStatus" })
      .then(setStatus)
      .catch((error) => onError(error.message));
  }, [settings.algorithm, settings.rolloverHour]);
  async function task(work: () => Promise<void>) {
    setBusy(true);
    onError("");
    try {
      await work();
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function prepare() {
    const status = await srsClient({ action: "rwkvStatus" });
    setStatus(status.ready ? status : await prepareRwkv());
  }

  const optimize = () => optimizeFsrs(settings);

  return { busy, progress, status, bands, setBands, task, prepare, optimize };
}
