import { guessLanguage } from "@/languages/guess";

const gutenbergMarker =
  /^[^\S\n]*\*{3}[^\S\n]*(START|END) OF (?:THE|THIS) PROJECT GUTENBERG[^\n]*?\*{3}[^\S\n]*$/gimu;

export function miningText(text: string, language: string) {
  text = text.replace(/\r\n?/gu, "\n");
  const markers = [...text.matchAll(gutenbergMarker)];
  const start = markers.find((marker) => marker[1]?.toUpperCase() === "START");
  const end = markers.find(
    (marker) =>
      marker[1]?.toUpperCase() === "END" && marker.index > (start?.index ?? -1),
  );
  const prose = text.slice(
    start ? start.index + start[0].length : 0,
    end?.index,
  );
  return prose
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>]+/giu, " ")
    .split(/\n[^\S\n]*\n+|\u2029/gu)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => {
      if (!paragraph) return false;
      const detected = paragraph.length >= 40 ? guessLanguage(paragraph) : null;
      return (
        !detected ||
        detected === language ||
        (detected === "no" && (language === "nb" || language === "nn"))
      );
    })
    .join("\u2029");
}
