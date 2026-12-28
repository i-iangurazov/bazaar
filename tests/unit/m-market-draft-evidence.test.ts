import { describe, expect, it } from "vitest";
import {
  draftObservation,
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
const check = (name: string, extra: Partial<typeof sample> = {}) =>
  reconcileDraft(name, ["Клапаны"], { ...sample, ...extra }, true);
describe("MMarket evidence before draft fill", () => {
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
