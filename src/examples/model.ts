import type { ReadingContext } from "@/vocabulary/model";
import type { OccurrenceGrammar } from "@/languages/analysis";

export type SentenceExample = ReadingContext & { grammar?: OccurrenceGrammar };

// The stored index contains this many positions at most per token.
export const exampleIndexLimit = 8;

export type Corpus = {
  sentences: [number, string, string][];
  index: Record<string, number[]>;
};

export type Example = { id: number; author: string; context: ReadingContext };
export type ExamplesResult = { installed: boolean; examples: Example[] };
