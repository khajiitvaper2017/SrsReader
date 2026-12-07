import { startReader } from "@/reader/controller";
import { listenForMiningCapture } from "@/mining/source";
import { listenForAsbplayerLines } from "@/reader/asbplayer";
import { defineContentScript } from "wxt/utils/define-content-script";

export default defineContentScript({
  matches: ["http://*/*", "https://*/*"],
  allFrames: true,
  runAt: "document_idle",
  main(ctx) {
    listenForMiningCapture(ctx);
    listenForAsbplayerLines(ctx);
    startReader(ctx);
  },
});
