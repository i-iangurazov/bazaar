// Compare independently observed physical product types with catalog shorthand.
// Do not infer identity from a marketplace category alone or from a shared
// accessory/parent noun. A null result leaves unfamiliar names to the existing
// lexical matcher; a false result is a concrete conflict or an unsafe alias.
const normalize = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\d/×.]+/gu, " ")
    .trim();

const sewerPrefix = /^(?:канал\.|канализация\.?|канализационный|канализационная)\s+/u;
const pipeContext =
  /(?:^|\s)(?:канал\.|канализац\p{L}*|фитинг\p{L}*|труб\p{L}*|резьб\p{L}*|ппр|пвх|пнд|п\/п|сантех\p{L}*|шланг\p{L}*)(?:\s|$)/u;
const pipeMaterial = /(?:^|\s)(?:латун\p{L}*|нержав\p{L}*|стальн\p{L}*|чугун\p{L}*)(?:\s|$)/u;
const twoSizes = /(?<!\d)\d{1,3}\s*[/×хx]\s*\d{1,3}(?!\d)/u;
const isPlumbingTitle = (title: string) =>
  pipeContext.test(title) || (pipeMaterial.test(title) && twoSizes.test(title));

const kinds = [
  [
    "rcbo",
    /^(?:дифавтомат|авдт|дифференциальный автомат(?:ический выключатель)?|автомат(?:ический выключатель)? дифференциальный)(?:\s|$)/u,
  ],
  ["rcd", /^(?:узо|устройство защитного отключения)(?:\s|$)/u],
  ["breaker", /^(?:автомат|автоматический выключатель)(?:\s|$)/u],
  [
    "pipe-insulation",
    /^(?:утеплитель для труб|теплоизоляция для труб|трубная (?:тепло)?изоляция)(?:\s|$)/u,
  ],
  [
    "led-bulb",
    /^(?:led лампочка|светодиодная лампочка|светодиодная лампа|лампа светодиодная|лампочка led)(?:\s|$)/u,
  ],
  ["angle-grinder", /^(?:болгарка|ушм|угловая шлифовальная машина|угловая шлифмашина)(?:\s|$)/u],
  ["tubular-heater", /^(?:тэн|трубчатый (?:электронагреватель|нагревательный элемент))(?:\s|$)/u],
  ["anchor", /^(?:анкер|анкерный болт)(?:\s|$)/u],
  ["tape", /^(?:скотч|клейкая лента|самоклеящаяся лента)(?:\s|$)/u],
  ["nipple", /^(?:бочата|бочонок|ниппель|резьбовой ниппель)(?:\s|$)/u],
  ["bushing", /^(?:футорка|резьбовая втулка|втулка резьбовая)(?:\s|$)/u],
  ["adapter", /^(?:переход|переходник|трубный переходник)(?:\s|$)/u],
  ["reducer", /^(?:редуктор|редукционный фитинг|редукционная муфта)(?:\s|$)/u],
  ["extension", /^(?:удлинитель|резьбовой удлинитель)(?:\s|$)/u],
  ["hose-barb", /^(?:ерш|резьбовой штуцер|штуцер)(?:\s|$)/u],
  ["elbow", /^(?:отвод|колено|трубное колено)(?:\s|$)/u],
  ["angle", /^(?:уголок|угольник)(?:\s|$)/u],
  ["tee", /^(?:тройник|трубный тройник)(?:\s|$)/u],
  ["cross", /^(?:крестовина)(?:\s|$)/u],
  ["coupling", /^(?:муфта|соединительная муфта)(?:\s|$)/u],
  ["plug", /^(?:заглушка|трубная заглушка)(?:\s|$)/u],
  ["inspection", /^(?:ревизия)(?:\s|$)/u],
  ["clip", /^(?:клипса|кронштейн держатель|держатель|кронштейн)(?:\s|$)/u],
  ["clamp", /^(?:хомут|трубный хомут)(?:\s|$)/u],
  ["cable-tie", /^(?:кабельная стяжка|стяжка кабельная)(?:\s|$)/u],
  ["busbar", /^(?:шина|нулевая шина|шина заземления|клеммная шина)(?:\s|$)/u],
  ["terminal", /^(?:клеммная колодка|нулевая клеммная колодка|клеммник)(?:\s|$)/u],
  ["locknut", /^(?:контргайка|стопорная гайка)(?:\s|$)/u],
  ["nut", /^(?:гайка|накидная гайка|шестигранная гайка)(?:\s|$)/u],
  ["threaded-union", /^(?:сгон)(?:\s|$)/u],
  ["lamp-socket", /^(?:ламповый патрон|патрон для лампы)(?:\s|$)/u],
  ["filter", /^(?:фильтр|сетчатый фильтр)(?:\s|$)/u],
  ["valve", /^(?:клапан|обратный клапан)(?:\s|$)/u],
  ["faucet", /^(?:смеситель)(?:\s|$)/u],
  ["gasket", /^(?:прокладка)(?:\s|$)/u],
] as const;

type Kind = (typeof kinds)[number][0];
const kindOf = (value: string): Kind | undefined => {
  const head = value.replace(sewerPrefix, "");
  if (
    sewerPrefix.test(value) &&
    /^(?:универсальный отвод|радиальный отвод|полуотвод)(?:\s|$)/u.test(head)
  )
    return "elbow";
  // A transition explicitly named a reducing nipple is still a nipple.
  if (/^переход\s+(?:бочонок|бочата|ниппель)(?:\s|$)/u.test(head)) return "nipple";
  return kinds.find(([, pattern]) => pattern.test(head))?.[0];
};

