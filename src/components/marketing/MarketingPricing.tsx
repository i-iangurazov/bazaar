import { PlanChoices } from "./PlanChoices";
import { Check, Minus, Plus } from "lucide-react";
import { PlanMark } from "./PlanMark";
import { TRIAL_DAYS } from "@/lib/billing/trial";

import { PLAN_FEATURE_CODES } from "@/lib/billing/plans";
import {
  ADDITIONAL_STORE_CAPS,
  EXTRA_MONTHLY_PRICES_MINOR,
  SUBSCRIPTION_MONTHS,
  discountBasisPoints,
  subscriptionPrice,
} from "@/lib/billing/subscriptionPricing";
import { formatNumber } from "@/lib/i18nFormat";
import type { BillingTranslator } from "@/lib/i18n/billingTranslator";
import type { PlanDefinition } from "@/server/billing/planCatalog";
import { SubscriptionAddons } from "@/components/billing/subscription-addons";

const planMessageKeys = {
  STARTER: "starter",
  BUSINESS: "business",
  ENTERPRISE: "enterprise",
} as const;

export function MarketingPricing({
  plans,
  locale,
  t,
}: {
  plans: PlanDefinition[];
  locale: string;
  t: BillingTranslator;
}) {
  const name = (plan: PlanDefinition) => t(`plans.${planMessageKeys[plan.code]}.name`);
  const number = (value: number) => formatNumber(value, locale, { maximumFractionDigits: 2 });
  const capacityRows = [
    ["stores", "maxStores"],
    ["products", "maxProducts"],
    ["users", "maxActiveUsers"],
  ] as const;
  const publicFeatures = PLAN_FEATURE_CODES.filter(
    (feature) => !["supportToolkit", "compliance", "kkm"].includes(feature),
  );

  const local = (ru: string, kg: string, en: string) =>
    locale === "kg" ? kg : locale === "en" ? en : ru;
  const labels = [
    local("Месяц", "1 ай", "Monthly"),
    local("6 месяцев", "6 ай", "6 months"),
    local("Год", "Жыл", "Yearly"),
  ];
  return (
    <section id="pricing">
      <PlanChoices
        title={t("publicPricing.title")}
        trial={
          TRIAL_DAYS +
          local(" дней бесплатно.", " күн акысыз.", " days free.") +
          " " +
          local(
            "В каждом тарифе один магазин.",
            "Ар бир тарифке бир дүкөн кирет.",
            "One store included in every plan.",
          )
        }
        suffix={t("publicPricing.monthlySuffix")}
        start={t("publicPricing.tryFree")}
        terms={SUBSCRIPTION_MONTHS.map((months, i) => ({
          label: labels[i],
          discount: discountBasisPoints(months) / 100,
        }))}
        plans={plans.map((plan, index) => {
          const cap = ADDITIONAL_STORE_CAPS[plan.code],
            maxStores = plan.limits.maxStores + cap;
          return {
            code: plan.code,
            name: name(plan),
            art: <PlanMark index={index} />,
            description: t(`planDescriptions.${planMessageKeys[plan.code]}`),
            expansion: cap
              ? t("publicPricing.expandStores", { count: number(maxStores) })
              : t("publicPricing.singleStore"),
            prices: SUBSCRIPTION_MONTHS.map((months) => {
              const amount =
                subscriptionPrice(Math.round(plan.monthlyPriceKgs * 100), months).amountMinor / 100;
              return {
                monthly: number(amount / months),
                total:
                  months === 1
                    ? ""
                    : local(
                        "За " + months + " мес.",
                        "Толук " + months + " айга",
                        months + " months",
                      ) +
                      " · " +
                      t("publicPricing.periodPrice", { amount: number(amount) }),
              };
            }),
            limits: [
              {
                label: local("Товары", "Товарлар", "Products"),
                value: number(plan.limits.maxProducts),
                fill:
                  (100 * plan.limits.maxProducts) /
                    Math.max(...plans.map((p) => p.limits.maxProducts)) +
                  "%",
              },
              {
                label: local("Магазины", "Дүкөндөр", "Stores"),
                value: (cap ? local("до ", "чеги ", "up to ") : "") + number(maxStores),
              },
              {
                label: local("Пользователи", "Колдонуучулар", "Users"),
                value: number(plan.limits.maxActiveUsers),
              },
            ],
          };
        })}
      />
      <p className="extraNote">
        {local(
          "Дополнительный магазин для тарифов «Бизнесмен» и «Монополист»",
          "«Бизнесмен» жана «Монополист» тарифтерине кошумча дүкөн",
          "Extra store on Бизнесмен and Монополист",
        )}{" "}
        · {t("planPricePrimary", { amount: number(EXTRA_MONTHLY_PRICES_MINOR.stores / 100) })}
      </p>
      <details>
        <summary>
          {t("comparisonTitle")}
          <span>
            <Plus />
          </span>
        </summary>
        <label className="dif">
          <input type="checkbox" />
          {local("Только отличия", "Айырмачылыктар гана", "Differences only")}
        </label>
        <div className="planTable" role="region" tabIndex={0} aria-label={t("comparisonTitle")}>
          <table>
            <caption className="sr-only">{t("comparisonTitle")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("comparison.columnFeature")}</th>
                {plans.map((plan) => (
                  <th scope="col" key={plan.code}>
                    {name(plan)}
                  </th>
                ))}
              </tr>
              {([6, 12] as const).map((months) => (
                <tr key={months}>
                  <th scope="row">
                    {t(months === 6 ? "publicPricing.halfYearTotal" : "publicPricing.yearTotal")}
                  </th>
                  {plans.map((plan) => (
                    <td key={plan.code}>
                      {t("publicPricing.periodPrice", {
                        amount: number(
                          subscriptionPrice(plan.monthlyPriceKgs * 100, months).amountMinor / 100,
                        ),
                      })}
                    </td>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              <tr>
                <th scope="row">{t("publicPricing.monthlyPrice")}</th>
                {plans.map((plan) => (
                  <td key={plan.code}>
                    {t("planPricePrimary", { amount: number(plan.monthlyPriceKgs) })}
                  </td>
                ))}
              </tr>
              {capacityRows.map(([label, key]) => (
                <tr
                  key={key}
                  data-equal={plans.every((p) => p.limits[key] === plans[0].limits[key])}
                >
                  <th scope="row">{t(`comparison.rows.${label}`)}</th>
                  {plans.map((plan) => (
                    <td key={plan.code}>{number(plan.limits[key])}</td>
                  ))}
                </tr>
              ))}
              <tr>
                <th scope="row">{t("publicPricing.maxStores")}</th>
                {plans.map((plan) => (
                  <td key={plan.code}>{number(1 + ADDITIONAL_STORE_CAPS[plan.code])}</td>
                ))}
              </tr>
              {(["ai", "images", "marketingEmails", "externalApi"] as const).map((resource) => (
                <tr
                  key={resource}
                  data-equal={plans.every(
                    (p) => p.usageLimits[resource] === plans[0].usageLimits[resource],
                  )}
                >
                  <th scope="row">{t(`publicPricing.${resource}`)}</th>
                  {plans.map((plan) => (
                    <td key={plan.code}>{number(plan.usageLimits[resource] ?? 0)}</td>
                  ))}
                </tr>
              ))}
              {publicFeatures.map((feature) => (
                <tr
                  key={feature}
                  data-feature={feature}
                  data-equal={plans.every(
                    (p) => p.features[feature] === plans[0].features[feature],
                  )}
                >
                  <th scope="row">{t(`features.${feature}`)}</th>
                  {plans.map((plan) => (
                    <td key={plan.code} data-included={String(plan.features[feature])}>
                      <span className="sr-only">
                        {t(plan.features[feature] ? "comparison.included" : "comparison.locked")}
                      </span>
                      {plan.features[feature] ? <Check size={16} /> : <Minus size={16} />}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <details>
        <summary>
          {t("publicPricing.extras")}
          <span>
            <Plus />
          </span>
        </summary>
        <SubscriptionAddons t={t} locale={locale} manageHref="/billing#subscription-addons" />
      </details>
    </section>
  );
}
