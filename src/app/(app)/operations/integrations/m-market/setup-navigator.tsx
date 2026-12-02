import Link from "next/link";
import { useTranslations } from "next-intl";

import { ArrowRightIcon, CheckIcon, ExternalLinkIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const steps = ["connection", "branches", "products", "preflight", "export"] as const;
export type MMarketSetupStep = (typeof steps)[number];

const sellerCabinet = "https://crm.m-market.kg/";
const sellerRegistration = "https://crm.m-market.kg/register";
const sellerHelp = "https://seller.m-market.kg/";

export const mMarketSection = (step: MMarketSetupStep) => `m-market-${step}`;

export const MMarketSetupNavigator = ({
  step,
  canManageConnection,
  hasStores,
  hasToken,
}: {
  step: MMarketSetupStep;
  canManageConnection: boolean;
  hasStores: boolean;
  hasToken: boolean;
}) => {
  const t = useTranslations("mMarketSettings.setup");
  const stepIndex = steps.indexOf(step);
  const needsAdministrator = (step === "connection" || step === "export") && !canManageConnection;
  const newConnection = step === "connection" && !hasToken;
  const needsStore = step === "branches" && !hasStores;

  return (
    <section aria-labelledby="m-market-setup-title">
      <Card className="bazaar-admin-surface">
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
            <div className="space-y-1">
              <h2 id="m-market-setup-title" className="text-base font-semibold">
                {t("title")}
              </h2>
              <p className="max-w-2xl text-sm text-muted-foreground">
                {t(
                  needsAdministrator
                    ? `administrator.${step}`
                    : needsStore
                      ? "noStores"
                      : step === "connection" && hasToken
                        ? "saveConnection"
                        : `hint.${step}`,
                )}
              </p>
            </div>
            {!needsAdministrator ? (
              <Button asChild className="h-auto min-h-10 whitespace-normal py-2">
                {newConnection ? (
                  <a href={sellerRegistration} target="_blank" rel="noopener noreferrer">
                    {t("register")}
                    <ExternalLinkIcon className="h-4 w-4" aria-hidden />
                  </a>
                ) : (
                  <Link href={needsStore ? "/stores" : `#${mMarketSection(step)}`}>
                    {t(needsStore ? "openStores" : `action.${step}`)}
                    <ArrowRightIcon className="h-4 w-4" aria-hidden />
                  </Link>
                )}
              </Button>
            ) : null}
          </div>

          <ol aria-label={t("steps")} className="flex flex-wrap items-center gap-2">
            {steps.map((item, index) => (
              <li key={item}>
                <Link
                  href={`#${mMarketSection(item)}`}
                  aria-current={item === step ? "step" : undefined}
                  className={cn(
                    "inline-flex min-h-8 items-center gap-1.5 rounded-md px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    item === step
                      ? "bg-primary/10 font-medium text-primary"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {index < stepIndex ? <CheckIcon className="h-4 w-4" aria-hidden /> : null}
                  {t(`step.${item}`)}
                </Link>
              </li>
            ))}
          </ol>

          <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-border pt-3 text-sm">
            {newConnection && canManageConnection ? (
              <Link
                href={`#${mMarketSection("connection")}`}
                className="inline-flex items-center gap-1.5 text-primary hover:underline"
              >
                {t("action.connection")}
                <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden />
              </Link>
            ) : null}
            <a
              href={sellerCabinet}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-primary hover:underline"
            >
              {t("sellerCabinet")}
              <ExternalLinkIcon className="h-3.5 w-3.5" aria-hidden />
            </a>
            <a
              href={sellerHelp}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-primary hover:underline"
            >
              {t("sellerHelp")}
              <ExternalLinkIcon className="h-3.5 w-3.5" aria-hidden />
            </a>
          </div>
        </CardContent>
      </Card>
    </section>
  );
};
