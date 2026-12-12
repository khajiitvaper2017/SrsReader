import type { LookupResult, LookupWord } from "@/dictionaries/model";
import { dictionaryTagValues } from "@/dictionaries/grammar-tags";
import { nounSenseGenders } from "@/dictionaries/german-ranking";
import type { NounGender } from "@/cards/model";
import type { ScanToken } from "@/reader/german-context";

// "der alte See" is nominative, "an der rauen See" is dative.
// Bare "der" can also introduce a genitive or an indirect object.
function agreement(
  article: string,
  adjective: string,
  before: string,
): NounGender[] {
  if (article === "das") return ["Neut"];
  if (article === "die") return adjective.endsWith("en") ? [] : ["Fem"];
  if (article === "der") {
    if (adjective.endsWith("e")) return ["Masc"];
    if (
      adjective.endsWith("en") ||
      /^(?:an|auf|aus|bei|in|mit|nach|von|zu|vor|hinter|unter|über|neben|zwischen)$/iu.test(
        before,
      ) ||
      /^\p{Lu}/u.test(before)
    )
      return ["Fem"];
    return [];
  }
  if (
    article === "den" ||
    /^(?:k?ein|mein|dein|sein|ihr|unser|eur)en$/u.test(article)
  )
    return ["Masc"];
  if (/^(?:k?ein|mein|dein|sein|ihr|unser|eur)e$/u.test(article))
    return ["Fem"];
  if (/^(?:k?ein|mein|dein|sein|ihr|unser|euer)$/u.test(article)) {
    if (adjective.endsWith("er")) return ["Masc"];
    if (adjective.endsWith("es")) return ["Neut"];
  }
  if (/^(?:ins|ans|aufs)$/u.test(article)) return ["Neut"];
  if (/^(?:dem|des|im|am|beim|vom|zum)$/u.test(article))
    return ["Masc", "Neut"];
  return [];
}

// A hint orders definitions only. Keep it out of card identity and leave
// ambiguous readings (e.g. "dem Schild") in their dictionary order.
export function germanSenseGender(
  noun: LookupWord,
  text: string,
  words: ScanToken[],
  i: number,
  matches: Map<string, LookupResult>,
) {
  const word = words[i]!;
  if (
    !i ||
    noun.lemma !== word.term ||
    noun.meanings.length < 2 ||
    !/^\p{Lu}/u.test(word.term)
  )
    return;
  let j = i - 1;
  let determiner = words[j]!;
  let adjective = "";
  if (
    j > 0 &&
    /^\p{Ll}+(?:e|en|es|er)$/u.test(determiner.term) &&
    /^(?:der|die|das|den|dem|des|ein|mein|dein|sein|ihr|unser|kein|eine)$/iu.test(
      words[j - 1]!.term,
    ) &&
    matches
      .get(determiner.term)
      ?.words.some((w) =>
        dictionaryTagValues(w.meanings, "UPOS").includes("ADJ"),
      )
  ) {
    adjective = determiner.term;
    determiner = words[--j]!;
  }
  const article = determiner.term.toLowerCase();
  // "die Leiter" can be a ladder or several directors. A following
  // plural verb rules out singular agreement with the article.
  const next = words[i + 1];
  if (
    article === "die" &&
    !adjective &&
    next &&
    !text.slice(word.end, next.start).trim() &&
    (/^(?:sind|waren|haben|hatten|werden|wurden)$/u.test(next.term) ||
      matches
        .get(next.term)
        ?.words[0]?.forms.some((label) => label.includes("person plural")))
  )
    return;
  const before = words[j - 1];
  if (/[^\p{L}\p{M}\s]|\u2029/u.test(text.slice(determiner.end, word.start)))
    return;
  const allowed = agreement(
    article,
    adjective,
    before && !text.slice(before.end, determiner.start).trim()
      ? before.term
      : "",
  );
  if (!allowed.length) return;
  const genders = new Set(noun.meanings.flatMap(nounSenseGenders));
  if (genders.size < 2) return;
  const possible = allowed.filter((g) => genders.has(g));
  if (possible.length === 1) return possible[0];
}
