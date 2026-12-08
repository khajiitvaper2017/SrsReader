import { drillKinds, drillPools, type DrillItem } from "@/drills/model";
import { languageSchema } from "@/languages/model";
import { z } from "zod";

export const requests = [
  z.object({
    action: z.literal("drillItems"),
    language: languageSchema,
    deckId: z.string().optional(),
    pool: z.enum(drillPools),
    kinds: z.array(z.enum(drillKinds)).min(1),
    limit: z.number().int().min(1).max(100),
  }),
  z.object({
    action: z.literal("drillAnswer"),
    language: languageSchema,
    id: z.string().min(1),
    cardId: z.string().min(1),
    correct: z.boolean(),
  }),
] as const;
export type Request = z.infer<(typeof requests)[number]>;
export type Responses = {
  drillItems: DrillItem[];
  drillAnswer: void;
};
