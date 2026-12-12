export function phraseMatchesPartOfSpeech(
  parsed: readonly string[] | undefined,
  expected: readonly string[],
  inflected: boolean,
  nominalAttachment = false,
) {
  // An article or a preposition attached to a following noun is not a verb particle.
  if (
    (inflected || !parsed) &&
    nominalAttachment &&
    expected.length &&
    expected.every((pos) => pos === "VERB" || pos === "AUX")
  )
    return false;
  return (
    !inflected ||
    !parsed ||
    !expected.length ||
    parsed.some((pos) => !pos || pos === "_" || expected.includes(pos))
  );
}
