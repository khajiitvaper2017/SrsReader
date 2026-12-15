import type { Settings } from "@/settings/model";
import { t } from "@/shared/i18n/i18n";
import { srsClient } from "@/srs/client";
import { withSrsProgress } from "@/srs/progress";
import OptimizeWorker from "@/srs/optimize.worker?worker";

class FsrsOptimizationError extends Error {
  constructor(readonly insufficient: boolean) {
    super(
      t(
        insufficient
          ? "srs_fsrs_optimization_insufficient"
          : "srs_fsrs_optimization_failed",
      ),
    );
  }
}

/** Fits FSRS parameters to the review history and saves them. */
export const optimizeFsrs = (settings: Settings) =>
  withSrsProgress(async (report) => {
    report({ phase: t("srs_fsrs_optimizing"), done: 0, total: 0 });
    const worker = new OptimizeWorker();
    try {
      const weights = await new Promise<number[]>((resolve, reject) => {
        worker.onmessage = ({ data }) => {
          if (data.type === "result") resolve(data.weights);
          else reject(new FsrsOptimizationError(data.type === "insufficient"));
        };
        worker.onerror = () => reject(new FsrsOptimizationError(false));
        worker.postMessage({
          fsrsVersion: settings.fsrsVersion,
          rolloverHour: settings.rolloverHour,
          relearningSteps: settings.relearningSteps,
        });
      });
      return await srsClient({
        action: "saveFsrsOptimization",
        model: { version: settings.fsrsVersion, weights },
        rolloverHour: settings.rolloverHour,
      });
    } finally {
      worker.terminate();
    }
  });

/**
 * Reschedules active review cards. With FSRS, parameters are optimized first;
 * too little history keeps the current parameters.
 */
export const rescheduleCards = (
  settings: Settings,
  scope: { language: string; deckId?: string },
) =>
  withSrsProgress(async (report) => {
    let optimized = false;
    if (settings.algorithm === "fsrs")
      try {
        await optimizeFsrs(settings);
        optimized = true;
      } catch (error) {
        if (!(error instanceof FsrsOptimizationError && error.insufficient))
          throw error;
      }
    let after = "";
    let count = 0;
    const phase = t("srs_rescheduling");
    report({ phase, done: 0, total: 0 });
    do {
      const result = await srsClient({ action: "reschedule", ...scope, after });
      count += result.count;
      report({ phase, done: count, total: 0 });
      after = result.cursor ?? "";
    } while (after);
    return { count, optimized };
  });
