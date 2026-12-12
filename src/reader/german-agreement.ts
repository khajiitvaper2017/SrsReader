import type { LookupResult, LookupWord } from "@/dictionaries/model";
import { dictionaryTagValues } from "@/dictionaries/grammar-tags";
import { nounSenseGenders } from "@/dictionaries/german-ranking";
import { article as isArticle, verb } from "@/reader/german-inflection";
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
  if (
    /^(?:k?ein|mein|dein|sein|ihr|unser|eur)er?$/u.test(article) ||
    article === "zur"
  )
    return ["Fem"];
  if (/^(?:k?ein|mein|dein|sein|ihr|unser|euer)$/u.test(article)) {
    if (adjective.endsWith("er")) return ["Masc"];
    if (adjective.endsWith("es")) return ["Neut"];
  }
  if (/^(?:ins|ans|aufs)$/u.test(article)) return ["Neut"];
  if (
    /^(?:dem|des|im|am|beim|vom|zum|(?:k?ein|mein|dein|sein|ihr|unser|eur)e[ms])$/u.test(
      article,
    )
  )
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
    (isArticle.test(words[j - 1]!.term) ||
      /^(?:im|am|zur|zum|beim|vom|ins|ans|aufs)$/iu.test(words[j - 1]!.term)) &&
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
  // A bare "der" is ambiguous. Require a clause-initial subject
  // and a singular predicate ("Der Band steht", "Der See ist").
  if ((article === "die" || article === "der") && !adjective) {
    const next = words[i + 1];
    if (next && !text.slice(word.end, next.start).trim()) {
      const predicate = matches.get(next.term)?.words.find(verb);
      if (
        article === "die" &&
        (/^(?:sind|waren|haben|hatten|werden|wurden)$/u.test(next.term) ||
          predicate?.forms.some((label) => label.includes("person plural")) ||
          (predicate?.lemma === next.term && /en$/u.test(next.term)))
      )
        return;
      if (
        article === "der" &&
        !allowed.length &&
        (!before ||
          /[.!?;:\u2029]/u.test(text.slice(before.end, determiner.start))) &&
        (/^(?:ist|war|hat|hatte|wird|wurde)$/u.test(next.term) ||
          predicate?.forms.some(
            (label) =>
              label.includes("third-person singular") ||
              (label === "present" && next.term.endsWith("t")),
          ))
      )
        allowed.push("Masc");
    }
  }
  if (!allowed.length) return;
  const genders = new Set(noun.meanings.flatMap(nounSenseGenders));
  if (genders.size < 2) return;
  const possible = allowed.filter((g) => genders.has(g));
  if (possible.length === 1) return possible[0];
}
