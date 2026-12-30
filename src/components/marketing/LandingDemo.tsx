"use client";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { marketingSolutionPath } from "@/lib/marketingSolutions";
import Image from "next/image";
import Link from "next/link";
import { useMemo, useState } from "react";
import {
  ShoppingBag,
  Package,
  ChartNoAxesCombined,
  Store,
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Plus,
  Minus,
  X,
  Check,
  ReceiptText,
  Truck,
  Boxes,
  ScanBarcode,
  Users,
  ChevronRight,
  RotateCcw,
  MousePointer2,
  CodeXml,
  Mail,
} from "lucide-react";
import { BaamIcon } from "@/components/baam-icon";
import type { MarketingCopy } from "@/content/marketing";
import { SalesWave, spline } from "./SalesWave";

const stock = [24, 18, 42, 11],
  warehouse = [86, 45, 120, 38],
  prices = [690, 790, 549.5, 1190],
  products = ["mug", "candle", "coffee", "carafe"];
const empty = () => stock.map(() => 0);
const total = (counts: number[]) => counts.reduce((sum, n, i) => sum + prices[i] * n, 0);
const osNames = ["M-Market", "Bakai Store", "O! Market", "Bazaar API", "Email Marketing"];
const icons = {
  ShoppingBag,
  Package,
  ChartNoAxesCombined,
  BAAM: BaamIcon,
  Store,
  ReceiptText,
  Truck,
  ScanBarcode,
  Users,
  Boxes,
};
const featureIcons = [ReceiptText, Boxes, Package, Users, Store, ChartNoAxesCombined];
const photo = (file: string) => (
  <Image
    unoptimized
    src={"/retails/gallery-teply-dom-20261113/" + file + ".webp"}
    alt=""
    width={360}
    height={260}
  />
);
const logo = <Image src="/brand/icon.png" width={46} height={43} unoptimized alt="Bazaar" />;
const sales = [
  [2400, 3300, 4900, 9300, 8050, 6660, 8240],
  [41600, 55900, 42100, 22400, 27400, 55390, 42850],
  [119800, 225400, 245720, 157900, 112260, 287640],
];
function seg(labels: string[], selected: number, pick: (i: number) => void) {
  return (
    <div className="seg" style={{ "--period": selected } as React.CSSProperties}>
      {labels.map((label, i) => (
        <button
          key={label}
          type="button"
          aria-pressed={selected === i}
          onClick={() => pick(i)}
          className={selected === i ? "on" : ""}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function LandingDemo({
  copy,
  channels,
  solutions,
  locale,
}: {
  copy: Pick<
    MarketingCopy,
    "stories" | "preview" | "features" | "hero" | "nav" | "platform" | "commerce"
  >;
  channels: string[];
  solutions: { pos: string; inventory: string };
  locale: string;
}) {
  const t = (ru: string, kg: string, en: string) =>
    locale === "en" ? en : locale === "kg" ? kg : ru;
  const [cart, update] = useState(empty),
    [sold, record] = useState(empty),
    [receipt, print] = useState<number[] | null>(null);
  const [locationTab, location] = useState(0),
    [tab, change] = useState(0),
    [topic, ask] = useState(0),
    [feature, choose] = useState(0),
    [channel, connect] = useState(0);
  const extra = total(sold),
    left = (i: number) => stock[i] - sold[i];
  const adjust = (i: number, by: number) => {
    print(null);
    update((current) =>
      current.map((n, j) => (i === j ? Math.max(0, Math.min(left(i), n + by)) : n)),
    );
  };
  function sell() {
    if (receipt) {
      print(null);
      return;
    }
    if (!total(cart)) return;
    record(sold.map((n, i) => n + cart[i]));
    print(cart);
    update(empty());
    location(0);
  }
  const demo = () =>
    t("Демо-магазин «Тёплый дом»", "«Жылуу үй» демо-дүкөнү", "Warm Home · demo shop");
  const period = () => [
    t("День", "Күн", "Day"),
    t("Неделя", "Апта", "Week"),
    t("Месяц", "Ай", "Month"),
  ];
  const names = () => [
    t("Кружка", "Кружка", "Mug"),
    t("Свеча", "Шам", "Candle"),
    t("Кофе", "Кофе", "Coffee"),
    t("Графин", "Графин", "Carafe"),
  ];
  const money = (n: number) =>
    n.toLocaleString(locale === "en" ? "en-US" : "ru-RU") + t(" сом", " сом", " KGS");
  const revenue = () => t("Выручка", "Түшүм", "Revenue");
  const buckets = () =>
    [
      "09:00 11:00 13:00 15:00 17:00 19:00 21:00",
      t("Пн Вт Ср Чт Пт Сб Вс", "Дш Шш Шр Бш Жм Иш Жк", "Mo Tu We Th Fr Sa Su"),
      "1–3 4–8 9–13 14–18 19–23 24–30",
    ][tab].split(" ");
  const values = useMemo(
    () => sales[tab].map((n, i, a) => n + (i === a.length - 1 ? extra : 0)),
    [tab, extra],
  );
  const sum = values.reduce((a, b) => a + b);
  const best = () => [
    t("Травяной чай", "Чөп чай", "Herbal tea"),
    t("Цветочный мёд", "Гүл балы", "Flower honey"),
    t("Керамическая миска", "Керамика табак", "Ceramic bowl"),
    t("Полотенце", "Сүлгү", "Cotton towel"),
  ];
  const units = () => t("шт.", "даана", "pcs");
  function leaders(period: number) {
    const qty = [
      [14, 11, 8, 5],
      [94, 71, 58, 29],
      [350, 293, 264, 147],
    ][period];
    return best()
      .map<[string, number, number, string | null]>((name, i) => [
        name,
        qty[i],
        [320, 650, 590, 450][i],
        ["tea", "honey", "bowl", "towel"][i],
      ])
      .concat(
        names().map<[string, number, number, string | null]>((name, i) => [
          name,
          sold[i],
          prices[i],
          null,
        ]),
      )
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
  }
  const popular = t("Популярные товары", "Популярдуу товарлар", "Popular products"),
    soldLabel = t("Продано", "Сатылды", "Sold");
  const ys = values.map((n) => n / Math.max(...values)),
    d = Array.from(
      { length: 101 },
      (_, i) => (i ? "L" : "M") + i * 5 + " " + (177 - 162 * spline(ys, i / 100)).toFixed(2),
    ).join(" ");
  const graph = (
    <>
      <svg className="line" viewBox="0 0 500 180" role="img" aria-label={revenue()}>
        <defs>
          <linearGradient id="slope" x1="0" x2="0" y1="0" y2="1">
            <stop stopColor="#267bff" stopOpacity=".24" />
            <stop offset="1" stopColor="#267bff" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[10, 52, 94, 136, 178].map((y) => (
          <path key={y} d={"M0 " + y + "H500"} stroke="var(--line)" strokeDasharray="4 5" />
        ))}
        <path d={d + " V180 H0Z"} fill="url(#slope)" />
        <path d={d} fill="none" stroke="var(--blue)" strokeWidth="3.6" />
        {ys.map((v, i) => (
          <circle
            key={i}
            cx={(500 * i) / (ys.length - 1)}
            cy={177 - 162 * v}
            r="5"
            stroke="var(--tile)"
            strokeWidth="2.5"
            fill="var(--blue)"
          >
            <title>{buckets()[i] + " · " + money(values[i])}</title>
          </circle>
        ))}
      </svg>
      <div className="days" data-hourly={tab === 0}>
        {buckets().map((v) => (
          <span key={v}>{v}</span>
        ))}
      </div>
    </>
  );
  const rail = [
    ["ShoppingBag", "pos", copy.stories.pos.eyebrow],
    ["Package", "inventory", copy.stories.inventory.eyebrow],
    ["ChartNoAxesCombined", "analytics", copy.stories.analytics.eyebrow],
    ["BAAM", "baam", "BAAM"],
    ["Store", "commerce", copy.nav.integrations],
  ] as const;

  const today = sales[0].reduce((a, b) => a + b) + extra,
    week = sales[1].reduce((a, b) => a + b) + extra;
  const goods = leaders(0).slice(0, 3);
  const source =
    topic === 1
      ? t("Популярные товары", "Популярдуу товарлар", "Popular products")
      : t("Продажи", "Сатуулар", "Sales") +
        " · " +
        (topic === 2 ? t("7 дней", "7 күн", "7 days") : t("Сегодня", "Бүгүн", "Today"));
  const text = [
    t("Выручка за сегодня", "Бүгүнкү түшүм", "Revenue today"),
    t("Лидеры продаж за сегодня", "Бүгүнкү саны боюнча", "By units sold today"),
    t("Выручка за 7 дней", "7 күндүк түшүм", "Revenue for 7 days"),
  ][topic];
  const prompts = [
    t("Сколько продали сегодня?", "Бүгүн канча сатылды?", "How much did we sell today?"),
    t("Чего продали больше всего?", "Кайсы товарлар көп сатылды?", "What sold the most?"),
    t("Как прошла неделя?", "Апта кандай өттү?", "How did this week go?"),
  ];
  const sample = (ic: keyof typeof icons, rows: string[][]) => {
    const Icon = icons[ic];
    return (
      <div className="specimen">
        <i>
          <Icon />
        </i>
        <div>
          {rows.map(([a, b]) => (
            <div key={a} className="between">
              <span>{a}</span>
              <strong>{b}</strong>
            </div>
          ))}
        </div>
      </div>
    );
  };
  const samples = [
    sample("ReceiptText", [
      [t("Наличными", "Накталай", "Cash"), money(500)],
      [t("Переводом", "Которуу", "Transfer"), money(190)],
      [t("Итого", "Жалпы", "Total"), money(690)],
    ]),
    sample("Truck", [
      [names()[0], stock[0] + " " + units()],
      [t("Продано", "Сатылды", "Sold"), sold[0] + " " + units()],
      [t("Осталось", "Калды", "Left"), left(0) + " " + units()],
    ]),
    sample("ScanBarcode", [
      [names()[1], money(790)],
      [names()[2], money(549.5)],
      [names()[3], money(1190)],
    ]),
    sample(
      "Users",
      copy.preview.customersList.map((s, j) => [s, money([9420, 15750, 6280][j])]),
    ),
    sample("Store", [
      [osNames[0], copy.features.products.label],
      [osNames[3], copy.preview.orders],
    ]),
    sample(
      "ChartNoAxesCombined",
      period().map((s, j) => [s, money(sales[j].reduce((a, b) => a + b) + extra)]),
    ),
  ];
  const modules = Object.values(copy.features),
    f = modules[feature];
  const { pos, inventory, analytics } = copy.stories;
  const tabs = seg(period(), tab, change);
  return (
    <>
      <section className="a" id="home">
        <h1 id="hero-title">
          {copy.hero.titleStart} <span>{copy.hero.titleEnd}</span>
        </h1>
        <p>{copy.hero.lead}</p>
        <div className="cta">
          <Link href="/signup" className="primary">
            {copy.nav.start}
          </Link>
          <a href="#pos" className="link">
            {copy.hero.view}
            <ArrowDown />
          </a>
        </div>
        <div id="dash">
          <div className="panel">
            <aside className="rail">
              {logo}
              {rail.map(([ic, id, label]) => {
                const Icon = icons[ic];
                return (
                  <a key={id} aria-label={label} title={label} href={"#" + id}>
                    <Icon size={18} />
                  </a>
                );
              })}
            </aside>
            <div className="inside">
              <div className="between">
                <h3>{demo()}</h3>
                {tabs}
              </div>
              <div className="stats enter" key={tab}>
                <div>
                  <div className="label">{revenue()}</div>
                  <div className="num">{money(sum)}</div>
                  <div className="plot">{graph}</div>
                </div>
                <div className="tops">
                  <div className="between label">
                    <span>{popular}</span>
                    <span>{soldLabel}</span>
                  </div>
                  {leaders(tab).map(([name, qty, price, file]) => (
                    <div className="item" key={name}>
                      {file ? (
                        photo(file)
                      ) : (
                        <i className="demoOrder">
                          <ShoppingBag />
                        </i>
                      )}
                      <span>
                        {name}
                        <small>{money(price)}</small>
                      </span>
                      <strong>
                        {qty} {units()}
                      </strong>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="b" id="pos">
        <div className="desc">
          <h2>{pos.title}</h2>
          <p>{pos.description}</p>
          <Link className="solutionPath" href={marketingSolutionPath(locale, "pos")}>
            {solutions.pos}
            <ArrowUpRight size={15} />
          </Link>
          <div className="demo">
            <MousePointer2 />
            {t(
              "Выберите товары и пробейте пробный чек",
              "Товар кошуп, сыноо чегин түзүңүз",
              "Choose products and try a sale",
            )}
          </div>
        </div>
        <div className="shop">
          <div className="photos">
            {products.map((k, i) => (
              <button
                key={k}
                className="photo"
                disabled={cart[i] >= left(i)}
                onClick={() => adjust(i, 1)}
              >
                {photo(k)}
                <div>
                  <span>
                    {names()[i]}
                    <small>{money(prices[i])}</small>
                  </span>
                  <span className="plus">
                    <Plus />
                  </span>
                </div>
              </button>
            ))}
          </div>
          <div id="touchBill">
            {receipt ? (
              <div className="success enter">
                <p>
                  {receipt
                    .map((n, i) => (n ? names()[i] + " × " + n : null))
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <a href="#inventory" className="link">
                  {t("Проверить остатки", "Калдыктарды көрүү", "Check stock")}
                  <ArrowRight />
                </a>
              </div>
            ) : (
              cart.map((n, i) =>
                n ? (
                  <div className="order" key={i}>
                    <span>{names()[i]}</span>
                    <button onClick={() => adjust(i, -1)} aria-label={names()[i] + " −"}>
                      <Minus />
                    </button>
                    <b>{n}</b>
                    <button
                      disabled={n >= left(i)}
                      onClick={() => adjust(i, 1)}
                      aria-label={names()[i] + " +"}
                    >
                      <Plus />
                    </button>
                    <strong>{money(prices[i] * n)}</strong>
                  </div>
                ) : null,
              )
            )}
          </div>
          <div className="pay" id="pay">
            <span className="basket">{receipt ? <Check /> : <ReceiptText />}</span>
            <div aria-live="polite">
              <small>{receipt ? soldLabel : t("Пробный чек", "Сыноо чеги", "Demo receipt")}</small>
              <strong>{money(total(receipt ?? cart))}</strong>
            </div>
            {total(cart) > 0 && (
              <button
                className="circle"
                aria-label={t("Очистить", "Тазалоо", "Clear")}
                onClick={() => update(empty())}
              >
                <X />
              </button>
            )}
            <button className="primary" disabled={!receipt && !total(cart)} onClick={sell}>
              {receipt ? t("Новый чек", "Жаңы чек", "New sale") : t("Продать", "Сатуу", "Sell")}
            </button>
          </div>
        </div>
      </section>

      <section id="inventory" className="stockband">
        <div className="duo">
          <div id="stock">
            <div className="between">
              <strong>{t("Тёплый дом", "Жылуу үй", "Warm Home")}</strong>
              {seg(
                [t("Магазин", "Дүкөн", "Shop"), t("Склад", "Кампа", "Warehouse")],
                locationTab,
                location,
              )}
            </div>
            <div className="stock caption">
              <span>{copy.features.products.label}</span>
              <span>{t("Было", "Мурда", "Before")}</span>
              <span>{soldLabel}</span>
              <span>{t("Осталось", "Калды", "Left")}</span>
            </div>
            {products.map((k, i) => {
              const before = locationTab ? warehouse[i] : stock[i],
                diff = locationTab ? 0 : sold[i];
              return (
                <div className="stock" key={k}>
                  <span>{names()[i]}</span>
                  <span>{before}</span>
                  <span>{diff}</span>
                  <b className={diff ? "positive" : ""}>
                    {before - diff} {units()}
                  </b>
                </div>
              );
            })}
            <div className="between foot">
              <small>{demo()}</small>
              {extra > 0 && (
                <button
                  className="link"
                  onClick={() => {
                    record(empty());
                    print(null);
                    update(empty());
                    location(0);
                  }}
                >
                  <RotateCcw />
                  {t("Сбросить", "Кайтаруу", "Reset")}
                </button>
              )}
            </div>
          </div>
          <div className="desc">
            <h2>{inventory.title}</h2>
            <p>{inventory.description}</p>
            <Link className="solutionPath" href={marketingSolutionPath(locale, "inventory")}>
              {solutions.inventory}
              <ArrowUpRight size={15} />
            </Link>
            <Link className="link" href={inventory.guide.href}>
              {inventory.guide.label}
              <ArrowUpRight />
            </Link>
          </div>
        </div>
      </section>
      <section id="analytics" className="c">
        <div className="cmain">
          <div>
            <h2>{analytics.title}</h2>
            <p>{analytics.description}</p>
          </div>
          <div id="numbers" className="sum">
            <div className="periodPanel">
              <small>{revenue()}</small>
              <strong className="enter" key={tab}>
                {money(sum)}
              </strong>
              {tabs}
            </div>
          </div>
        </div>
        <SalesWave values={values} labels={buckets()} amounts={values.map(money)} />
        <div className="tail">
          <span>{demo()}</span>
          <a href="#baam" className="baamLink">
            BAAM <ArrowDown />
          </a>
        </div>
      </section>
      <section id="baam">
        <div className="ask">
          <h2>{t("Спросите BAAM", "BAAM’дан сураңыз", "Ask BAAM")}</h2>
          <p>
            {t(
              "ИИ-помощник найдёт ответ в данных магазина и покажет, откуда взялись цифры.",
              "Товарлар же сатуулар жөнүндө сураңыз. ЖИ жардамчысы жооп берип, керектүү отчётту ачат.",
              "Ask about products or sales. The AI assistant shows its answer and links to the report.",
            )}
          </p>
          <div className="prompts">
            {prompts.map((s, i) => (
              <button key={s} aria-pressed={topic === i} onClick={() => ask(i)}>
                {s}
                <ArrowUpRight />
              </button>
            ))}
          </div>
        </div>
        <div className="chat">
          <div className="context">{demo()}</div>
          <div id="answer" aria-live="polite">
            <div className="enter" key={topic}>
              <div className="query">{prompts[topic]}</div>
              <div className="byline">
                <BaamIcon /> BAAM
              </div>
              <p>{text}</p>
              {topic === 1 ? (
                goods.map(([k, v]) => (
                  <div className="ranking" key={k}>
                    <span>{k}</span>
                    <b>
                      {v} {units()}
                    </b>
                  </div>
                ))
              ) : (
                <>
                  <strong className="answerNum">{money(topic === 2 ? week : today)}</strong>
                  <p>
                    {topic === 2
                      ? t("В среднем за день", "Күнүнө орточо", "Daily average") +
                        " · " +
                        money(Math.round(week / 7))
                      : extra
                        ? t("Из пробных чеков", "Сыноо чектеринен", "From demo receipts") +
                          " · " +
                          money(extra)
                        : t(
                            "Пик продаж в 15:00.",
                            "Эң көп сатуу саат 15:00дө болду.",
                            "Sales peaked at 15:00.",
                          )}
                  </p>
                </>
              )}
              <a
                className="evidence"
                href={topic === 1 ? "#dash" : "#analytics"}
                onClick={() => change(topic === 2 ? 1 : 0)}
              >
                <span>
                  <ChartNoAxesCombined /> {source}
                </span>
                <ArrowRight />
              </a>
            </div>
          </div>
        </div>
      </section>

      <section id="commerce" className="integrations">
        <h2>
          {copy.commerce.line1} <span>{copy.commerce.line2}</span>
        </h2>
        <p>{copy.commerce.body}</p>
        <div className="hub" data-channel={channel}>
          <div className="node">{logo}</div>
          <svg className="paths" viewBox="0 0 1000 112" preserveAspectRatio="none" aria-hidden>
            {osNames.map((name, i) => (
              <path key={name} d={`M500 0 C500 67 ${100 + 200 * i} 39 ${100 + 200 * i} 112`} />
            ))}
          </svg>
          <div id="channels">
            {osNames.map((name, i) => (
              <button key={name} aria-pressed={channel === i} onClick={() => connect(i)}>
                {i < 3 ? (
                  <Image
                    src={
                      "/brand/marketplaces/" + ["m-market", "bakai-store", "o-market"][i] + ".png"
                    }
                    unoptimized
                    width={64}
                    height={64}
                    alt=""
                  />
                ) : (
                  <span className={"paint " + (i === 3 ? "code" : "mail")}>
                    {i === 3 ? <CodeXml /> : <Mail />}
                  </span>
                )}
                <span>{name}</span>
              </button>
            ))}
          </div>
        </div>
        <div id="about" aria-live="polite">
          <div className="enter" key={channel}>
            <h3>{osNames[channel]}</h3>
            <p>{channels[channel]}</p>
          </div>
        </div>
      </section>
      <section id="platform" className="features">
        <h2>
          {copy.platform.line1} {copy.platform.line2}
        </h2>
        <div className="featureGrid">
          <TabsList
            aria-label={copy.platform.tabs}
            className="entries"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const next =
                  (feature + (e.key === "ArrowDown" ? 1 : modules.length - 1)) % modules.length;
                const btn = e.currentTarget.querySelectorAll("button")[next];
                btn.focus();
                btn.click();
              }
            }}
          >
            {modules.map((item, i) => {
              const Icon = featureIcons[i];
              return (
                <TabsTrigger
                  id={"module-" + i}
                  aria-controls="detail"
                  key={item.label}
                  active={i === feature}
                  onClick={(e) => {
                    choose(i);
                    if (innerWidth < 800)
                      e.currentTarget.scrollIntoView({ block: "nearest", inline: "center" });
                  }}
                >
                  <Icon />
                  {item.label}
                  <ChevronRight />
                </TabsTrigger>
              );
            })}
          </TabsList>
          <div id="detail" role="tabpanel" aria-labelledby={"module-" + feature}>
            <div className="enter" key={feature}>
              {samples[feature]}
              <h3>{f.title}</h3>
              <p>{f.body}</p>
              <div className="tags">{f.details.join(" · ")}</div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
