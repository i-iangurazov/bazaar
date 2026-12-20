import { describe, expect, it } from "vitest";
import {
  draftObservation,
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
    expect(initial.content.manufacturer).toBe("");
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
    ).toBe("");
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
    ).toBe("");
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
