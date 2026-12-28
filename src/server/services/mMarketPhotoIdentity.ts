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
    /^(?:утеплитель для труб|теплоизоляция для труб|трубная (?:тепло)?изоляция|трубная теплоизоляционная оболочка)(?:\s|$)/u,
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
  ["bushing", /^(?:футорка|резьбовая (?:переходная )?втулка|втулка резьбовая)(?:\s|$)/u],
  ["adapter", /^(?:переход|переходник|трубный переходник|резьбовой переходник)(?:\s|$)/u],
  [
    "reducer",
    /^(?:редуктор|трубная редукция|редукция трубная|редукционный фитинг|редукционная муфта)(?:\s|$)/u,
  ],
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

// A later reading can provide a more specific term for the same part. Both
// readings and the title must corroborate it. Never equate arbitrary fittings.
export function corroboratesPhotoAlias(
  title: string,
  earlier: string,
  type: string,
  category: string,
  description = "",
  label = "",
) {
  const name = normalize(title),
    prior = normalize(earlier),
    current = normalize(type),
    group = normalize(category);
  const connector = /^бочонок нержавейка ([1-9]\d{1,2})\/\1 п\/п$/u.exec(name);
  if (connector && prior === "штуцер переходной")
    return (
      current === "ниппель" &&
      group === "резьбовой фитинг" &&
      label.trim() === connector[1] &&
      description.includes("наружной резьбой с обеих сторон")
    );
  if (/^бочонок желтый [1-9]\d{1,2}$/u.test(name) && prior === "штуцер")
    return (
      current === "ниппель" &&
      group === "сантехнический ниппель" &&
      !label &&
      description.includes("наружной резьбой на обоих концах")
    );
  if (name === "веник" && prior === "метла")
    return current === name && group === name && description.includes("хозяйственных веников");
  if (/^комб\. уголок с внут\. резьбой /u.test(name))
    return prior === "угольник" && current === "угольник с внутренней резьбой" && group === current;
  if (/^переход .+ [1-9]\d{0,2}\/[1-9]\d{0,2} п\/[пм]$/u.test(name))
    return (
      prior === "резьбовой переходник" &&
      ["резьбовой ниппель переходник", "переходник"].includes(current) &&
      /^резьбовой (?:фитинг )?переходник(?: для труб)?$/u.test(group)
    );
  if (
    /^канал\. переходник \d+[xх×]\d+ /u.test(name) &&
    /труб разного диаметра|трубами разного диаметра/iu.test(description)
  )
    return (
      (prior === "патрубок" && current === "переходник" && group === "переходник для труб") ||
      (prior === "отвод" &&
        current === "канализационный переход" &&
        group === "переход для канализационной трубы" &&
        /коническим переходом/iu.test(description))
    );
  if (prior === "трубный фитинг" && sewerPrefix.test(name))
    return (
      (/^канал\. сифон /u.test(name) &&
        current === "сифон для канализации" &&
        group === "канализационный сифон") ||
      (/^канал\. универсальный отвод /u.test(name) &&
        current === "канализационный отвод" &&
        group === current)
    );
  if (/^сифон для раковины без головы /u.test(name))
    return (
      prior === "гофрированный сливной шланг" &&
      current === "гибкий сифон" &&
      group === "сифон для раковины" &&
      /ребристая пластиковая трубка/iu.test(description)
    );

  if (
    /^футорка (?:латунная|желтый|чугунная|нержавейка) [1-9]\d{0,2}[/×хx][1-9]\d{0,2}$/u.test(name)
  )
    return (
      /^(?:переходная втулка|резьбовой переходник)$/u.test(prior) &&
      current === "резьбовая переходная втулка" &&
      group === "редукционная втулка"
    );
  if (/^уголок (?:чугун|нержавейка|латунь) [1-9]\d{1,2}(?: [мп]\/[мп])?$/u.test(name))
    return prior === "угольник" && current === "трубный отвод" && group === "резьбовой отвод";
  if (/^насадка миксер спиральная(?: |$)/u.test(name))
    return (
      prior === "мешалка" && current === "строительная насадка миксер" && group === "насадка миксер"
    );
  if (/^заглушка \d+ ппр(?: |$)/u.test(name))
    return prior === "колпачок" && current === "заглушка" && group === "заглушка для трубы";
  if (/^вентиль (?:ромбик|запорный) \d+$/u.test(name))
    return prior === "клапан запорный" && current === "вентиль" && group === "запорный вентиль";
  if (/^шина нулевая \d+$/u.test(name))
    return (
      prior === "клеммная колодка" &&
      current === "клеммная шина" &&
      group === "нулевая клеммная шина"
    );
  if (/^шланг \d+ layflat$/u.test(name))
    return prior === "плоский рукав" && current === "шланг" && group === "плоский шланг";
  return false;
}

