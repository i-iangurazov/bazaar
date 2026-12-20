import type { DraftContent } from "@/lib/mMarketDraft";

export type PublicDraftReference = {
  brand: string;
  model: string;
  type: string;
  description: string;
  color: string;
  sourceUrl: string;
  variant: string;
  manufacturer?: string;
  colorSources?: string[];
};

// Public catalog facts checked 2026-12-20. Match the *whole* remaining title:
// a compatible accessory, clone, second article or extra rating is not the variant.
// Retailer pages corroborate color only. Never use them as manufacturer evidence.
const whiteSources: Record<string, string[]> = {
  "А-5007": [
    "https://stm03.ru/shop/сифон-бутылочный-orio-3-1-2х40-а-5007/",
    "https://aqua-ritm.ru/dushevye-lotki-i-sifony/sifon-dlya-rakoviny-orio-3-1-2kh40-mm-s-kruglym-perelivom-a-5007.html",
  ],
  "А-70089": [
    "https://poryadok.ru/catalog/sifony/9532/",
    "https://kit-shop.kz/catalog/komplektuyushchie/sifony/sifony-dlya-vanny/1357/",
  ],
  "P-31009": [
    "https://www.remont3000.ru/catalog/sifony_i_manzhety/orio_r_31009_sifon_dlya_pissuarov_1_1_4_s_dvumya_manzhetami_i_gibkoy_truboy_/",
    "https://mirsan.by/catalog/product/sifon-dlya-pissuara-butylochnyy-litoy-vypusk-1-1-4-x40-gofrirovannyy-40kh40-50-manzheta-d40-46-orio-/",
  ],
  "А-3013": [
    "https://yunimag.ru/goods/606065-sifon-dlya-umyvalnikamoyki-1-12x4050-gofr-l470-1250-nerzhsetka-a-3013-orio.html",
    "https://stroyudacha.ru/products/20532-sifon-gofrirovannyy-1-1-2-40-50h470-1250-mm-orio-a-3013.html",
  ],
  "А-40079": [
    "https://www.vseinstrumenti.ru/product/butylochnyj-sifon-orio-3-1-2h40-s-perelivom-gibkoj-truboj-40-40-50-a-40079-1714259/",
    "https://alexonline.ru/sifony/sifon-butylochnyj-3-1-2-h40-mm-s-perelivom-i-gibkoj-truboj-40-40-50-orio-a-40079",
  ],
};
type Fact = [
  model: string,
  alternate: RegExp,
  type: string,
  fact: string,
  sourceUrl: string,
  officialColor?: string,
];
const orio: Fact[] = [
  [
    "С-990Р",
    /^гофра (?:для )?унитаза$/u,
    "Гофрированный слив для унитаза",
    "Слив для унитаза с регулировкой длины от 220 до 480 мм.",
    "https://orio.ru/c990p",
  ],
  [
    "А-4178",
    /^пробка для ванны$/u,
    "Пробка для сифона",
    "Пробка из ПВХ для сифона 1½ дюйма, диаметр пробки 45 мм.",
    "https://orio.ru/a4178",
  ],
  [
    "А-5007",
    /^сифон бутылочный с круглым переливом$/u,
    "Бутылочный сифон",
    "Бутылочный сифон с круглым переливом, присоединение 3½ дюйма и выход 40 мм.",
    "https://orio.ru/a5007",
  ],
  [
    "А-70089",
    /^сифон (?:для )?ванны$/u,
    "Сифон для ванны",
    "S-образный сифон для ванны. Есть перелив, пластиковая решётка 70 мм и гибкий отвод 40/50 мм.",
    "https://orio.ru/a70089",
  ],
  [
    "А-23089",
    /^сифон (?:для )?ванны$/u,
    "Сифон для ванны",
    "Полуавтоматический S-образный сифон для ванны с переливом и гибким отводом 40/50 мм.",
    "https://orio.ru/a23089",
  ],
  [
    "А-82589",
    /^сифон для душевого поддона$/u,
    "Сифон для душевого поддона",
    "Регулируемый сифон душевого поддона с гибким отводом 40/50 мм.",
    "https://orio.ru/a82589",
  ],
  [
    "К-40090",
    /^сифон для мойки$/u,
    "Двойной сифон для мойки",
    "Одноуровневый двойной бутылочный сифон, без выпусков. Присоединение 1½ дюйма, выход 40 мм.",
    "https://orio.ru/k40090",
  ],
  [
    "P-31009",
    /^сифон для писсуара$/u,
    "Сифон для писсуара",
    "Сифон писсуара с присоединением 1¼ дюйма и выходом 40 мм.",
    "https://orio.ru/p31009",
  ],
  [
    "А-3013",
    /^сифоны? для раковины$/u,
    "Гофрированный сифон",
    "Гибкая труба с выпуском, длина до 1250 мм, подключение 1½ дюйма и выход 40/50 мм.",
    "https://orio.ru/a3013",
  ],
  [
    "А-40079",
    /^сифон (?:для )?кухонной мойки$/u,
    "Бутылочный сифон для мойки",
    "Сифон для мойки с переливом и гибкой трубой 40/50 мм, выпуск 3½ дюйма.",
    "https://orio.ru/a40079",
  ],
  [
    "С-4910",
    /^труба (?:для )?унитаза с отводом$/u,
    "Фановая труба для унитаза",
    "Фановая труба с дополнительным отводом диаметром 40 мм.",
    "https://orio.ru/c4910",
  ],
  [
    "А-80089",
    /^сифон для ванны(?: с выпуском)?$/u,
    "Сифон для ванны",
    "Регулируемый слив ванны с переливом, стальными чашками и пробкой на латунной цепочке. Выход 40/50 мм.",
    "https://orio.ru/a80089",
  ],
  [
    "А-60089",
    /^сифон (?:для )?ванны$/u,
    "Сифон для ванны",
    "Регулируемый сифон с пластиковой решёткой 70 мм и переливом. Отвод подключается к трубе 40 или 50 мм.",
    "https://orio.ru/a60089",
  ],
  [
    "К-4059",
    /^сифон двойной бутылочный одноуровневый с одним отводом$/u,
    "Двойной бутылочный сифон",
    "Оба слива находятся на одном уровне. Есть один отвод под стиральную машину. Диаметр выхода 40 мм.",
    "https://orio.ru/k4059",
  ],
  [
    "А-5012",
    /^сифон бутылочный с круглым переливом и одним отводом$/u,
    "Бутылочный сифон",
    "Сифон для мойки с круглым переливом и одним отводом под бытовую технику. Присоединение 3½ дюйма, выход 40 мм.",
    "https://orio.ru/a5012",
  ],
  [
    "А-4009",
    /^сифон двойной бутылочный двухуровневый$/u,
    "Двойной бутылочный сифон",
    "Двухуровневый слив с парой чашек диаметром 70 мм. Подключение к канализации через отвод 40 мм.",
    "https://orio.ru/a4009",
  ],
  [
    "К-40093",
    /^сифон двойной бутылочный разноуровневый$/u,
    "Двойной бутылочный сифон",
    "Для двух чаш мойки разной глубины. Предусмотрены круглый и прямоугольный переливы и один отвод для техники.",
    "https://orio.ru/k40093",
  ],
  [
    "А-20589",
    /^сифон$/u,
    "Сифон для душевого поддона",
    "Для неглубокого поддона. S-образный слив с выпуском клик-клак и гибким отводом 40/50 мм.",
    "https://orio.ru/a20589",
  ],
  [
    "А-42589",
    /^сифон душевого поддона$/u,
    "Сифон для душевого поддона",
    "Для неглубокого душевого поддона без перелива. S-образный слив с гибкой трубой 40/50 мм.",
    "https://orio.ru/a42589",
  ],
  [
    "А-30135",
    /^(?:сифон )?гибкая труба с выпуском и одним отводом$/u,
    "Гибкая труба с выпуском",
    "Длина трубы 1250 мм. Предусмотрен один отвод для подключения стиральной или посудомоечной машины.",
    "https://orio.ru/a30135",
  ],
  [
    "АС-1012",
    /^гофра (?:для )?раковины$/u,
    "Гибкая труба",
    "Гофрированная труба без выпуска. Присоединение 1½ дюйма, выход 40 мм, длина до 650 мм.",
    "https://orio.ru/ac1012",
  ],
  [
    "АС-30125",
    /^сифон$/u,
    "Гофрированный сифон",
    "Удлинённый слив с отводом для бытовой техники. Для выхода 40 мм предусмотрен переходник на 50 мм.",
    "https://orio.ru/ac30125",
    "Белый",
  ],
  [
    "В-4276",
    /^отражатель$/u,
    "Сантехнический отражатель",
    "Пластиковый отражатель закрывает стык отвода сифона с канализационной трубой диаметром 40 мм.",
    "https://orio.ru/b4276",
    "Белый",
  ],
  [
    "АВ-2231",
    /^минисифон$/u,
    "Минисифон для стиральной машины",
    "Сухой затвор препятствует проникновению запахов из канализации через слив стиральной машины.",
    "https://orio.ru/ab2231",
    "Белый",
  ],
  [
    "ТО-2115",
    /^трап(?: пластик)?$/u,
    "Вертикальный трап",
    "Трап с гидрозатвором и пластиковой решёткой 150 × 150 мм. Вертикальный выход 50 мм.",
    "https://orio.ru/to2115",
  ],
  [
    "ТО-3110",
    /^трап(?: горизонтальный)?$/u,
    "Горизонтальный трап",
    "Напольный слив с регулируемой высотой и боковым выпуском 50 мм. Пластиковая решётка 100 × 100 мм.",
    "https://orio.ru/to3110",
  ],
  [
    "ТО-3210",
    /^трап(?: горизонтальный)?$/u,
    "Горизонтальный трап",
    "Напольный слив с гидрозатвором и боковым выпуском 50 мм. Решётка из нержавеющей стали 100 × 100 мм.",
    "https://orio.ru/to3210",
  ],
];
const akfix: Fact[] = [
  [
    "310",
    /^жидкие гвозди$/u,
    "Монтажный клей",
    "Акриловый клей Akfix 310 для монтажных работ. Основа клея водная, после высыхания его можно окрашивать.",
    "https://www.akfix.com/category/adhesives-glues/310-montage-adhesive-water-based-paintable",
  ],
  [
    "805",
    /^пена монтажная$/u,
    "Монтажная пена",
    "Монтажная пена Akfix 805 на полиуретановой основе для заполнения зазоров и пустот.",
    "https://ru.akfix.com/ru/krepezh/805-mnogocelevaya-poliuretanovaya-montazhnaya-pena",
  ],
  [
    "805P",
    /^пена монтажная$/u,
    "Монтажная пена",
    "Полиуретановая пена Akfix 805P для монтажных работ. Наносится с помощью пистолета.",
    "https://ru.akfix.com/ru/krepezh/805p-mnogocelevaya-professionalnaya-poliuretanovaya-pena",
  ],
  [
    "960P",
    /^пена[ -]клей(?: для пенополистирола)?$/u,
    "Клей-пена",
    "Полиуретановая клей-пена Akfix 960P для крепления плит из пенополистирола.",
    "https://akfix.com/category/adhesives-glues/960p-adhesive-pu-gun-foam",
  ],
  [
    "100E",
    /^силикон(?: белый| прозрачный)?$/u,
    "Силиконовый герметик",
    "Универсальный силиконовый герметик Akfix 100E для герметизации швов и соединений.",
    "https://ru.akfix.com/ru/germetiki/100e-universalnyj-silikonovyj-germetik",
  ],
];

