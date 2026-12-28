import { describe, expect, it } from "vitest";
import {
  draftObservation,
  possibleBrand,
  declaredProductBrand,
  sourceSpecifications,
  matchDraftCategory,
  reconcileDraft,
} from "@/server/services/mMarketDraftEvidence";

const sample = {
  category: "Клапаны",
  type: "Клапан",
  color: "Синий",
  brand: "ACME",
  manufacturer: "ACME",
  makerSource: "",
  label: "ACME VX-42",
  rating: "",
  model: "VX-42",
  description: "Металлический клапан служит для управления потоком воды в трубопроводе.",
};
const check = (name: string, extra: Partial<Parameters<typeof reconcileDraft>[2]> = {}) =>
  reconcileDraft(name, ["Клапаны"], { ...sample, ...extra }, true);
describe("MMarket evidence before draft fill", () => {
  it("checks both concrete drill dimensions against the label even without mm", () => {
    const read = (size: string, label: string) =>
      check("Бур по бетону " + size + " ACME", {
        category: "Буры",
        type: "Бур по бетону",
        model: "",
        rating: "14x160",
        label,
      }).review.checks;
    for (const size of ["14*160", "14х160мм", "14 × 160 mm"]) {
      expect(read(size, "ACME size 7x160")).toContainEqual({
        kind: "rating",
        title: "14×160",
        photo: "7×160",
      });
      expect(read(size, "ACME size 14x160")).toEqual([]);
      expect(read(size, "ACME 160 мм").some((x) => x.kind === "unreadable")).toBe(true);
      expect(read(size, "ACME 14x160 7x160").some((x) => x.kind === "unreadable")).toBe(true);
    }
    expect(read("6,5×210", "ACME size 6.5 x 210")).toEqual([]);
  });

  it("requires an explicit unambiguous model field for a numeric code", () => {
    const read = (label: string) => check("Клапан ACME", { label, model: "00805" });
    expect(read("ACME\nМодель: 00805").content.model).toBe("00805");
    for (const label of [
      "00805",
      "Для модели: 00805",
      "Model: 00805 W",
      "Model: 00805\nModel: 850",
    ]) {
      expect(read(label).content.model).toBe("");
    }
    expect(
      check("Клапан VX-42", { label: "Model: 00805", model: "00805" }).review.checks,
    ).toContainEqual({ kind: "model", title: "VX-42", photo: "00805" });
    const source = {
      name: "Клапан",
      description: null,
      attributeValues: [{ key: "Модель", value: "00805" }],
    };
    expect(sourceSpecifications(source, sample).model).toBe("00805");
    expect(sourceSpecifications({ ...source, name: "Клапан VX-42" }, sample).model).toBeUndefined();
  });
  it("checks both wrench openings against the printed sizes, independent of the suggested rating", () => {
    const compare = (size: string, label: string) =>
      check("Комбинированный рожковый ключ " + size, {
        category: "Ключи",
        type: "Рожковый ключ",
        brand: "",
        manufacturer: "",
        model: "",
        rating: "7 mm",
        label,
      });
    const mismatch = compare("7х7 мм", "21mm");
    expect(mismatch.review.checks).toContainEqual({
      kind: "rating",
      title: "7 mm",
      photo: "21 mm",
    });
    expect(mismatch.content.type).toBe("");
    expect(compare("21x21 mm", "21mm").review.checks).toEqual([]);
    expect(compare("7 × 8 мм", "8х7 мм").review.checks).toEqual([]);
    for (const label of ["", "7 mm", "7x8 mm 10mm"]) {
      expect(compare("7х8 мм", label).review.checks).toContainEqual(
        expect.objectContaining({ kind: "unreadable" }),
      );
    }
    expect(check("Клапан 7х7 мм", { label: "ACME VX-42 21mm" }).review.checks).toEqual([]);
  });
  it("preserves observed appearance without accepting an unreadable technical marking", () => {
    const result = check("Клапан VX-42 ACME 220V");
    expect(result.review.checks.map((c) => c.kind)).toEqual(["unreadable"]);
    expect(result.content).toMatchObject({
      type: sample.type,
      color: sample.color,
      description: "",
    });
    const conflict = check("Клапан VX-42 ACME 220V", { label: "ACME VX-42 110V", rating: "110V" });
    expect(conflict.content).toMatchObject({ type: "", color: "", description: "" });
  });
  it("recognizes channel labels across languages and rejects contradictory aliases", () => {
    const source = {
      name: "Клапан VX-42 | Тип: Клапан",
      description: "Өндүрүүчү: ACME; Модели: VX-42",
      attributeValues: [{ key: "Түсү", value: "Белый" }],
    };
    expect(sourceSpecifications(source, sample)).toMatchObject({
      type: "Клапан",
      producer: "ACME",
      model: "VX-42",
      color: "Белый",
    });
    expect(
      sourceSpecifications(
        { ...source, description: source.description + "; Производители: OTHER; Цвет: Чёрный" },
        sample,
      ),
    ).toEqual({ makerDeclared: true, type: "Клапан", model: "VX-42" });
  });
  it("reads explicit product labels, omitting competing variants and unrelated descriptions", () => {
    const spec = (description: string, attributeValues: { key: string; value: unknown }[] = []) =>
      sourceSpecifications({ name: "Клапан VX-42", description, attributeValues }, sample);
    expect(
      spec("Производитель: ООО «Альфа»\nТип товара: Клапан\nМодель: VX-42", [
        { key: "color", value: "Чёрный" },
      ]),
    ).toEqual({
      producer: "ООО «Альфа»",
      citation: "Производитель: ООО «Альфа»",
      makerDeclared: true,
      type: "Клапан",
      model: "VX-42",
      color: "Чёрный",
    });
    expect(spec("Страна-производитель: Китай\nДля модели: X-42\nЦвет ручки: Красный")).toEqual({
      makerDeclared: false,
    });
    expect(
      spec("Производитель: Китай\nМодель: VX-45\nЦвет: синий\nТип товара: Насос", [
        { key: "цвет", value: "красный" },
      ]),
    ).toEqual({ makerDeclared: true });
    expect(
      spec("Manufacturer: NORTH\nИзготовитель: SOUTH\nМодель: IP67", [
        { key: "color", value: ["red", "green"] },
      ]),
    ).toEqual({ makerDeclared: true });
  });
  it("requires a literal trade brand and rejects competing, generic or unsupported claims", () => {
    const source = { name: "Клапан VX-42 ACME", description: null, attributeValues: [] };
    const declared = (description: string | null, hint = "ACME") =>
      declaredProductBrand({ ...source, description }, sample, hint);
    expect(declared(null)).toBeUndefined();
    expect(declared("Бренд: ACME")).toEqual({ brand: "ACME", citation: "Бренд: ACME" });
    expect(
      declaredProductBrand(
        { ...source, attributeValues: [{ key: "brand", value: "ACME" }] },
        sample,
        "ACME",
      )?.brand,
    ).toBe("ACME");
    expect(declared("Бренд: ACME", "OTHER")).toBeUndefined();
    expect(declared("Бренд: ACME\nBrand: OTHER")).toBeUndefined();
    expect(declared("Не бренд: ACME")).toBeUndefined();
    expect(declared("Бренд: ACME или OTHER", "")).toBeUndefined();
    expect(declared("Бренд: ППР", "")).toBeUndefined();
  });
  it("keeps slash suffixes when checking models on photos", () => {
    const compare = (model: string) =>
      check("ТЭН WNA-157/5", {
        model,
        label: model,
        brand: "",
        manufacturer: "",
        rating: "",
        type: "ТЭН",
        category: "ТЭН",
      }).review.checks;
    expect(compare("WNA-157/5")).toEqual([]);
    expect(compare("WNA-157/6")).toContainEqual({
      kind: "model",
      title: "WNA-157/5",
      photo: "WNA-157/6",
    });
  });
  it("requires a unique configured match and handles plural, ё, lists and ambiguity", () => {
    expect(
      matchDraftCategory("Счётчик воды мокрый", "счетчик воды", "приборы", [
        "Счетчики газа",
        "Счётчики воды",
      ]),
    ).toBe("Счётчики воды");
    expect(matchDraftCategory("Сифон для кухни", "сифон", "слив", ["Трапы, сифоны"])).toBe(
      "Трапы, сифоны",
    );
    expect(matchDraftCategory("Сифон", "сифон", "слив", ["Трапы, сифоны", "Сифоны, отводы"])).toBe(
      "",
    );
    expect(matchDraftCategory("Дрель", "дрель", "Инструменты", ["Счётчики воды"])).toBe("");
    expect(matchDraftCategory("Розетка", "розетка", "Розетки", [])).toBe("");
  });
  it("separates a logo from a literal manufacturer citation and rejects forged citations", () => {
    const initial = check("Клапан VX-42 ACME");
    expect(initial.review.brand).toBe("ACME");
    expect(initial.content.manufacturer).toBe("ACME");
    expect(initial.review.makerKind).toBe("label-brand");
    expect(initial.review.makerSource).toBe("");
    const makerSource = "Изготовитель: ООО Пример";
    const info = { makerSource, manufacturer: "ООО Пример" };
    expect(check("Клапан VX-42", info).content.manufacturer).toBe("");
    expect(
      check("Клапан VX-42", { ...info, label: "ACME VX-42 " + makerSource }).content.manufacturer,
    ).toBe(info.manufacturer);
    expect(check("Клапан VX-42, изготовитель: Завод").content.manufacturer).toBe("Завод");
    expect(
      check("Клапан VX-42, изготовитель: Завод", { ...info, label: "ACME VX-42 " + makerSource })
        .review.checks[0].kind,
    ).toBe("maker");
  });
  it("uses an independently read trade brand when the factory is not printed", () => {
    const branded = check("Клапан VX-42", { manufacturer: "" });
    expect(branded.content.manufacturer).toBe("ACME");
    expect(branded.review).toMatchObject({
      brand: "ACME",
      makerSource: "",
      makerKind: "label-brand",
      checks: [],
    });
    const titleOnly = reconcileDraft("Клапан VX-42 ACME", [], sample, false);
    expect(titleOnly.content.manufacturer).toBe("");
    expect(titleOnly.review.makerKind).toBeUndefined();
    expect(check("Клапан VX-42 ACME", { label: "VX-42" }).content.manufacturer).toBe("");
    expect(check("Клапан VX-42 ACME", { brand: "" }).content.manufacturer).toBe("");
    // The model's unsupported manufacturer field does not contradict the
    // independently read brand corroborated by the product title.
    expect(check("Клапан VX-42 ACME", { manufacturer: "Different" }).content.manufacturer).toBe(
      "ACME",
    );
    expect(check("Клапан VX-42", { manufacturer: "Different" }).content.manufacturer).toBe("");
    expect(check("Клапан VX-42 ALPHA").content.manufacturer).toBe("");
    expect(check("Клапан VX-27 ACME").content.manufacturer).toBe("");
    expect(check("Клапан VX-42 10 W ACME", { label: "ACME VX-42 20W" }).content.manufacturer).toBe(
      "",
    );
    expect(check("Розетка VX-42 ACME").content.manufacturer).toBe("");
    expect(check("Клапан VX-42", { manufacturer: "", label: "ACME" }).content.manufacturer).toBe(
      "ACME",
    );
  });
  it("can extract one literal wordmark without borrowing a title brand", () => {
    const read = (label: string, title = "Клапан VX-42") =>
      check(title, { label, brand: "", manufacturer: "" });
    const verified = read("HAN FU®\nVX-42");
    expect(verified.content.manufacturer).toBe("HAN FU");
    expect(verified.review.makerKind).toBe("label-brand");
    expect(read("ACME™ | VX-42").content.manufacturer).toBe("ACME");
    for (const label of [
      "Для ACME®",
      "For:\nACME®",
      "ACME™\nOTHER®",
      "ACME",
      "LED®",
      "ПВХ®",
      "Клапан®",
    ]) {
      expect(read(label).content.manufacturer).toBe("");
    }
    expect(read("ACME®", "Клапан VX-42 OTHER").content.manufacturer).toBe("");
    expect(
      check("Клапан", { label: "ACME®", brand: "", manufacturer: "", overlay: "watermark" }).content
        .manufacturer,
    ).toBe("");
  });
  it("recovers the actual trade brand from a literal declaration with omitted AI fields", () => {
    const item = check("Клапан VX-42", {
      label: "VX-42\nТорговая марка: ACME",
      brand: "",
      manufacturer: "Не подтверждённая фабрика",
      makerSource: "Изготовитель: Не подтверждённая фабрика",
    });
    expect(item.content.manufacturer).toBe("ACME");
    expect(item.review).toMatchObject({
      brand: "ACME",
      makerKind: "label-brand",
      makerSource: "",
      checks: [],
    });
    expect(
      check("Клапан VX-42 ALPHA", {
        label: "VX-42\nТорговая марка: ACME",
        brand: "",
        manufacturer: "",
      }).content.manufacturer,
    ).toBe("");
    expect(
      check("Клапан VX-42", {
        label: "VX-42\nТорговая марка: ПОЛИПРОПИЛЕНОВАЯ",
        brand: "",
        manufacturer: "",
      }).content.manufacturer,
    ).toBe("");
  });
  it("does not assign a generic uppercase product suffix to a competing brand", () => {
    for (const name of ["Клапан СИНИЙ", "КЛАПАН ЛАТУННЫЙ", "Клапан ACME для воды СИНИЙ"]) {
      const item = check(name, { manufacturer: "" });
      expect(item.review.checks).toEqual([]);
      expect(item.content.manufacturer).toBe("ACME");
    }
  });
  it("retains independent manufacturer facts while an unreadable marking awaits review", () => {
    const item = check("Клапан VX-42 10 W ACME", { manufacturer: "" });
    expect(item.review.checks).toEqual([{ kind: "unreadable", title: "10 W", photo: "" }]);
    expect(item.content.manufacturer).toBe("ACME");
    expect(item.review.makerKind).toBe("label-brand");
    expect(
      check("Клапан VX-42 10 W ACME", { manufacturer: "", label: "ACME VX-42 20W" }).content
        .manufacturer,
    ).toBe("");
  });
  it("derives a full printed maker claim without trusting an omitted or shortened model value", () => {
    const makerSource = "Изготовитель: ООО Пример Плюс";
    const item = check("Клапан VX-42", {
      label: "ACME VX-42\n" + makerSource,
      makerSource,
      manufacturer: "",
    });
    expect(item.content.manufacturer).toBe("ООО Пример Плюс");
    expect(item.review).toMatchObject({ makerKind: "label-manufacturer", makerSource });
    expect(
      check("Клапан VX-42", {
        label: "ACME VX-42\n" + makerSource,
        makerSource: "Изготовитель: ООО Пример",
        manufacturer: "ООО Пример",
      }).content.manufacturer,
    ).toBe("");
  });
  it.each([
    "China",
    "P.R.C.",
    "Made in China",
    "EAC",
    "ISO 9001",
    "Professional tools",
    "Клапан",
    "S2",
    "VX-42",
    "Unknown",
    "No brand",
  ])("keeps generic or unsupported producer %s empty", (brand) => {
    const item = check("Клапан VX-42", { brand, manufacturer: "", label: brand + " VX-42" });
    expect(item.content.manufacturer).toBe("");
    expect(item.review.makerKind).toBeUndefined();
  });
  it.each([
    ["Изготовлено и упаковано в РФ АО «Уклад»", "АО «Уклад»"],
    ["Изготовлено в России предприятием ООО «Пример»", "ООО «Пример»"],
    ["Изготовлено ООО Завод", "ООО Завод"],
  ])(
    "accepts a direct manufacturer statement with a literal legal entity: %s",
    (makerSource, manufacturer) => {
      const item = check("Клапан VX-42", {
        makerSource,
        manufacturer,
        label: "ACME VX-42\n" + makerSource,
      });
      expect(item.content.manufacturer).toBe(manufacturer);
      expect(item.review.makerSource).toBe(makerSource);
      expect(item.review.makerKind).toBe("label-manufacturer");
    },
  );
  it("keeps the literal manufacturer quote independent of the model, following address and brand", () => {
    const makerSource = "Изготовлено и упаковано в РФ АО «Уклад»";
    const observation = {
      ...sample,
      type: "Арматура",
      category: "Арматура",
      brand: "Уклад",
      model: "А.105.57.14.3",
      manufacturer: "АО «Уклад»",
      makerSource,
      label: "Арматура А.105.57.14.3\n" + makerSource + "\nАдрес изготовителя",
    };
    const title = "Арматура А.105.57.14.3";
    expect(reconcileDraft(title, [], observation, true).content.manufacturer).toBe("АО «Уклад»");
    expect(reconcileDraft(title, [], observation, false).content.manufacturer).toBe("");
    expect(
      reconcileDraft(title, [], { ...observation, manufacturer: "Уклад" }, true).content
        .manufacturer,
    ).toBe("АО «Уклад»");
  });
  it.each([
    "Изготовлено и упаковано в РФ",
    "Изготовлено в РФ ACME",
    "Упаковано в РФ ООО «Пример»",
    "Изготовлено в РФ импортёром ООО «Пример»",
    "Изготовлено в России по заказу ООО «Пример»",
    "Импортёр ООО «Пример»",
  ])("does not turn another role or brand into a manufacturer: %s", (makerSource) => {
    const manufacturer = makerSource.includes("ООО")
      ? "ООО «Пример»"
      : makerSource.endsWith("ACME")
        ? "ACME"
        : "РФ";
    expect(
      check("Клапан VX-42", { makerSource, manufacturer, label: makerSource }).content.manufacturer,
    ).toBe("");
  });
  it("requires the whole manufacturing statement in the photo transcript, not inferred punctuation or an invented citation", () => {
    const makerSource = "Изготовлено и упаковано в РФ ООО «Пример»";
    const manufacturer = "ООО «Пример»";
    for (const label of [
      "Изготовлено и упаковано в РФ. ООО «Пример»",
      "Изготовлено и упаковано в РФ ООО Пример",
      "Изготовлено в РФ, импортёр ООО «Пример»",
      "Не " + makerSource,
      "ООО «Пример»",
    ]) {
      expect(check("Клапан VX-42", { makerSource, manufacturer, label }).content.manufacturer).toBe(
        "",
      );
    }
    expect(
      check("Клапан VX-42", { makerSource, manufacturer: "АО «Другое»", label: makerSource })
        .content.manufacturer,
    ).toBe("ООО «Пример»");
  });
  it("checks current independently of differential and breaking currents", () => {
    const values = { label: "ACME VX-42 32A IΔn 0.03A 6000A 100A", rating: "32А 0,03A 100A" };
    const result = check("Клапан VX-42 16 А", values);
    expect(result.review.checks).toEqual([{ kind: "rating", title: "16 A", photo: "32 A" }]);
    expect(result.content.description).toBe("");
    expect(check("Клапан VX-42 32 A", values).review.checks).toEqual([]);
    expect(check("Клапан VX-42 32 A", { rating: "32A" }).review.checks[0].kind).toBe("unreadable");
  });
  it("requires model evidence, ignores size and preserves a confirmed code", () => {
    expect(
      check("Клапан 300мм", { model: "Z-99", rating: "300 mm", label: "300mm" }).content.model,
    ).toBe("");
    expect(check("Клапан VX-27").review.checks[0].kind).toBe("model");
    expect(check("Клапан VX-27").content.model).toBe("");
    expect(check("Клапан VX‑42").content.model).toBe("VX-42");
  });
  it("compares a sewer fitting's diameter with DN printed on the photo, not the AI rating", () => {
    const name = "Канал. Ревизия 110 (Оранж) МАРКА";
    const info = {
      type: "Ревизия",
      model: "DN160",
      brand: "",
      label: ">PP< DN 160",
      rating: "DN 110",
    };
    const mismatch = check(name, info);
    expect(mismatch.review.checks).toEqual([{ kind: "rating", title: "DN 110", photo: "DN 160" }]);
    expect(mismatch.content).toMatchObject({ description: "", model: "", manufacturer: "" });
    expect(check(name, { ...info, label: "PP DN110" }).review.checks).toEqual([]);
    expect(check(name, { ...info, label: "PP 160", rating: "DN 160" }).review.checks).toEqual([]);
    expect(reconcileDraft(name, [], { ...sample, ...info }, false).review.checks).toEqual([]);
  });
  it("preserves independent model and electrical checks beside explicit nominal diameters", () => {
    const result = check("Клапан VX-27 DN25 32A", { label: "VX-42 DN-40 16A" });
    expect(result.review.checks).toEqual([
      { kind: "model", title: "VX-27", photo: "VX-42" },
      { kind: "rating", title: "DN 25", photo: "DN 40" },
      { kind: "rating", title: "32 A", photo: "16 A" },
    ]);
  });
  it("does not infer a nominal bore from unrelated digits, angle, model or partial code", () => {
    for (const name of ["Клапан 110", "Клапан VX-110", "Клапан 110/160", "Клапан ADN110"]) {
      expect(check(name, { label: "DN160", model: "" }).review.checks).toEqual([]);
    }
    for (const name of ["Канал. Отвод 90 градусов", "Канал. Отвод 110/500", "Канал. Отвод 110-2"]) {
      expect(check(name, { type: "Отвод", label: "DN160", model: "" }).review.checks).toEqual([]);
    }
  });
  it("retains partial evidence for multiple fitting diameters without treating the angle as a diameter", () => {
    const name = "Канал. Тройник 110х50 90 градусов";
    const info = { type: "Тройник", model: "", label: "DN 110×50" };
    expect(check(name, info).review.checks).toEqual([]);
    expect(check(name, { ...info, label: "DN 50" }).review.checks).toEqual([
      { kind: "unreadable", title: "DN 110/50", photo: "DN 50" },
    ]);
    expect(check(name, { ...info, label: "DN 90" }).review.checks).toEqual([
      { kind: "rating", title: "DN 110/50", photo: "DN 90" },
    ]);
  });
  it("checks printed cable length for electrical extension leads and keeps different variants unresolved", () => {
    const observed = {
      type: "Удлинитель",
      category: "Сетевой удлинитель",
      brand: "YGN",
      model: "",
      label: "YGN 3m",
    };
    expect(check("Удлинитель 3м YGN", observed).review.checks).toEqual([]);
    expect(check("Удлинитель 5м YGN", observed).review.checks).toEqual([
      { kind: "rating", title: "5 m", photo: "3 m" },
    ]);
    expect(check("Удлинитель 7м YGN", { ...observed, label: "YGN" }).review.checks).toEqual([
      { kind: "unreadable", title: "7 m", photo: "" },
    ]);
    expect(
      check("Удлинитель нержавейка 15/20мм", {
        type: "Удлинитель",
        category: "Фитинг",
        model: "",
        label: "15/20 мм",
      }).review.checks.every((issue) => !issue.title.endsWith(" m")),
    ).toBe(true);
    expect(
      check("Клапан 3M", { model: "", label: "ACME" }).review.checks.every(
        (issue) => !issue.title.endsWith(" m"),
      ),
    ).toBe(true);
  });
  it("recognizes exact single-token transliteration without accepting OCR lookalikes", () => {
    const title = "Сифон для раковины А32019 ОРИО РОССИЯ";
    const observation = {
      ...sample,
      type: "Сифон для раковины",
      category: "Сифоны",
      model: "А32019",
      brand: "ORIO",
      label: "ORIO А32019",
    };
    expect(reconcileDraft(title, [], observation, true).review.checks).toEqual([]);
    for (const brand of ["OPPIO", "ОРНО"]) {
      expect(
        reconcileDraft(
          title,
          [],
          { ...observation, brand, label: brand + " А32019" },
          true,
        ).review.checks.some((issue) => issue.kind === "brand"),
      ).toBe(true);
    }
    expect(
      reconcileDraft(
        title,
        [],
        { ...observation, model: "А32020", label: "ORIO А32020" },
        true,
      ).review.checks.some((issue) => issue.kind === "model"),
    ).toBe(true);
  });

  it("matches the exact tubular heating element abbreviation without suppressing electrical or model checks", () => {
    const title = "ТЭН для водонагревателя 1200W ТП-081";
    const observation = {
      ...sample,
      type: "трубчатый нагревательный элемент",
      category: "нагревательный элемент",
      model: "ТП-081",
      brand: "",
      label: "ТП-081",
      rating: "",
    };
    expect(reconcileDraft(title, [], observation, true).review.checks).toEqual([
      { kind: "unreadable", title: "1200 W", photo: "" },
    ]);
    const mismatch = reconcileDraft(
      title,
      [],
      { ...observation, model: "ТП-086", label: "ТП-086 2000W", rating: "2000W" },
      true,
    );
    expect(mismatch.review.checks.map((issue) => issue.kind)).toEqual(["model", "rating"]);
    for (const type of ["плоский нагревательный элемент", "прокладка для ТЭН"]) {
      expect(
        reconcileDraft(title, [], { ...observation, type }, true).review.checks.some(
          (issue) => issue.kind === "identity",
        ),
      ).toBe(true);
    }
  });

  it("does not trust mismatched usage, color, brand or unrelated images", () => {
    expect(check("Клапан для воды", { type: "Клапан для газа" }).review.checks[0].kind).toBe(
      "identity",
    );
    expect(check("Клапан красный").review.checks[0].kind).toBe("color");
    expect(check("Клапан VX-42 ALPHA").review.checks[0].kind).toBe("brand");
    expect(check("Розетка").review.checks[0].kind).toBe("identity");
    expect(check("Розетка").content.category).toBe("");
    expect(draftObservation.safeParse({ ...sample, price: 900 }).success).toBe(false);
  });
  it("does not promote a country or a certification to a maker or model", () => {
    expect(
      check("Клапан страна-производитель: Китай", { model: "IP68", label: "IP68" }).content,
    ).toMatchObject({ model: "", manufacturer: "" });
    expect(check("Клапан 20 мм АЛЬФА РОССИЯ").review.brand).toBe("АЛЬФА");
  });
});

