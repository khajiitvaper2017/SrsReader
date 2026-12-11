import { t } from "@/shared/i18n/i18n";
import { checkFSRS6Parameters } from "ts-fsrs/models/fsrs-6";
import { checkFSRS7Parameters } from "ts-fsrs/models/fsrs-7";
import { z } from "zod";
import { textHash } from "@/shared/hash";

export const fsrsVersionSchema = z.enum(["7", "6"]);
const weightChecks = {
  "6": checkFSRS6Parameters,
  "7": checkFSRS7Parameters,
};
export const fsrsConfigSchema = z
  .object({
    version: fsrsVersionSchema,
    weights: z.array(z.number().finite()).min(1),
  })
  .superRefine((model, context) => {
    try {
      weightChecks[model.version](model.weights);
    } catch {
      context.addIssue({
        code: "custom",
        path: ["weights"],
        message: t("srs_fsrs_invalid_parameters"),
      });
    }
  });
export type FsrsConfig = z.infer<typeof fsrsConfigSchema>;

/**
 * Which FSRS model a schedule was computed with, as "version:hash". Cards
 * keep this short key, not a copy of the weights: the weights are the
 * version's defaults or the optimized ones in settings.
 */
export const fsrsModelKey = (model: FsrsConfig) =>
  `${model.version}:${textHash(model.weights.join(","))}`;

/** The model key of a stored schedule; older rows stored the whole model. */
export function scheduleModelKey(value: unknown): string {
  return typeof value === "string" ? value : fsrsModelKey(value as FsrsConfig);
}

export const modelVersion = (key: string) =>
  fsrsVersionSchema.parse(key.slice(0, key.indexOf(":")));

export const fsrsModelKeySchema = z.preprocess(
  (value) => {
    // A whole model from an older row becomes its key; anything else is left
    // to fail, so legacy schedule formats reach their own schema.
    const model = fsrsConfigSchema.safeParse(value);
    return model.success ? fsrsModelKey(model.data) : value;
  },
  z.string().regex(/^[67]:[0-9a-z]+$/),
);
