import { useCallback, useEffect, useRef, useState } from "react";
import { useChanges } from "@/shared/hooks/useChanges";
import { useSettings } from "@/settings/hooks/useSettings";
import { srsClient } from "@/srs/client";
import type { Responses } from "@/srs/contracts";
import { dayStart, studyDay } from "@/srs/study-day";

export function useStudyOverview(enabled: boolean) {
  const [{ rolloverHour }] = useSettings();
  const [overview, setOverview] = useState<Responses["studyOverview"]>();
  const [error, setError] = useState("");
  const revision = useRef(0);
  const load = useCallback(() => {
    if (!enabled) return;
    const request = ++revision.current;
    void srsClient({ action: "studyOverview" })
      .then((value) => {
        if (request !== revision.current) return;
        setOverview(value);
        setError("");
      })
      .catch((failure: Error) => {
        if (request === revision.current) setError(failure.message);
      });
  }, [enabled]);
  useChanges(load, [
    "vocabulary",
    "srs",
    "settings",
    "dictionaries",
    "collection",
  ]);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(timer);
      load();
      const now = Date.now();
      const rollover = dayStart(studyDay(now, rolloverHour) + 1, rolloverHour);
      timer = setTimeout(refresh, Math.min(60000, rollover - now));
    }
    function resumed() {
      if (!document.hidden) refresh();
    }
    refresh();
    document.addEventListener("visibilitychange", resumed);
    return () => {
      revision.current++;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resumed);
    };
  }, [enabled, load, rolloverHour]);
  return { overview, error };
}