for (const intake of [true, false]) {
  const series = intake ? "ШЗ" : "ШСМП";
  const label = intake ? "Заливной шланг" : "Сливной шланг";
  const type = label + " для стиральной машины";
  for (const length of [100, 150, 200, 250, 300, 350, 400, 450, 500]) {
    orio.push([
      series + "-" + length,
      intake ? /^заливной шланг$/u : /^сливной шланг$/u,
      type,
      type + " из ПВХ длиной " + length + " см.",
      intake ? "https://orio.ru/hose_inlet_shz" : "https://orio.ru/hose_drain_shsmp",
    ]);
  }
}

// Manufacturer's GTIN table: https://santehkrep.ru/партнерам/работа-с-маркированной-продукцией/gtin-катюша/
const packs: [gtin: string, article: string, item: string, grams: number, slug: string][] = [
  ["04640448750042", "2.2.3", "сантехпаста", 250, "сантехпаста"],
  ["04649752681059", "2.2.4", "сантехпаста с леном", 20, "комплект-1-паста-20-лен"],
  ["04649752681042", "2.2.5", "сантехпаста с леном", 65, "комплект-2-паста-65-лен"],
  ["04640448750059", "2.2.7", "сантехсмазка", 65, "сантехсмазка"],
  ["04640448750066", "2.2.8", "сантехсмазка", 250, "сантехсмазка"],
];

