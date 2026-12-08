import type { Request } from "@/drills/contracts";
import { drillItems, recordDrillAnswer } from "@/drills/generate";
import type { Settings } from "@/settings/model";

export const handleDrills = execute;
async function execute(request: Request, settings: Settings) {
  switch (request.action) {
    case "drillItems":
      return drillItems(request, settings);
    case "drillAnswer":
      return recordDrillAnswer(request);
  }
}