// A loose label like “element” or “block” is not sufficient on its own.
// Look for independent structural evidence or a literal designation on the cover.
export function corroboratedPhotoKind(
  title: string,
  observation: { type: string; category: string; description: string; label: string },
) {
  const name = normalize(title);
  const type = normalize(observation.type);
  const category = normalize(observation.category);
  const description = normalize(observation.description);
  if (/(?:^| )(?:для|под|без|вместо|или|насадка|адаптер|ремкомплект)(?: |$)/u.test(name))
    return false;
  const code = /^кросс модуль ([1-9]\d{2,3})$/u.exec(name)?.[1];
  if (
    code &&
    /^(?:клеммная колодка|клеммный блок)$/u.test(type) &&
    /^клеммн(?:ая колодка|ый (?:распределительный )?блок)$/u.test(category)
  ) {
    const numbers = observation.label
      .split(/[\r\n]/u)
      .map((line) => line.trim())
      .filter((line) => /^\d{3,4}$/u.test(line));
    return numbers.length === 1 && numbers[0] === code;
  }
  if (/^тэн(?: |$)/u.test(name) && /^(?:погружной )?нагревательный элемент$/u.test(type)) {
    const model = /^тэн ([a-z]{2,8}) ?(\d{2,6}\/\d{1,3})$/u.exec(name);
    return (
      !!model &&
      normalize(observation.label) === model[1] + " " + model[2] &&
      /^(?:погружной тэн|(?:тэн|нагревательный элемент) (?:для )?водонагревателя)$/u.test(
        category,
      ) &&
      /(?:^| )трубчатый нагревательный элемент(?: |$)/u.test(description)
    );
  }
  if (/^шпингалет накладной /u.test(name) && type === "задвижка дверная")
    return (
      category === "дверная задвижка" &&
      description.includes("накладная") &&
      description.includes("ригелем")
    );
  if (/^нано скотч двусторонний /u.test(name))
    return type === "рулон двусторонней клейкой ленты" && category === "двусторонняя клейкая лента";
  if (/^поплавок железный \d+$/u.test(name))
    return (
      type === "поплавковый датчик уровня" &&
      category === type &&
      description.startsWith("металлический поплавковый датчик уровня жидкости")
    );
  if (/^уголок пластик \d+ (?:45|90)гр\. .*ппр(?: |$)/u.test(name))
    return (
      type === "отвод" &&
      category === "уголок для труб" &&
      description.includes("пластиковый трубный уголок")
    );
  if (/^уголок (?:нержавейка|чугун|латунь) [1-9]\d{1,2} м\/м$/u.test(name))
    return (
      type === "угольник" &&
      category === "угольник резьбовой" &&
      description.includes("угловой соединительный фитинг с внутренней резьбой на двух концах")
    );
  if (/^пробка радиаторная глухая (?:левая|правая)$/u.test(name))
    return (
      type === "резьбовая заглушка" &&
      category === "заглушка резьбовая" &&
      description.includes("герметичного закрытия резьбового отверстия") &&
      !/сквозн|проходн/u.test(description)
    );
  return false;
}

