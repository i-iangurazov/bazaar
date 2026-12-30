import Image from "next/image";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { getMarketingCopy } from "@/content/marketing";
import { getPlanCatalogEntries } from "@/server/billing/planCatalog";
import { legalPublicationState } from "@/lib/legalPublication";
import { legalCopy } from "@/content/legal";
import { legalDocumentIds } from "@/content/legal/types";
import { defaultLocale, normalizeLocale } from "@/lib/locales";
import {
  getMarketingStructuredData,
  serializeMarketingStructuredData,
} from "@/lib/marketingStructuredData";
import { MarketingPricing } from "./MarketingPricing";
import { MarketingPurchaseFaqAnswer } from "./MarketingPurchaseFaqAnswer";

import { getSolutionsCopy } from "@/content/solutions";
import { marketingSolutionPath, solutionPages } from "@/lib/marketingSolutions";

const whatsappUrl = "https://wa.me/996509911300";

import { ArrowRight, ArrowUpRight, ArrowUp, Plus, Download, Menu } from "lucide-react";
import { LandingDemo } from "./LandingDemo";
import { MarketingLocaleSwitcher } from "./MarketingLocaleSwitcher";
import { PublicControls } from "./PublicControls";
import { InstallBazaar } from "./InstallBazaar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import "./landing.css";
export const MarketingLanding = async () => {
  const [t, locale] = await Promise.all([getTranslations("billing"), getLocale()]);
  const plans = getPlanCatalogEntries();
  const publishedLegal = legalPublicationState().published;

  const documents = legalCopy[normalizeLocale(locale) ?? defaultLocale].documents;
  const copy = getMarketingCopy(locale);
  const solutions = getSolutionsCopy(locale);

  const structuredData = getMarketingStructuredData({
    locale,
    description: copy.meta.structuredDescription,
    offers: plans.map((plan) => ({
      name: t(`plans.${plan.code.toLowerCase()}.name`),
      price: String(plan.monthlyPriceKgs),
    })),
  });
  const tr = (ru: string, kg: string, en: string) =>
    locale === "en" ? en : locale === "kg" ? kg : ru;
  const integrations = await getTranslations("integrations");
  const channels = [
    integrations("mMarket.description"),
    integrations("bakaiStore.description"),
    integrations("oMarket.description"),
    tr(
      "Подключайте каталог магазина к своему сайту и принимайте заказы через API.",
      "Каталогду сайтка кошуп, API аркылуу буйрутма алыңыз.",
      "Connect your store catalogue to your site and accept orders through the API.",
    ),
    integrations("emailMarketing.description"),
  ];
  const { nav, hero, stories, features, platform, commerce, preview, gettingStarted: g } = copy;
  const download = tr("Скачать", "Жүктөө", "Download");
  const links = [
    ["#pos", nav.features],
    ["#commerce", nav.integrations],
    ["#platform", tr("Решения", "Чечимдер", "Solutions")],
    ["#pricing", nav.pricing],
    ["#baam", "BAAM"],
  ];
  const steps = [
    ["/signup", nav.start],
    ["#inventory", stories.inventory.eyebrow],
    ["#pos", hero.view],
  ];
  const paths = [
    ["#pos", hero.view],
    ["#download", download],
    ["#pricing", nav.pricing],
    ["#platform", features.products.label],
    ["#commerce", nav.integrations],
    ["#baam", tr("Попробовать BAAM", "BAAM’ды сынап көрүү", "Try BAAM")],
    ["#pricing", nav.pricing],
  ];
  return (
    <main className="bzSite" data-marketing-root>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeMarketingStructuredData(structuredData) }}
      />

      <header>
        <div className="bar">
          <a className="logo" href="#home" aria-label={nav.home}>
            <Image
              src="/brand/logo.png"
              alt="Bazaar"
              unoptimized
              width={130}
              height={28}
              priority
            />
          </a>
          <nav aria-label={nav.primary}>
            {links.map(([id, label]) => (
              <a key={id} href={id}>
                {label}
              </a>
            ))}
          </nav>
          <div className="actions">
            <PublicControls />
            <a className="soft" aria-label={download} href="#download">
              <Download size={16} />
              <span>{download}</span>
            </a>
            <Link href="/login" className="primary">
              {nav.signIn}
            </Link>
            <div className="anchor mob">
              <DropdownMenu>
                <DropdownMenuTrigger className="circle" aria-label={nav.open}>
                  <Menu />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {links.map(([id, label]) => (
                    <DropdownMenuItem key={id} asChild>
                      <a href={id}>{label}</a>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>
      </header>
      <LandingDemo
        locale={locale}
        copy={{ nav, hero, stories, features, platform, commerce, preview }}
        channels={channels}
        solutions={{ pos: solutions.pages.pos.title, inventory: solutions.pages.inventory.title }}
      />
      <div id="mobile">
        <InstallBazaar locale={locale} />
      </div>
      <section id="getting-started" className="begin">
        <div>
          <h2>{g.eyebrow}</h2>
          <div className="steps">
            {g.steps.map((step, i) => (
              <div key={step.title}>
                <b>{i + 1}</b>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
                <Link className="link" href={steps[i][0]}>
                  {steps[i][1]}
                  <ArrowRight />
                </Link>
              </div>
            ))}
          </div>
        </div>
      </section>
      <MarketingPricing plans={plans} locale={locale} t={t} />
      <section id="faq">
        <div>
          <h2>{copy.faq.eyebrow}</h2>
          <div className="helpLinks">
            <a href={whatsappUrl} className="link">
              {copy.final.contact}
              <ArrowUpRight />
            </a>
            <Link href="/help" className="link">
              {copy.footer.help}
              <ArrowUpRight />
            </Link>
          </div>
        </div>
        <div>
          {copy.faq.items.map((item, i) => (
            <details key={item.question} name="questions" open={i === 0}>
              <summary>
                {item.question}
                <span>
                  <Plus />
                </span>
              </summary>
              <div className="reply">
                {item.iosAnswer && item.pendingAnswer ? (
                  <MarketingPurchaseFaqAnswer
                    answer={item.answer}
                    iosAnswer={item.iosAnswer}
                    pendingAnswer={item.pendingAnswer}
                  />
                ) : (
                  <p>{item.answer}</p>
                )}
                {paths[i] && (
                  <a href={paths[i][0]} className="link">
                    {paths[i][1]}
                    <ArrowRight />
                  </a>
                )}
              </div>
            </details>
          ))}
        </div>
      </section>
      <section className="final">
        <h2>{g.title}</h2>
        <div className="cta">
          <Link href="/signup" className="primary">
            {copy.final.start}
            <ArrowRight />
          </Link>
          <Link href="/login" className="link">
            {nav.signIn}
          </Link>
        </div>
        <svg viewBox="0 0 1440 244" preserveAspectRatio="none" aria-hidden className="range">
          {Array.from({ length: 58 }, (_, j) => (
            <path
              key={j}
              d={`M-10 ${47 + j * 3.5} C210 ${5 + j * 5} 325 ${163 + j * 3} 576 ${139 + j * 3.6} S930 ${54 + j * 5} 1115 ${90 + j * 3.4} S1350 ${130 + j * 3.8} 1460 ${26 + j * 4.1}`}
              fill="none"
              stroke="#e6f3ff"
              strokeWidth="1.25"
              opacity={0.85 - j * 0.014}
            />
          ))}
        </svg>
      </section>
      <footer>
        <div>
          <Link href="/" aria-label={nav.home}>
            <Image src="/brand/logo.png" alt="Bazaar" width={130} height={33} unoptimized />
          </Link>
          <p>{copy.footer.description}</p>
          <a className="jumpTop" href="#home" aria-label={tr("Наверх", "Жогору", "Back to top")}>
            <ArrowUp />
          </a>
        </div>
        <div>
          <details open>
            <summary>
              {copy.footer.product}
              <span>
                <Plus />
              </span>
            </summary>
            <a href="#pos">{copy.stories.pos.eyebrow}</a>
            <a href="#inventory">{copy.stories.inventory.eyebrow}</a>
            <a href="#analytics">{copy.stories.analytics.eyebrow}</a>
          </details>
          <details open>
            <summary>
              {copy.footer.solutions}
              <span>
                <Plus />
              </span>
            </summary>
            <a href="#platform">Retail OS</a>
            <a href="#download">{download}</a>
            <a href="#pricing">{copy.nav.pricing}</a>
            <Link href={marketingSolutionPath(locale)}>{solutions.ui.indexTitle}</Link>
            {solutionPages.slice(0, 3).map((page) => (
              <Link href={marketingSolutionPath(locale, page.id)} key={page.id}>
                {solutions.pages[page.id].title}
              </Link>
            ))}
          </details>
          <details open>
            <summary>
              {copy.footer.integrations}
              <span>
                <Plus />
              </span>
            </summary>
            <a href="#commerce">{copy.commerce.eyebrow}</a>
            <Link href="/developers/bazaar-api">Bazaar API</Link>
            <a href="#commerce">{copy.footer.marketplaces}</a>
          </details>
          <details open>
            <summary>
              {copy.footer.company}
              <span>
                <Plus />
              </span>
            </summary>
            {[stories.pos, stories.analytics].map(({ guide }) => (
              <Link key={guide.href} href={guide.href}>
                {guide.label}
              </Link>
            ))}
            <Link href="/help">{copy.footer.help}</Link>
            <a href={whatsappUrl}>{copy.footer.contact}</a>
            <Link href="/login">{copy.nav.signIn}</Link>
            <Link href="/signup">{copy.footer.signup}</Link>
          </details>
          <details open>
            <summary>
              {copy.footer.legal}
              <span>
                <Plus />
              </span>
            </summary>
            {publishedLegal ? (
              legalDocumentIds.map((id) => (
                <Link key={id} href={`/legal/${id}`}>
                  {documents[id].title}
                </Link>
              ))
            ) : (
              <a href={`${whatsappUrl}?text=Legal%20information`}>{copy.footer.legal}</a>
            )}
            <Link href="/privacy">{copy.footer.privacy}</Link>
          </details>
        </div>
        <div>
          <span>© {new Date().getFullYear()} Bazaar</span>
          <MarketingLocaleSwitcher pathname="/" />
          <span>{copy.footer.made}</span>
        </div>
      </footer>
    </main>
  );
};
