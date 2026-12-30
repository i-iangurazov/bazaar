import Papa from "papaparse";

type Report = "invalid_snapshot" | "invalid_moderation";

// Only a structural hint may reach the UI. Never include seller data in errors.
// dataRow counts non-empty records, excluding the header and Excel directive.
export class MMarketCsvError extends Error {
  constructor(
    report: Report,
    readonly code: "columns" | "row" | "duplicate" | "format",
    readonly dataRow?: number,
  ) {
    super(report);
  }
}

// The marketplace's own «Артикул» is not the merchant's SKU. A branch
// name is not a branch ID. Do not use fuzzy matching on either identity.
const aliases = {
  sku: [
    "sku",
    "seller sku",
    "merchant sku",
    "sku продавца",
    "артикул продавца",
    "сатуучунун артикулу",
  ],
  branch_id: [
    "branch id",
    "branchid",
    "id филиала",
    "филиал id",
    "идентификатор филиала",
    "филиалдын id",
  ],
  quantity: [
    "quantity",
    "qty",
    "stock",
    "количество",
    "кол-во",
    "остаток",
    "остатки",
    "остаток, шт",
    "саны",
    "калдык",
  ],
  price: [
    "price",
    "price, kgs",
    "price (kgs)",
    "цена",
    "цена, сом",
    "цена (сом)",
    "цена, kgs",
    "цена (kgs)",
    "баа",
    "баасы",
    "баа, сом",
  ],
  category: [
    "category",
    "категория",
    "категория товара",
    "категория м-маркета",
    "категория в м-маркете",
    "категориясы",
  ],
  status: [
    "status",
    "moderation status",
    "статус",
    "статус товара",
    "статус модерации",
    "модерация",
    "статусу",
    "модерациянын статусу",
  ],
  reason: [
    "reason",
    "rejection reason",
    "причина",
    "причина отказа",
    "причина отклонения",
    "себеби",
    "четке кагуу себеби",
  ],
};
type Column = keyof typeof aliases;
const normalize = (cell: string) =>
  cell
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/gu, " ");

export function readMMarketCsv(text: string, report: Report, maxBytes: number, maxRows: number) {
  const malformed = () => new MMarketCsvError(report, "format");
  if (
    !text ||
    text.length > maxBytes ||
    new TextEncoder().encode(text).length > maxBytes ||
    text.includes("\u0000") ||
    text.includes("\uFFFD")
  )
    throw malformed();

  const source = text.replace(/^\uFEFF/, "");
  const directive = /^sep=([,;\t])(?:\r\n|\n|\r)/i.exec(source);
  const csv = source.slice(directive?.[0].length ?? 0);
  const required: Column[] =
    report === "invalid_snapshot" ? ["sku", "branch_id", "quantity", "price"] : ["sku", "status"];
  const relevant: Column[] =
    report === "invalid_snapshot" ? required : [...required, "reason", "category"];
  // Infer from the header only. Decimal commas and semicolons in reasons
  // must not influence the choice. Refuse ambiguous header interpretations.
  const first = csv.split(/[\r\n]/, 1)[0];
  const candidates = directive ? [directive[1]] : [",", ";", "\t"];
  const matches = candidates.flatMap((delimiter) => {
    const { data, errors } = Papa.parse<string[]>(first, { delimiter });
    const header = data[0]?.map(normalize);
    if (errors.length || !header?.length || header.length > 128 || header.includes("")) return [];
    const index = new Map<Column, number>();
    for (const field of relevant) {
      for (const [i, label] of header.entries()) {
        if (!aliases[field].includes(label)) continue;
        if (index.has(field)) return [];
        index.set(field, i);
      }
    }
    return required.every((key) => index.has(key))
      ? [{ delimiter, index, width: header.length }]
      : [];
  });
  if (matches.length !== 1) throw new MMarketCsvError(report, "columns");
  const [{ delimiter, index, width }] = matches;
  const rows: string[][] = [];
  let headerRead = false;
  Papa.parse<string[]>(csv, {
    delimiter,
    skipEmptyLines: true,
    step({ data, errors }) {
      if (errors.length || rows.length >= maxRows) throw malformed();
      if (!headerRead) {
        headerRead = true;
        if (data.length !== width) throw malformed();
        return;
      }
      // A stray quote in an ignored field must not swallow a whole branch.
      if (data.length !== width || data.some((cell) => /[\r\n]/.test(cell)))
        throw new MMarketCsvError(report, "row", rows.length + 1);
      rows.push(data);
    },
  });
  if (!rows.length) throw malformed();
  return { rows, index };
}
