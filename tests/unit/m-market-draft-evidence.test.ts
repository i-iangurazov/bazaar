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