const normalize = (value: string) =>
  value.toLowerCase().replace(/ё/g, "е").replace(/[‑–‐]/g, "-").replace(/\s+/g, " ").trim();
const article = (value: string) =>
  normalize(value)
    .replace(/а/g, "a")
    .replace(/к/g, "k")
    .replace(/в/g, "b")
    .replace(/т/g, "t")
    .replace(/о/g, "o")
    .replace(/с/g, "c")
    .replace(/р/g, "p")
    .replace(/е/g, "e")
    .replace(/^([abkcp]|ab|ac|to|шз|шcмп)-(?=\d)/, "$1")
    .replace(/^(шз|шcмп)(\d+) ?cм$/, "$1$2");
const compatible = (value: string, expected: string) =>
  !value.trim() || normalize(value) === normalize(expected);

function chintReference(name: string, current: DraftContent): PublicDraftReference | null {
  const match = /^автомат [cс](\d+) (двойной|тройной) (nxb-63|nxble-63y) chint$/u.exec(name);
  if (!match) return null;
  const [, amps, poles, modelName] = match;
  const differential = modelName === "nxble-63y";
  // The model-specific manufacturer's manual for NXBLE-63Y covers 1P+N,
  // and the NXB-63 Intertek verification explicitly covers 2P and 3P.
  // Without a pole count or with an extra rating, the title is not an exact variant.
  if (
    !(
      differential ? /^(6|10|16|20|25|32|40|50|63)$/ : /^(1|2|3|4|6|10|16|20|25|32|40|50|63)$/
    ).test(amps) ||
    (differential && poles !== "двойной")
  )
    return null;
  const model = modelName.toUpperCase();
  const manufacturer = "Zhejiang Chint Electrics Co., Ltd.";
  const type = differential ? "Дифференциальный автомат" : "Автоматический выключатель";
  if (
    !compatible(current.model, model) ||
    !compatible(current.manufacturer, manufacturer) ||
    (current.type.trim() &&
      !compatible(current.type, type) &&
      !(differential && compatible(current.type, "Автоматический выключатель")))
  )
    return null;
  const poleLabel = differential ? "1P+N" : poles === "двойной" ? "2 полюса" : "3 полюса";
  return {
    brand: "CHINT",
    manufacturer,
    model,
    type,
    color: "",
    variant: model + " C" + amps + " · " + poleLabel,
    description:
      type +
      " CHINT " +
      model +
      ", характеристика C, номинальный ток " +
      amps +
      " А, " +
      poleLabel +
      ". Защищает цепь от перегрузки и короткого замыкания" +
      (differential ? ", а также от утечки тока." : "."),
    sourceUrl: differential
      ? "https://www.chintglobal.com/content/dam/chint/global/product-center/low-voltage/iec/final-power-distribution/rcbo/nxble-63y/manual/NXBLE-63Y-RCBO-Manual.pdf"
      : "https://www.chintglobal.com/content/dam/chint/global/product-center/low-voltage/iec/final-power-distribution/mcb/nxb-63/certificate/2407-NXB-63-MCB-CE%20Certificate.pdf",
  };
}

