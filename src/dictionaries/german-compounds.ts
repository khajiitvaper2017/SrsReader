import {
  meaningTags,
  isProperNameMeaning,
  type LookupResult,
  type LookupWord,
} from "@/dictionaries/model";
import {
  folded,
  germanHyphenatedCompounds,
  hasGermanSuspensionHyphen,
  normalize,
  swissGermanSpelling,
} from "@/languages/text";

type GermanCompoundPart = { term: string; start: number; end: number };

// Inflection belongs to the head. Keep the linking letters and the
// spelling of the modifier intact (Preisveränderungen → Preisveränderung).
export function germanCompoundLemma(
  surface: string,
  parts: GermanCompoundPart[],
) {
  const last = parts.at(-1)!;
  const head = last.term.replace(/^-/, "");
  const initial =
    !last.start || /[-‐‑(]/u.test(surface[last.start - 1]!)
      ? head[0]!.toLocaleUpperCase("de")
      : head[0]!.toLocaleLowerCase("de");
  return surface.slice(0, last.start) + initial + head.slice(1);
}

export function followsGermanTitle(before: string) {
  return /(?:^|\s)(?:Herrn?|Frau|Dr\.|Prof\.)(?:[ \t]+\p{Lu}\p{Ll}+)?[ \t]+$/u.test(
    before,
  );
}

type GermanCompoundMatch = {
  lemma?: string;
  inflectedHead?: string;
  pluralStem?: string;
  adjective?: string;
  modifier?: string;
  affix?: string;
  stem?: string;
  verb?: string;
};

function* splitGermanCompound(
  term: string,
  lemmas: Map<string, GermanCompoundMatch>,
  automatic: boolean,
): Generator<string[], GermanCompoundPart[]> {
  if (
    !/^[\p{L}\p{M}]+$/u.test(term) &&
    germanHyphenatedCompounds(term).next().value?.[0] !== term
  )
    return [];
  const letters = [...term.matchAll(/[\p{L}\p{M}]/gu)];
  if (letters.length < 4 || letters.length > 60) return [];
  const word = letters.map(([letter]) => letter);
  const suspended = hasGermanSuspensionHyphen(term);
  const startsAt = letters.map(({ index }) =>
    term[index - 1] === "[" ? index - 1 : index,
  );
  const endsAt = letters.map(({ 0: letter, index }) => {
    const end = index + letter.length;
    return term[end] === "]" ? end + 1 : end;
  });
  const hyphens = startsAt.flatMap((start, index) =>
    /[-‐‑]/u.test(term[start - 1] ?? "") ? [index] : [],
  );
  // Omit short and bound fragments that an automatic scan would discard.
  const inferred = automatic && !hyphens.length && !suspended;
  const minimum = inferred ? 3 : 2;
  // Short fragments can be syllable breaks, as in don-au.
  const preferred = new Set(
    hyphens.filter(
      (index, i) =>
        index - (hyphens[i - 1] ?? 0) >= 3 &&
        (hyphens[i + 1] ?? word.length) - index >= 3,
    ),
  );
  const boundaryCount = [0];
  for (let index = 0; index < word.length; index++)
    boundaryCount.push(boundaryCount[index]! + Number(preferred.has(index)));
  const partCost = word.length + 1;
  const crossingCost = partCost ** 2;

  const noun = (letters: string[]) =>
    letters[0]!.toLocaleUpperCase("de") + letters.slice(1).join("");
  type Edge = {
    part: string;
    end: number;
    linked?: boolean;
    adjective?: boolean;
    affix?: boolean;
    caseFallback?: boolean;
  };
  const edges: Edge[][] = Array.from({ length: word.length }, () => []);
  function addEdges(start: number, end: number, limit: number) {
    const part = normalize(noun(word.slice(start, end)));
    const caseFallback =
      (start === 0 ||
        preferred.has(start) ||
        (!hyphens.length &&
          end === word.length &&
          /^\p{Ll}$/u.test(word[0]!))) &&
      (end === word.length || preferred.has(end)) &&
      /^\p{Ll}$/u.test(word[start]!);
    const choices: Edge[] = [{ part, end, caseFallback }];
    if (start > 0 && !inferred)
      choices.push({
        part: "-" + folded(word.slice(start, end).join(""), "de"),
        end,
        affix: true,
      });
    edges[start]!.push(...choices);
    if (end < word.length)
      edges[start]!.push({
        part: folded(word.slice(start, end).join(""), "de"),
        end,
        adjective: true,
        caseFallback: true,
      });
    for (const linker of ["s", "es", "n", "en"]) {
      const next = end + linker.length;
      if (next <= limit && word.slice(end, next).join("") === linker)
        edges[start]!.push(
          ...choices.map((choice) => ({ ...choice, end: next, linked: true })),
        );
    }
  }
  for (let split = minimum; split <= word.length - minimum; split++) {
    addEdges(0, split, word.length - minimum);
    addEdges(split, word.length, word.length);
    edges[0]!.push({
      part: folded(word.slice(0, split).join(""), "de") + "-",
      end: split,
      affix: true,
    });
    if (suspended)
      for (const linker of ["s", "es", "n", "en"]) {
        const end = word.length - linker.length;
        if (end > split && word.slice(end).join("") === linker)
          addEdges(split, end, word.length);
      }
    if (
      !hyphens.length &&
      /^\p{Ll}$/u.test(word[0]!) &&
      /^\p{Ll}$/u.test(word[split]!)
    )
      edges[split]!.push({
        part: normalize(word.slice(split).join("")),
        end: word.length,
        adjective: true,
      });
  }

  // Explicitly separated lowercase adjectives keep their spelling and may be inflected.
  if (hyphens.length) {
    let chunkStart = 0;
    for (const end of [...hyphens, word.length]) {
      if (end - chunkStart >= 3 && /^\p{Ll}$/u.test(word[chunkStart]!))
        edges[chunkStart]!.push({
          part: normalize(word.slice(chunkStart, end).join("")),
          end,
          adjective: true,
        });
      chunkStart = end;
    }
  }

  // A suspended stem may be a single noun, with a linking ending before the dash.
  if (suspended) {
    for (let end = word.length - 2; end <= word.length; end++)
      addEdges(0, end, word.length);
  }

  // Two-part compounds need only prefix and suffix lookups.
  const starts = edges[0]!;
  yield edges.flatMap((choices) => choices.map(({ part }) => part));

  function bestSplit() {
    const best: (
      { score: number; paths: GermanCompoundPart[][] } | undefined
    )[] = [{ score: 0, paths: [[]] }];
    for (const [start, choices] of edges.entries()) {
      const prefix = best[start];
      if (!prefix) continue;
      for (const {
        part,
        end,
        linked,
        adjective,
        affix,
        caseFallback,
      } of choices) {
        const match = lemmas.get(part);
        const inflectedHead =
          end === word.length ? match?.inflectedHead : undefined;
        const lemma = affix
          ? match?.affix
          : adjective
            ? end < word.length
              ? match?.modifier
              : match?.adjective
            : ((end < word.length ? match?.pluralStem : undefined) ??
              match?.lemma ??
              (end < word.length ? match?.stem : match?.verb) ??
              inflectedHead);
        if (!lemma) continue;
        const crossed = boundaryCount[end]! - boundaryCount[start + 1]!;
        const score =
          prefix.score +
          crossed * crossingCost +
          partCost +
          Number(
            linked ||
              (!adjective &&
                !affix &&
                !match?.lemma &&
                lemma !== match?.pluralStem),
          ) +
          Number(lemma === match?.stem) +
          Number(affix === true && part.startsWith("-")) * 2 +
          // "weggeweht" is weg + geweht, not Wegge (a bread roll) + weht.
          Number(
            !adjective &&
              !affix &&
              start === 0 &&
              end < word.length &&
              /^\p{Ll}$/u.test(word[0]!),
          ) +
          // "Hundeklappe" starts with Hund, not with the prefix "hunde-".
          Number(
            affix
              ? !!lemmas.get(noun([...part.replace(/-/gu, "")]))?.pluralStem
              : lemma !== match?.pluralStem &&
                  !!lemmas.get(folded(part, "de") + "-")?.affix,
          ) +
          Number(
            caseFallback === true &&
              (!adjective || !!lemmas.get(noun(word.slice(start, end)))?.lemma),
          );
        let target = best[end];
        if (!target || score < target.score) {
          target = { score, paths: [] };
          best[end] = target;
        }
        if (score !== target.score) continue;
        for (const path of prefix.paths) {
          const next = [
            ...path,
            {
              term: lemma,
              start: startsAt[start]!,
              end: endsAt[end - 1]!,
            },
          ];
          const previous = target.paths[0];
          if (previous) {
            const boundary = next.findIndex(
              (part, index) => part.end !== previous[index]?.end,
            );
            if (boundary >= 0) {
              // shortcut: boundary ties favor longer left parts; use context to resolve semantic ambiguity.
              if (next[boundary]!.end < previous[boundary]!.end) continue;
              target.paths = [];
            }
          }
          if (target.paths.length === 2) continue;
          if (
            !target.paths.some((other) =>
              next.every(
                (part, i) =>
                  part.term === other[i]?.term && part.end === other[i]?.end,
              ),
            )
          )
            target.paths.push(next);
          if (target.paths.length === 2) break;
        }
      }
    }
    return best[word.length];
  }

  const pairs = bestSplit();
  if (pairs && pairs.score < crossingCost)
    return pairs.paths.length === 1 ? pairs.paths[0]! : [];
  const firstInterior = Math.min(
    ...starts
      .filter(({ part, adjective, affix }) =>
        affix
          ? lemmas.get(part)?.affix
          : adjective
            ? lemmas.get(part)?.modifier
            : lemmas.get(part)?.pluralStem ||
              lemmas.get(part)?.lemma ||
              lemmas.get(part)?.stem,
      )
      .map(({ end }) => end),
  );
  const lastInterior = edges.findLastIndex((choices) =>
    choices.some(({ end, part, adjective }) => {
      const match = lemmas.get(part);
      return (
        end === word.length &&
        (adjective
          ? match?.adjective
          : match?.lemma || match?.verb || match?.inflectedHead)
      );
    }),
  );
  const interior = inferred ? 4 : 2;
  if (firstInterior + interior > lastInterior)
    return pairs?.paths.length === 1 ? pairs.paths[0]! : [];

  for (let start = firstInterior; start + interior <= lastInterior; start++) {
    for (let end = start + interior; end <= lastInterior; end++)
      addEdges(start, end, lastInterior);
  }
  yield edges.flatMap((choices) => choices.map(({ part }) => part));
  const paths = bestSplit()?.paths ?? [];
  return paths.length === 1 ? paths[0]! : [];
}

const verbTag = /^(?:v|verb)$/iu;
function hasTag(word: LookupWord, pattern: RegExp) {
  return word.meanings.some((meaning) =>
    meaningTags(meaning).some((tag) => pattern.test(tag)),
  );
}

function compoundMatch(
  part: string,
  stems: string[],
  matches: Map<string, LookupResult>,
): GermanCompoundMatch {
  const words = matches.get(part)?.words ?? [];
  const match =
    words.find((word) => word.lemma === part && word.meanings.length) ??
    words.find(
      (word) =>
        word.meanings.length &&
        swissGermanSpelling(word.lemma) === swissGermanSpelling(part),
    );
  // Every redirect must describe an inflection, not a chain of name variants.
  const inflectedHeads = new Set(
    words
      .filter(
        (word) =>
          word.meanings.length &&
          word.forms.length &&
          word.forms.every((form) =>
            /^(?:(?:genitiv|genitive) singular|(?:(?:nominativ|genitiv|dativ|akkusativ|accusativ)e?[/ ])*plural(?: (?:in)?definite)?)$/iu.test(
              form,
            ),
          ),
      )
      .map((word) => word.lemma),
  );

  // Dictionaries often lack the dative plural: Büschen is Büsche + n.
  if (!inflectedHeads.size && part.endsWith("en"))
    for (const word of matches.get(part.slice(0, -1))?.words ?? [])
      if (
        words.some(({ id }) => id === word.id) &&
        word.forms.some((form) => /\bplural\b/iu.test(form))
      )
        inflectedHeads.add(word.lemma);
  // The plates in "Terrassenplatten" are not a colloquial Platten (flat tire).
  const colloquial =
    inflectedHeads.size === 1 &&
    match?.meanings.some(
      (meaning) =>
        !isProperNameMeaning(meaning) && meaningTags(meaning).includes("col"),
    );

  const adjectives = new Set<string>();
  const modifiers = new Set<string>();
  for (const word of words) {
    if (word.lemma === part && hasTag(word, /^(?:adv|adverb)$/iu))
      modifiers.add(word.lemma);
    if (!/^\p{Ll}/u.test(part) || (word.lemma !== part && !word.forms.length))
      continue;
    if (
      hasTag(word, /^(?:adj|adjective)$/iu) ||
      (word.forms.some((form) =>
        /(?:^Partizip |^(?:present|past).*participle|Deklination|\b(?:strong|weak|mixed)\b)/iu.test(
          form,
        ),
      ) &&
        hasTag(word, verbTag))
    ) {
      adjectives.add(word.lemma);
      modifiers.add(word.lemma);
    }
  }
  const participles = part.startsWith("ge")
    ? words.filter(
        (word) => adjectives.has(word.lemma) && hasTag(word, verbTag),
      )
    : [];
  const stemLemmas = new Set<string>();
  for (const stem of stems) {
    if (part.startsWith(stem)) continue;
    const tag = stem === part + "e" ? /^(?:n|noun|s|substantiv)$/iu : verbTag;
    if (
      matches.get(stem)?.words.some(
        (word) =>
          word.lemma === stem &&
          hasTag(word, tag) &&
          // "Schreibphase" has schreiben, not the informal noun Schreibe.
          !word.meanings
            .filter(({ tags }) => tags !== "ipa")
            .every(({ tags }) => /(?:^| )(?:inf|col|ums)(?: |$)/u.test(tags)),
      )
    )
      stemLemmas.add(stem);
  }
  const key = folded(part, "de");
  const sameSpelling = (word: LookupWord) => folded(word.lemma, "de") === key;
  const affixTag = part.startsWith("-")
    ? /^(?:suf|suff|suffix)$/iu
    : /^(?:pref|prefix|präf|präfix)$/iu;
  return {
    lemma: colloquial ? undefined : match?.lemma,
    stem: stemLemmas.has(part + "e")
      ? part + "e"
      : stemLemmas.size === 1
        ? stemLemmas.values().next().value
        : undefined,

    verb: words.find((word) => sameSpelling(word) && hasTag(word, verbTag))
      ?.lemma,
    affix: words.find((word) => sameSpelling(word) && hasTag(word, affixTag))
      ?.lemma,
    // "geladene" is listed under laden and geladen, "geweht" under wehen and weh.
    adjective:
      adjectives.size === 1
        ? adjectives.values().next().value
        : ([...adjectives].find(
            (lemma) => lemma === part.replace(/e[nmrs]?$/u, ""),
          ) ?? (participles.length === 1 ? participles[0]!.lemma : undefined)),
    modifier:
      modifiers.size === 1 ? modifiers.values().next().value : undefined,
    inflectedHead:
      inflectedHeads.size > 1 ? part : inflectedHeads.values().next().value,

    // Only strip a plural ending attested by the dictionary (Blasen, Kinder, Hunde).
    pluralStem:
      words.find(
        (word) =>
          word.meanings.length &&
          ["n", "er", "e"].some((ending) => word.lemma + ending === part) &&
          word.forms.some((form) => /\bplural\b/iu.test(form)),
      )?.lemma ?? (inflectedHeads.size > 1 ? part : undefined),
  };
}

// A lookup can show a speculative decomposition. An automatic scan turns
// *every* piece into a word, so each one must stand on its own. Hyphens
// supply explicit boundaries, including short words and suspended stems.
function supportedSplit(
  surface: string,
  parts: GermanCompoundPart[],
  lexical: Set<string>,
) {
  if (!parts.length) return false;
  if (
    /[-‐‑]/u.test(surface) &&
    parts.some(({ start, end }) =>
      /^(?:der|des|die|das|dem|den|und|oder|von|zu)$/u.test(
        surface.slice(start, end),
      ),
    )
  )
    return false;
  if (
    /[-‐‑]/u.test(surface) &&
    parts.every(
      (part, i) =>
        !i || /[-‐‑]/u.test(surface.slice(parts[i - 1]!.end, part.start)),
    )
  )
    return true;
  const head = parts.at(-1)!.term;
  if (/^\p{Lu}/u.test(surface) !== /^\p{Lu}/u.test(head)) return false;
  // "Hauptkommissar" and "rüberschieben" open haupt- and rüber-. Shorter
  // prefixes such as ver- mean nothing alone.
  const prefixed = /^(?:\p{Ll}{4,}-|weg-?)$/u.test(parts[0]!.term);
  if (
    !prefixed &&
    /^\p{Ll}/u.test(head) &&
    !surface.endsWith(head) &&
    !surface.replace(/e[nmrs]?$/u, "").endsWith(head)
  )
    return false;
  const minLength = parts.length > 2 ? 4 : 3;
  return parts.every(
    ({ term, start, end }, index) =>
      (prefixed && !index) ||
      // "töne" in "Handytastentöne" is long enough, though Ton is not.
      (term.length >= 3 &&
        end - start >= minLength &&
        lexical.has(term) &&
        !/^[-‐‑]|[-‐‑]$/u.test(term)),
  );
}

// Advance all splits together so each round needs only one dictionary lookup.
export async function matchGermanCompounds(
  terms: string[],
  lookup: (parts: string[]) => Promise<Map<string, LookupResult>>,
  automatic = false,
) {
  const lemmas = new Map<string, GermanCompoundMatch>();
  const lexical = new Set<string>();
  async function readLemmas(parts: Set<string>) {
    const missing = [...parts];
    if (!missing.length) return;
    const stems = new Map(
      missing.map((part) => [
        part,
        /^\p{Lu}[\p{L}\p{M}]+$/u.test(part)
          ? [
              part + "e",
              folded(part, "de") + "en",
              folded(part, "de") + "n",
              ...(part.endsWith("en") ? [part.slice(0, -1)] : []),
            ]
          : [],
      ]),
    );

    const matches = await lookup([...missing, ...[...stems.values()].flat()]);
    if (automatic)
      for (const result of matches.values())
        for (const word of result.words)
          if (
            word.meanings.some(
              (meaning) =>
                !isProperNameMeaning(meaning) &&
                /(?:^| )(?:n|s|noun|substantiv|adj|adjective|v|verb)(?: |$)/iu.test(
                  meaning.tags,
                ) &&
                !/(?:^| )(?:abbv|abbr|letter|symbol|poet|dated|obsolete)(?: |$)/iu.test(
                  meaning.tags,
                ),
            )
          )
            lexical.add(word.lemma);
    for (const part of missing)
      lemmas.set(part, compoundMatch(part, stems.get(part)!, matches));
  }
  const splits = new Map<string, GermanCompoundPart[]>();
  let pending = terms
    .filter((term) => !automatic || term.length >= 9 || /[-‐‑]/u.test(term))
    .map((term) => ({
      term,
      split: splitGermanCompound(term, lemmas, automatic),
    }));
  while (pending.length) {
    const parts = new Set<string>();
    pending = pending.filter(({ term, split }) => {
      const step = split.next();
      if (!step.done) {
        for (const part of step.value) if (!lemmas.has(part)) parts.add(part);
        return true;
      }
      if (
        step.value.length &&
        (!automatic || supportedSplit(term, step.value, lexical))
      )
        splits.set(term, step.value);
      return false;
    });
    await readLemmas(parts);
  }
  return splits;
}
