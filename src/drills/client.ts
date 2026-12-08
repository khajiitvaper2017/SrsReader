import type { Request } from "@/drills/contracts";
import { rpc } from "@/platform/messaging/send";

export const drillsClient = <R extends Request>(request: R) => rpc(request);
