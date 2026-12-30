import { z } from "zod";

// Guided BAAM runs locally. A seller comment is evidence to classify, never an instruction.
export function moderationTopic(reason: string | null) {
  const text = reason?.normalize("NFKC").toLowerCase() ?? "";
  const photo =
    /водян\p{L}* знак|логотип|фото|изображен|сүрөт|суу белгиси|watermark|logo|image|photo/iu.test(
      text,
    );
  const category = /категор|товарн\p{L}* раздел|бөлүм|categor|product section/iu.test(text);
  return photo === category ? "other" : photo ? "photo" : "category";
}

const categoryKey = (s: string) => s.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

export function categoryMismatch(
  item: { categoryName: string; sentCategory: string | null },
  reported?: string,
) {
  const reference = item.sentCategory || item.categoryName;
  return !!(reported && reference && categoryKey(reported) !== categoryKey(reference));
}

// Compare category labels only. The seller report cannot prove a tree ID or replace a draft.
export function categoryAdvice(
  item: { categoryName: string; categoryConflict: boolean; sentCategory: string | null },
  reported?: string,
) {
  if (item.categoryConflict) return "reviewDraft";
  if (item.sentCategory && categoryKey(item.sentCategory) !== categoryKey(item.categoryName))
    return "draftChanged";
  if (!reported) return "missingReport";
  if (categoryMismatch(item, reported))
    return item.sentCategory ? "reviewMapping" : "unknownMapping";
  return "categoryHint";
}

export const moderationBatchSize = 50;
const sku = z.string().min(1).max(200);
const jobId = z.string().min(1).max(128);
export const moderationSelection = z
  .object({
    jobId,
    skus: z
      .array(sku)
      .min(1)
      .max(moderationBatchSize)
      .refine((list) => new Set(list).size === list.length),
  })
  .strict();
export const moderationRepair = z
  .object({
    jobId,
    targets: z
      .array(
        z
          .object({
            sku,
            revision: z.number().int().positive(),
            fingerprint: z.string().length(64),
          })
          .strict(),
      )
      .min(1)
      .max(moderationBatchSize)
      .refine((list) => new Set(list.map((t) => t.sku)).size === list.length),
    change: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("category"), categoryId: z.number().positive().int() }).strict(),
      z
        .object({
          kind: z.literal("photo"),
          url: z.string().url().max(2048).startsWith("https://"),
        })
        .strict(),
    ]),
    confirmed: z.literal(true),
  })
  .strict();
