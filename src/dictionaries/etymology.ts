import type { Meaning } from "@/dictionaries/model";

/** A compound or derivation part named by a dictionary's etymology. */
export type EtymologyPart = { term: string; affix: boolean };

/** Texts of one section in Wiktionary dictionary entries, in meaning order. */
export function sectionTexts(
  meanings: Pick<Meaning, "definitions">[],
  section: "Etymology" | "Grammar",
) {
  const texts: string[] = [];
  const text = (value: unknown): string =>
    typeof value === "string"
      ? value
      : Array.isArray(value)
        ? value.map(text).join("")
        : value && typeof value === "object"
          ? text((value as { content?: unknown }).content)
          : "";
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      const node = value as { data?: { content?: unknown }; content?: unknown };
      if (node.data?.content === `${section}-content`) {
        const found = text(node.content).trim();
        if (found && !texts.includes(found)) texts.push(found);
      } else visit(node.content);
    }
  };
  for (const meaning of meanings)
    for (const definition of meaning.definitions)
      if (typeof definition === "object" && !Array.isArray(definition))
        visit(definition);
  return texts;
}

const word = /^-?[\p{L}\p{M}]+-?$/u;
// Verb prefixes and particles that etymologies sometimes write without a
// hyphen ("ver + sorgen", "für + Sorge"); they are not taught as words.
const prefixes = new Set(
  (
    "ab an auf aus be bei da dar durch ein emp ent er fort für ge gegen " +
    "her hin hinter los miss mit nach ob über um un unter ur ver vor " +
    "voran voraus vorbei weg wider wieder zer zu zurück zusammen"
  ).split(" "),
);
const affix = (term: string, index = 1) =>
  term.startsWith("-") ||
  term.endsWith("-") ||
  (index === 0 && prefixes.has(term));
// Words that only describe the parts in German Wiktionary etymologies.
const describing = new Set(
  (
    "der die das dem den des ein eine einem einen einer eines als " +
    "Substantiv Substantive Substantiven Substantivs Verb Verben Verbs " +
    "Adjektiv Adjektive Adjektiven Adjektivs Adverb Adverbien Adverbs " +
    "Präposition Präpositionen Partikel Pronomen Numerale Zahlwort Zahlworts " +
    "Kardinalzahl Ordinalzahl Konjunktion Interjektion Stamm Stammes Stamms " +
    "Wort Wortes Worts Wortstamm Wortstamms Verbstamm Verbstamms Nachnamen " +
    "Nachname Vornamen Vorname Eigennamen Eigenname Fugenelement " +
    "Fugenelements Fugenlaut Gleitlaut Gleitlauts Verbzusatz gebundenen " +
    "gebundene Lexem Lexems Präfix Präfixes Suffix Suffixes Derivatem " +
    "Ableitungsmorphem Derivationssuffix Konfix Konfixes Präfixoid Suffixoid " +
    "Nomen von interfix"
  ).split(" "),
);
// Chunks naming a bound element, which is not taught as a word.
const bound =
  /\b(?:Partikel\b.*\bVerbzusatz|Fugenelement|Fugenlaut|Gleitlaut|Präfix|Suffix|Derivatem|Ableitungsmorphem|Derivationssuffix|Konfix)/u;

function chunkTerm(
  chunk: string,
  index: number,
): { term: string; affix: boolean } | undefined {
  const terms = chunk
    .split(/\s+/u)
    .filter((term) => term && !describing.has(term));
  if (terms.length !== 1) return;
  const term = terms[0]!;
  return { term, affix: affix(term, index) || bound.test(chunk) };
}

