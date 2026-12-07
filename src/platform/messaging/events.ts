import type { ScanSpan } from "@/reader/scan";
import type { Occurrence } from "@/languages/analysis";
import type { WordStateUpdate } from "@/vocabulary/state";
import type { ScanResult } from "@/reader/contracts";

export type ChangeScope =
  | "collection"
  | "vocabulary"
  | "settings"
  | "dictionaries"
  | "dictionaryVisibility"
  | "srs"
  | "sync";
export type ChangeMessage = {
  event: "changed";
  scope: ChangeScope;
  word?: WordStateUpdate & {
    id: string;
    hiddenDictionaries?: string[];
    expandedDictionaries?: string[];
  };
};
type ParsedMessage = {
  event: "parsed";
  term: string;
  language: string;
  candidates: ScanSpan["candidates"];
  encounterKey: string;
};
type FrameMessage = { event: "closeLookup" };
type ParsedOccurrenceMessage = {
  event: "parsedOccurrence";
  language: string;
  occurrence: Occurrence;
  candidates: ScanSpan["candidates"];
  encounterKey: string;
};
export type ScanWarning = (
  message: string,
  details: Record<string, unknown>,
) => void;

export const logScanWarning: ScanWarning = (message, details) =>
  console.warn(`[SrsReader] ${message}`, details);

export type RuntimeEvent =
  | ChangeMessage
  | ParsedMessage
  | ParsedOccurrenceMessage
  | FrameMessage
  | { event: "scanWarning"; message: string; details: Record<string, unknown> }
  | { event: "scanResult"; session: string; text: string; result: ScanResult }
  | { event: "asbplayerSubtitle"; sentence: string };