it("keeps the material out of the brand hint for sized fittings", () => {
  expect(possibleBrand("Заглушка 25 ППР ACME")).toBe("ACME");
  expect(possibleBrand("Уголок 20х1/2 PPR ACME PRO")).toBe("ACME PRO");
  expect(possibleBrand("Заглушка 20 ППР")).toBe("");
  expect(possibleBrand("Заглушка 20 PPR")).toBe("");
  expect(possibleBrand("Набор ACME PRO")).toBe("ACME PRO");
});

it("keeps connector sizes separate from the terminal angle on a printed DN", () => {
  const cross = { type: "Крестовина", model: "", brand: "", label: "DN 110x110x110x87,5°" };
  expect(check("Канал. Крестовина 50х50х50 90 градусов", cross).review.checks).toContainEqual({
    kind: "rating",
    title: "DN 50",
    photo: "DN 110",
  });
  expect(check("Канал. Крестовина 110х110х110 90 градусов", cross).review.checks).toEqual([]);
  expect(
    check("Канал. Тройник 110х50 90 градусов", {
      ...cross,
      type: "Тройник",
      label: "DN 110×50×87°",
    }).review.checks,
  ).toEqual([]);
});

it("checks a brand immediately before a model even when that model matches", () => {
  const cross = {
    ...sample,
    type: "Обогреватель",
    category: "кварцевый обогреватель",
    model: "LX-2820",
    brand: "Brava",
    manufacturer: "",
    label: "Brava LX-2820",
  };
  const r = check("Обогреватель BRAVIA LX-2820", cross);
  expect(r.review.checks).toContainEqual({ kind: "brand", title: "BRAVIA", photo: "Brava" });
  expect(r.content.manufacturer).toBe("");
  expect(check("Обогреватель BRAVA LX-2820", cross).review.checks).toEqual([]);
});

