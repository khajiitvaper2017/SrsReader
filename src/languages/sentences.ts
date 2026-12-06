const segmenters = new Map<string, Intl.Segmenter>();
const lineBreakRun =
  /(?:\r\n|[\r\n\u2028])(?:[^\S\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028]))*/gu;

export function sentenceTranslationText(sentence: string) {
  return sentence
    .replace(/[^\S\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029])\s*/gu, " ")
    .trim();
}

export function sentenceSegments(text: string, language: string) {
  let segmenter = segmenters.get(language);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(language, { granularity: "sentence" });
    segmenters.set(language, segmenter);
  }
  // Treat single line breaks as spacing. Keep blank lines and paragraph
  // separators, and preserve offsets into the original reader text.
  const input = text.replace(lineBreakRun, (run) =>
    run.length === 1 || run === "\r\n" ? " ".repeat(run.length) : run,
  );
  const segments = segmenter.segment(input);
  const original = ({ index, segment }: Intl.SegmentData) => ({
    index,
    segment: text.slice(index, index + segment.length),
  });
  return {
    *[Symbol.iterator]() {
      for (const part of segments) yield original(part);
    },
    containing(index: number) {
      const part = segments.containing(index);
      return part && original(part);
    },
  };
}