export function matchPhotoProductKind(title: string, type: string, category = ""): boolean | null {
  const name = normalize(title);
  const observedType = normalize(type);
  const observedCategory = normalize(category);
  const expected = kindOf(name);
  const observed = kindOf(observedType);
  if (
    sewerPrefix.test(name) &&
    /воздуховод|вентиляц|кабельн|электрическ/u.test(observedType + " " + observedCategory)
  )
    return false;
  if (
    expected === "breaker" &&
    observedCategory === "автоматический выключатель" &&
    /^автомат [сcbвd]\d{1,3} тройной(?: [a-zа-я0-9-]+){0,4}$/u.test(name)
  )
    return (
      observedType === "трехполюсный автоматический выключатель" ||
      observedType === "автоматический выключатель"
    );
  if (expected === "clip" && sewerPrefix.test(name) && observedType === "деталь крепления трубы")
    return observedCategory === "кронштейн для крепления трубы";
  if (
    expected === "angle" &&
    /^уголок (?:чугун|нержавейка|латунь) [1-9]\d{1,2}(?: [мп]\/[мп])?$/u.test(name) &&
    observedType === "трубный отвод"
  )
    return observedCategory === "резьбовой отвод";
  if (/^колосник для печи(?: |$)/u.test(name) && observedType === "решетка")
    return observedCategory === "колосниковая решетка";
  if (/^редуктор давления(?: |$)/u.test(name) && observedType === "клапан")
    return /^(?:редуктор давления воды|редукционный клапан)$/u.test(observedCategory);
  if (/^тэн wna-?\d+\/\d+$/u.test(name) && observedType === "нагревательный элемент")
    return observedCategory === "погружной тэн";
  if (/^электрическая лента пвх(?: |$)/u.test(name) && observedType === "изолента")
    return observedCategory === "изолента";
  if (!expected || !observed) return null;

  // A reduction is a pipe fitting only in the pipe context. Keep the
  // source connection method and both sizes, never infer them from the photo.
  if (expected === "adapter" && /^(?:трубная редукция|редукция трубная)(?: |$)/u.test(observedType))
    return (
      /^переход (?:сварной|стальной|чугунный) [1-9]\d{0,2}[/х×x][1-9]\d{0,2}$/u.test(name) &&
      /^(?:трубная редукция|редукция трубная)$/u.test(observedType) &&
      /^(?:трубная редукция|редукция трубная|трубные фитинги|фитинги для труб)$/u.test(
        observedCategory,
      )
    );
  if (expected === "adapter" && /^резьбовой переходник(?: |$)/u.test(observedType))
    return (
      isPlainTransition(name) &&
      twoSizes.test(name) &&
      /(?:^| )[мп]\/[мп]$/u.test(name) &&
      !electricalContext.test(observedCategory) &&
      pipeContext.test(observedCategory)
    );
  if (expected === "bushing" && observedType === "резьбовая переходная втулка")
    return (
      twoSizes.test(name) &&
      /^(?:редукционная втулка|резьбовая втулка|трубные фитинги)$/u.test(observedCategory)
    );
  if (expected === "pipe-insulation" && observedType === "трубная теплоизоляционная оболочка")
    return (
      /^утеплитель для труб [1-9]\d{0,2}(?: мм)?$/u.test(name) &&
      observedCategory === "теплоизоляция для труб"
    );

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

  // Single-size metal fittings use the nominal bore without a unit.
  // Require independent fitting evidence so a brush, bracket or ruler cannot pass.
  if (
    expected === "hose-barb" &&
    observed === "hose-barb" &&
    /^ерш (?:стальной|латунный) [1-9]\d{1,2}$/u.test(name) &&
    /^штуцер(?: для шланга)?$/u.test(observedType)
  )
    return /^(?:фитинги?|трубные фитинги|штуцеры|штуцер переходной)$/u.test(observedCategory);
  if (
    expected === "angle" &&
    observed === "angle" &&
    /^уголок (?:чугун|нержавейка|латунь) [1-9]\d{1,2}(?: [мп]\/[мп])?$/u.test(name)
  )
    return /^(?:угольник|уголок) (?:резьбовой|трубный|с (?:внутренней|наружной) резьбой)$/u.test(
      observedType,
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

  if (
    expected === "nipple" &&
    observedType === "ниппель" &&
    /^бочонок желтый [1-9]\d{1,2}$/u.test(name)
  )
    return observedCategory === "сантехнический ниппель";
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
