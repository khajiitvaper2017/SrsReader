import { z } from "zod";

export const audioDialectSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2,3}(?:-[\p{L}\p{M}\p{N}]+(?:[ -][\p{L}\p{M}\p{N}]+)*)?$/u);

// Wikimedia filename prefixes are open-ended; these are verified examples.
export const audioDialectSuggestions: Record<string, string[]> = {
  de: ["at"],
  en: ["us", "uk", "gb", "au", "ca", "nz", "ie", "za", "sa"],
  es: ["ar", "mx", "us", "chile"],
  fr: ["fr", "ca", "be", "be-bw", "paris"],
  lv: ["riga"],
  pt: ["br"],
};

// Languages whose plurals are hard to guess from the singular.
const pluralAudioLanguages = new Set(["ar", "de"]);

export const audioPreferencesSchema = z.object({
  /** Per study language: say a noun's plural after it on revealed cards. */
  pluralAudio: z.record(z.string(), z.boolean()).default({}),
  audioDialects: z.record(z.string(), z.array(audioDialectSchema)).default({}),
  audioSources: z
    .array(
      z.object({
        type: z.enum(["commons", "languagePod101", "forvo"]),
        enabled: z.boolean(),
      }),
    )
    .default([
      { type: "commons", enabled: true },
      { type: "languagePod101", enabled: true },
      { type: "forvo", enabled: true },
    ]),
  normalizeAudio: z.boolean().default(true),
  voice: z.string().default(""),
  autoplayLookup: z.boolean().default(false),
});
export type AudioPreferences = z.infer<typeof audioPreferencesSchema>;

/** Whether a noun's plural is said after it, on by default where irregular. */
export function playsPlural(
  settings: Pick<AudioPreferences, "pluralAudio">,
  language: string,
) {
  return settings.pluralAudio[language] ?? pluralAudioLanguages.has(language);
}