// This function only suggests draft fields. Nothing returned here confirms a maker.
export function publicDraftReference(
  name: string,
  current: DraftContent,
  barcodes: string[],
): PublicDraftReference | null {
  const breakerReference = chintReference(normalize(name), current);
  if (breakerReference) return breakerReference;
  // Some drain labels print the two-letter series and four digits separately.
  const tokens = normalize(name)
    .replace(/(^| )([тt][оo]) (\d{4})(?= |$)/gu, "$1$2-$3")
    .split(" ");
  const gtins = new Set(
    barcodes
      .map((code) => code.trim())
      .filter(Boolean)
      .map((code) => (/^\d{13}$/.test(code) ? "0" + code : code)),
  );
  const pack = packs.find(([gtin]) => gtins.has(gtin));
  if (pack) {
    const [, model, item, grams, slug] = pack;
    const type = item === "сантехсмазка" ? "Сантехническая смазка" : "Сантехническая паста";
    const variant = item + " " + grams + " г";
    const manufacturer = "ООО «Катюша»";
    if (
      gtins.size !== 1 ||
      !tokens.includes("сантехкреп") ||
      !compatible(current.type, type) ||
      !compatible(current.model, model) ||
      !compatible(current.manufacturer, manufacturer)
    )
      return null;
    tokens.splice(tokens.indexOf("сантехкреп"), 1);
    const label = tokens
      .join(" ")
      .replace("с льном", "с леном")
      .replace(/ россия$/, "")
      .replace(/(\d) ?гр?\.?$/, "$1 г");
    if (label !== variant) return null;
    return {
      brand: "СантехКреп",
      model,
      type,
      description:
        type +
        " СантехКреп, артикул " +
        model +
        ", масса " +
        grams +
        " г." +
        (item.includes("леном") ? " В комплект входит лён." : ""),
      color: "",
      sourceUrl: "https://santehkrep.ru/product/" + slug + "/",
      variant: variant.replace("леном", "льном"),
      manufacturer,
    };
  }
  const orioIndex = tokens.findIndex((word) => /^[оo][рr][иi][оo]$/u.test(word));
  const isOrio = orioIndex >= 0;
  const brandIndex = isOrio ? orioIndex : tokens.indexOf("akfix");
  if (brandIndex < 0) return null;
  tokens.splice(brandIndex, 1);
  if (isOrio && tokens[tokens.length - 1] === "россия") tokens.pop();
  const ids = tokens.map(article);
  for (const [model, alternate, type, fact, sourceUrl, officialColor] of isOrio ? orio : akfix) {
    const code = article(model);
    const index = ids.indexOf(code);
    if (index < 0) continue;
    const label = tokens.filter((_, i) => i !== index).join(" ");
    const matches = (value: string) => value === normalize(type) || alternate.test(value);
    const kind = normalize(current.type);
    const generic =
      (kind === "сифон" && type.toLowerCase().includes("сифон")) ||
      (kind === "шланг" && type.includes("шланг"));
    if (
      (!matches(label) && !(isOrio && !label)) ||
      (kind && !generic && !matches(kind)) ||
      (model === "100E" && /^силикон /.test(kind) && kind !== label) ||
      (current.model.trim() && article(current.model) !== code)
    )
      continue;
    const brand = isOrio ? "ОРИО" : "Akfix";
    const colorSources = whiteSources[model];
    const color =
      officialColor ??
      (colorSources || label.endsWith(" белый")
        ? "Белый"
        : label.endsWith(" прозрачный")
          ? "Прозрачный"
          : "");
    if (
      (color && !compatible(current.color, color)) ||
      (isOrio && !compatible(current.manufacturer, brand))
    )
      return null;
    return {
      brand,
      model,
      type,
      description: isOrio ? brand + " " + model + ". " + fact : fact,
      color,
      sourceUrl,
      variant: [type, model, color].filter(Boolean).join(" · "),
      ...(isOrio ? { manufacturer: brand } : {}),
      ...(colorSources ? { colorSources: [...colorSources] } : {}),
    };
  }
  return null;
}