function plain(text: string) {
  return (
    text
      .replace(/[\u200e\u200f]/gu, "")
      .replace(/\[\d+\]/gu, "")
      // "dem Stamm „Pfarr“ des Substantivs Pfarre" names the word last.
      .replace(/\bStamm\s+„[^“]*“/gu, "Stamm")
      // Multi-word German glosses („einen Verschlusslaut …“).
      .replace(/\s*„[^“]*\s[^“]*“/gu, "")
      .replace(/\s*\([^()]*\)/gu, "")
      // English glosses (“room”) go; German quotes mark the parts themselves.
      .replace(/\s*“[^”„]*”/gu, "")
      .replace(/[„“”"‚‘’']/gu, "")
  );
}

/** "Determinativkompositum, zusammengesetzt aus X und Y sowie dem Fugenelement -s" */
function germanCompound(text: string) {
  const body = text
    .match(
      /(?:[Kk]ompositum|Zusammensetzung|gebildet)\b[^.;:]*?\b(?:aus|von|der)\s+([^.;:]+)/u,
    )?.[1]
    ?.trim();
  if (!body) return;
  const parts = [];
  for (const chunk of body.split(/,\s*|\s+(?:und|sowie|mit)\s+/u)) {
    const part = chunkTerm(chunk, parts.length);
    if (!part) return;
    parts.push(part);
  }
  return parts;
}

/** "Derivation zum Verb stürmen mit dem Derivatem er-" */
function germanDerivation(text: string) {
  const match = text.match(
    /\b(?:Ableitung|Derivation)\b[^.;:]*?\b(?:zum|zur|vom|von|des|aus)\s+([^.;:]+?)\s+mit\s+(?:(?:dem|der)\s+)?(?:Derivatem|Präfix|Präfixoid|Suffix|Suffixoid|Ableitungsmorphem|Derivationssuffix)\s+(-?[\p{L}\p{M}]+-?)/u,
  );
  const base = match?.[1]?.split(/\s+/u).at(-1);
  const bound = match?.[2];
  if (!base || !bound || !affix(bound)) return;
  // The text names the base first; a prefix is spelled before it.
  const parts = [
    { term: base, affix: false },
    { term: bound, affix: true },
  ];
  return bound.endsWith("-") ? parts.reverse() : parts;
}

/** Every "X + Y" chain, such as "By surface analysis, persönlich + -keit". */
function plusChains(text: string) {
  return [
    ...text.matchAll(
      /(?<![\p{L}\p{M}*-])-?[\p{L}\p{M}]+-?(?:\s*\+\s*-?[\p{L}\p{M}]+-?(?![\p{L}\p{M}]))+/gu,
    ),
  ].map(([chain]) =>
    chain
      .split(/\s*\+\s*/u)
      .map((term, index) => ({ term, affix: affix(term, index) })),
  );
}

const fold = (term: string) =>
  term
    .toLocaleLowerCase("de")
    .replaceAll("ä", "a")
    .replaceAll("ö", "o")
    .replaceAll("ü", "u")
    .replaceAll("ß", "ss")
    .replace(/^-|-$/gu, "");
const stem = (term: string) => {
  const folded = fold(term);
  if (folded.length > 4) return folded.replace(/(?:en|n|e)$/u, "");
  return folded.length === 4 ? folded.replace(/e$/u, "") : folded;
};

/** Whether the parts spell the word in order, allowing linking elements. */
function spells(parts: EtymologyPart[], lemma: string) {
  if (parts.length < 2 || !parts.every(({ term }) => word.test(term)))
    return false;
  if (!parts.some((part) => !part.affix)) return false;
  const folded = fold(lemma).replaceAll("-", "");
  if (parts.some(({ term }) => fold(term) === folded)) return false;
  // The next part may reuse an ending the stem dropped (Seide + -en).
  let position = 0;
  let reached = 0;
  let last = "";
  for (const [index, { term }] of parts.entries()) {
    const whole = fold(term);
    const core = stem(term);
    if (!core) return false;
    const at = folded.indexOf(core, position);
    // A linking element (Fugenelement -s) may be listed after the words.
    if (at < 0 && index && term.startsWith("-") && core.length <= 2) continue;
    if (at < 0 || (index === 0 && at !== 0)) return false;
    position = at + core.length;
    reached = Math.max(
      reached,
      folded.startsWith(whole, at) ? at + whole.length : position,
    );
    last = whole;
  }
  return reached === folded.length || folded.endsWith(last);
}

/**
 * Reads parts from an etymology such as "Verhör + Raum", "ent- + tarnen" or
 * "Determinativkompositum aus den Substantiven Verhör und Raum". Accepts them
 * only when they spell the word in order, which rules out historical forms
 * ("From Middle High German …") and unrelated notes.
 */
export function germanEtymologyParts(
  text: string,
  lemma: string,
): EtymologyPart[] | undefined {
  const cleaned = plain(text);
  return [
    germanCompound(cleaned),
    germanDerivation(cleaned),
    ...plusChains(cleaned),
  ].find((parts): parts is EtymologyPart[] => !!parts && spells(parts, lemma));
}

/** The first etymology in these meanings that names the word's parts. */
export function germanCompoundEtymology(
  meanings: Pick<Meaning, "definitions">[],
  lemma: string,
) {
  for (const text of sectionTexts(meanings, "Etymology")) {
    const parts = germanEtymologyParts(text, lemma);
    if (parts) return parts;
  }
}
