import { notifications } from "@mantine/notifications";
import { rpc, RpcError } from "@/platform/messaging/send";
import { t } from "@/shared/i18n/i18n";
import type { Request, Responses } from "@/srs/contracts";
import { withSrsProgress } from "@/srs/progress";

const rescheduleModel = () =>
  withSrsProgress(async (report) => {
    const phase = t("srs_rescheduling");
    report({ phase, done: 0, total: 0 });
    let result: Responses["rescheduleModel"];
    do {
      result = await rpc({ action: "rescheduleModel" });
      report({ phase, done: result.count, total: 0 });
    } while (result.cursor !== null);
    if (result.skipped)
      notifications.show({
        id: "srs-fsrs-skipped",
        message: t("srs_fsrs_skipped", { count: result.skipped }),
        color: "yellow",
        role: "status",
      });
  });

export const prepareRwkv = () =>
  withSrsProgress(async (report) => {
    const phase = t("rwkv_preparing");
    report({ phase, done: 0, total: 0 });
    let status: Responses["prepareRwkv"];
    do {
      status = await rpc({ action: "prepareRwkv" });
      report({ phase, done: status.processed, total: status.total });
    } while (!status.ready);
    return status;
  });

export async function srsClient<R extends Request>(
  request: R,
): Promise<Responses[R["action"]]> {
  while (true) {
    try {
      const result = await rpc(request);
      if (
        request.action === "activateAlgorithm" ||
        request.action === "saveFsrsOptimization"
      )
        await rescheduleModel();
      return result;
    } catch (error) {
      if (
        !(error instanceof RpcError) ||
        !["RWKV_NOT_READY", "SRS_RESCHEDULE_REQUIRED"].includes(
          error.code ?? "",
        )
      )
        throw error;
      if (error.code === "SRS_RESCHEDULE_REQUIRED") {
        await rescheduleModel();
        continue;
      }
      await prepareRwkv();
    }
  }
}
