"use client";
import { useState, type CSSProperties, type ReactNode } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import Link from "next/link";

type Tier = {
  code: string;
  name: string;
  description: string;
  art: ReactNode;
  expansion: string;
  prices: { monthly: string; total: string }[];
  limits: { label: string; value: string; fill?: string }[];
};
export function PlanChoices({
  plans,
  terms,
  title,
  trial,
  start,
  suffix,
}: {
  plans: Tier[];
  terms: { label: string; discount: number }[];
  title: string;
  trial: string;
  start: string;
  suffix: string;
}) {
  const [term, change] = useState(0),
    [expanded, pick] = useState(1);
  return (
    <>
      <div className="termIntro">
        <h2>{title}</h2>
        <p>{trial}</p>
        <div className="cycle">
          <div className="seg">
            {terms.map(({ label, discount }, i) => (
              <button
                key={label}
                type="button"
                aria-pressed={term === i}
                className={term === i ? "on" : ""}
                onClick={() => change(i)}
              >
                {label}
                {discount > 0 && <em>−{discount}%</em>}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="tiers">
        {plans.map((plan, i) => (
          <article
            key={plan.code}
            data-plan={plan.code}
            className={"tier" + (expanded === i ? " chosen" : "")}
          >
            <div className="tierFace">
              {plan.art}
              <div>
                <h3>{plan.name}</h3>
                <div aria-live="polite" aria-atomic="true">
                  <div className="rate enter" key={term}>
                    <b>{plan.prices[term].monthly}</b> {suffix}
                  </div>
                  <div className="periodCost">{plan.prices[term].total}</div>
                </div>
              </div>
              <button
                type="button"
                aria-label={plan.name}
                aria-controls={"plan-" + plan.code}
                aria-expanded={expanded === i}
                onClick={() => pick(expanded === i ? -1 : i)}
              >
                <ChevronDown />
              </button>
            </div>
            <div className="limits" id={"plan-" + plan.code}>
              <p>{plan.description}</p>
              <span className="sr-only" data-store-expansion>
                {plan.expansion}
              </span>
              <ul>
                {plan.limits.map(({ label, value, fill }) => (
                  <li
                    key={label}
                    className={fill ? "capacity" : undefined}
                    style={{ "--fill": fill } as CSSProperties}
                  >
                    <span>{label}</span>
                    <b>{value}</b>
                  </li>
                ))}
              </ul>
              <Link href="/signup" className={plan.code === "BUSINESS" ? "primary" : "soft"}>
                {start}
                <ArrowRight size={16} />
              </Link>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