it("keeps generic partial cable wordmarks open for review", () => {
  const r = check("Кабель силовой ПВС 2х1.5мм DEMO KABLO", {
    type: "силовой кабель",
    category: "силовой кабель",
    label: "KABLO",
    brand: "KABLO",
    manufacturer: "",
    model: "",
  });
  expect(r.review.checks).toContainEqual({ kind: "brand", title: "DEMO KABLO", photo: "KABLO" });
  expect(r.content.manufacturer).toBe("");
});
it("removes location and product-kind suffixes while keeping a real wordmark", () => {
  expect(possibleBrand("Отвод 50 ИРАН")).toBe("");
  expect(possibleBrand("Кабель 2х4мм КАЗАХСТАН")).toBe("");
  expect(possibleBrand("Кабель 2х4мм ЕКТ КАЗАХСТАН")).toBe("ЕКТ");
  expect(possibleBrand("Хомут пластиковый 5x400 CABLE TIE")).toBe("");
  expect(possibleBrand("Хомут пластиковый 5x400 ACME")).toBe("ACME");
});

describe("evidence for a short merchandise title", () => {
  const terminal = {
    type: "Клеммный блок",
    category: "Клеммный распределительный блок",
    model: "",
    brand: "",
    manufacturer: "",
  };
  it.each([
    ["CE\n207\nUi 500V", false],
    ["207 V", true],
    ["207\n211", true],
    ["211", true],
  ])("requires a single literal module designation (%s)", (label, conflict) => {
    const result = check("Кросс-модуль 207", { ...terminal, label });
    expect(result.review.checks.some((c) => c.kind === "identity")).toBe(conflict);
  });
  it("keeps the full suffix and all independent checks", () => {
    const heater = {
      type: "нагревательный элемент",
      category: "Погружной ТЭН",
      description: "Металлический трубчатый нагревательный элемент с выводами",
      label: "WNA-35/2",
      model: "WNA-35/2",
      manufacturer: "",
      brand: "",
    };
    expect(check("ТЭН WNA-35/2", heater).review.checks).toEqual([]);
    expect(check("ТЭН WNA-35/3", heater).review.checks.map((c) => c.kind)).toContain("model");
    expect(
      check("ТЭН WNA-35/2", { ...heater, overlay: "watermark" }).review.checks.map((c) => c.kind),
    ).toEqual(["watermark"]);
    expect(
      check("ТЭН WNA-35/2", {
        ...heater,
        description: "Керамический нагреватель",
      }).review.checks.map((c) => c.kind),
    ).toContain("identity");
  });
  it("does not erase an unreadable dimension after identifying a door bolt", () => {
    const bolt = {
      ...terminal,
      type: "задвижка дверная",
      category: "дверная задвижка",
      label: "",
      description: "Накладная задвижка с ригелем",
    };
    expect(check("Шпингалет накладной 120*40мм", bolt).review.checks.map((c) => c.kind)).toEqual([
      "unreadable",
    ]);
  });
});
