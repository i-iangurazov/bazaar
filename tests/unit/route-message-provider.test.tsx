// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider, useLocale, useTranslations } from "next-intl";
import { expect, it } from "vitest";

import { RouteMessageProvider } from "@/components/intl/route-message-provider";
import { getBundledRussianMessages } from "@/lib/i18nFallback";
import ruMessages from "../../messages/ru.json";

function SignInLabels() {
  const locale = useLocale();
  const common = useTranslations("common");
  const auth = useTranslations("auth");
  return <p>{locale} {auth("submit")} {common("loading")}</p>;
}

it("uses the current locale and preserves shared messages inside a route", () => {
  render(
    <NextIntlClientProvider locale="en" messages={{ common: { loading: "Loading" } }}>
      <RouteMessageProvider messages={{ auth: { submit: "Sign in" } }}>
        <SignInLabels />
      </RouteMessageProvider>
    </NextIntlClientProvider>,
  );
  expect(screen.getByText("en Sign in Loading")).toBeTruthy();
});

it("uses the bundled Russian shared messages with translations delivered by a route", () => {
  const shared = getBundledRussianMessages(["common", "errors"]);
  expect(shared).toEqual({ common: ruMessages.common, errors: ruMessages.errors });
  render(
    <NextIntlClientProvider locale="ru" messages={shared}>
      <RouteMessageProvider messages={{ auth: { submit: "Войти" } }}>
        <SignInLabels />
      </RouteMessageProvider>
    </NextIntlClientProvider>,
  );
  expect(screen.getByText(`ru Войти ${ruMessages.common.loading}`)).toBeTruthy();
});
