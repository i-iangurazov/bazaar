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