const isPlainTransition = (text: string) => /^переход(?:\s|$)/u.test(text);
const reducerIsFitting = (type: string, category: string) =>
  !/(?:^|\s)(?:давлен\p{L}*|газов\p{L}*|механическ\p{L}*)(?:\s|$)/u.test(type) &&
  (/^редукционн\p{L}*\s+(?:фитинг|муфта)(?:\s|$)/u.test(type) ||
    pipeContext.test(type) ||
    /(?:^|\s)(?:фитинг\p{L}*|пластиковые соединения|металлические соединения)(?:\s|$)/u.test(
      category,
    ));
const electricalContext = /(?:^|\s)(?:usb|электрическ\p{L}*|розетк\p{L}*|кабел\p{L}*)(?:\s|$)/u;
const busPurpose = (value: string) =>
  /(?:^|\s)нулев\p{L}*(?:\s|$)/u.test(value)
    ? "neutral"
    : /(?:^|\s)заземлен\p{L}*(?:\s|$)/u.test(value)
      ? "ground"
      : undefined;

export function matchPhotoProductKind(title: string, type: string, category = ""): boolean | null {
  const name = normalize(title);
  const observedType = normalize(type);
  const observedCategory = normalize(category);
  const expected = kindOf(name);
  const observed = kindOf(observedType);
  if (!expected || !observed) return null;

  // “Переход” denotes a fitting in plumbing catalogs, but it is not
  // interchangeable with an arbitrary reducer, pressure regulator or nipple.
  if (expected === "adapter" && observed === "reducer")
    return (
      (isPlumbingTitle(name) || twoSizes.test(name)) &&
      reducerIsFitting(observedType, observedCategory)
    );
  if (
    expected === "adapter" &&
    observed === "adapter" &&
    isPlainTransition(name) !== isPlainTransition(observedType)
  )
    return (
      !electricalContext.test(observedType) &&
      (isPlumbingTitle(name) || twoSizes.test(name) || pipeContext.test(observedType))
    );

  if (expected === "hose-barb" && observed === "hose-barb" && /^ерш(?:\s|$)/u.test(name))
    return (
      isPlumbingTitle(name) || twoSizes.test(name) || /штуцер(?: для )?шланг/u.test(observedType)
    );

  if (
    expected === "elbow" &&
    observed === "elbow" &&
    !name.includes("отвод") &&
    !observedType.includes("колено")
  )
    return isPlumbingTitle(name) || twoSizes.test(name) || pipeContext.test(observedType);
  if (
    expected === "elbow" &&
    observed === "elbow" &&
    /колено/u.test(observedType) &&
    !/колено/u.test(name)
  )
    return isPlumbingTitle(name) || twoSizes.test(name) || pipeContext.test(observedType);
  if (
    expected === "angle" &&
    observed === "angle" &&
    /угольник/u.test(observedType) &&
    /уголок/u.test(name)
  )
    return isPlumbingTitle(name) || (twoSizes.test(name) && pipeContext.test(observedType));

  if (expected === "clip" && observed === "clamp")
    return sewerPrefix.test(name) && pipeContext.test(observedType);
  if (expected === "clamp" && observed === "cable-tie")
    return (
      !pipeContext.test(name) &&
      (/(?:^|\s)(?:кабельн\p{L}*|нейлонов\p{L}*)(?:\s|$)/u.test(name) ||
        (twoSizes.test(name) && /(?:^|\s)пластик\p{L}*(?:\s|$)/u.test(name)))
    );
  if (expected === "busbar" && observed === "terminal")
    return (
      !!busPurpose(name) && busPurpose(name) === busPurpose(observedType + " " + observedCategory)
    );

  // In particular, a threaded union or extension is not automatically an
  // adapter and a lamp socket is never a pipe coupling.
  if (expected !== observed) return false;

  if (expected === "led-bulb") {
    // “Lamp” can also describe a luminaire or a complete appliance. Restrict
    // this alias to standard bulb bases and an independently seen bulb.
    return (
      /(?:^| )[eе](?:14|27|40)(?: |$)/u.test(name) &&
      /^(?:светодиодная лампа|лампа светодиодная|светодиодная лампочка|led лампочка|лампочка led)$/u.test(
        observedType,
      )
    );
  }
  // A generic bracket may have a different purpose than a sewer pipe clip.
  if (expected === "clip" && /клипса/u.test(name) && !/клипса/u.test(observedType))
    return (
      sewerPrefix.test(name) &&
      (pipeContext.test(observedType) || pipeContext.test(observedCategory))
    );

  // An ordinary barrel and a threaded pipe nipple are different objects.
  if (
    expected === "nipple" &&
    /^бочонок(?:\s|$)/u.test(name) &&
    !/^бочонок(?:\s|$)/u.test(observedType)
  )
    return isPlumbingTitle(name) || (pipeMaterial.test(name) && pipeContext.test(observedType));

  if (
    expected === "breaker" &&
    /^автомат(?:\s|$)/u.test(name) &&
    /автоматический выключатель/u.test(observedType)
  )
    return !/(?:^|\s)(?:игрушечн\p{L}*|игров\p{L}*|торгов\p{L}*|стиральн\p{L}*)(?:\s|$)/u.test(
      name,
    );

  if (expected === "busbar" && busPurpose(name) && busPurpose(observedType))
    return busPurpose(name) === busPurpose(observedType);

  return true;
}
