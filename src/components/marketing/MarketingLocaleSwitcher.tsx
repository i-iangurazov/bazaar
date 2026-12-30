"use client";

import { useId, useState, useTransition, type MouseEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { defaultLocale, locales, normalizeLocale, type Locale } from "@/lib/locales";
import { marketingLanguageDestination, marketingSiteUrl } from "@/lib/marketingSeo";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import styles from "./marketing.module.css";

export function MarketingLocaleSwitcher({
  pathname,
  compact = false,
}: {
  pathname?: string;
  compact?: boolean;
}) {
  const locale = normalizeLocale(useLocale()) ?? defaultLocale;
  const t = useTranslations("common");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const errorId = useId();
  const [pending, setPending] = useState(false);
  const [refreshing, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  const busy = pending || refreshing;
  const change = async (value: string) => {
    const next = normalizeLocale(value);
    if (!next || next === locale || busy) return;
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch("/api/locale", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale: next }),
      });
      if (!response.ok) throw new Error();
      startTransition(() => {
        const destination = marketingLanguageDestination(next, window.location.href);
        if (destination) {
          // Re-render the root locale provider as well as the landing itself.
          window.location.assign(destination);
        } else {
          router.refresh();
        }
      });
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  const followLink = (event: MouseEvent<HTMLAnchorElement>, next: Locale) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    void change(next);
  };
  return (
    <div className={styles.localeControl}>
      <div className={compact ? "relative" : styles.localeLabel}>
        <span className={compact ? "sr-only" : undefined} id={`${errorId}-label`}>
          {t("language")}
        </span>
        {pathname ? (
          <div
            className={styles.localeLinks}
            role="group"
            aria-labelledby={`${errorId}-label`}
            aria-busy={busy}
            aria-describedby={failed ? errorId : undefined}
          >
            {locales.map((item) => {
              const destination = marketingLanguageDestination(
                item,
                `${marketingSiteUrl}${pathname}`,
              );
              // The explicit Russian route also works when the existing cookie selects another language.
              const href =
                destination === "/" && locale !== "ru" ? "/ru" : (destination ?? pathname);
              return (
                <a
                  key={item}
                  href={href}
                  hrefLang={item === "kg" ? "ky" : item}
                  aria-current={locale === item ? "page" : undefined}
                  aria-disabled={busy || undefined}
                  onClick={(event) => followLink(event, item)}
                >
                  {item.toUpperCase()}
                </a>
              );
            })}
          </div>
        ) : (
          <Select value={locale} disabled={busy} onValueChange={(value) => void change(value)}>
            <SelectTrigger
              className={
                compact
                  ? "h-10 w-auto gap-2 border-none bg-transparent px-2 text-sm font-medium shadow-none"
                  : "w-24"
              }
              aria-labelledby={`${errorId}-label`}
              aria-busy={busy}
              aria-describedby={failed ? errorId : undefined}
            >
              <SelectValue>{locale.toUpperCase()}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {locales.map((item) => (
                <SelectItem key={item} value={item}>
                  {compact
                    ? { ru: "Русский", kg: "Кыргызча", en: "English" }[item]
                    : item.toUpperCase()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {failed ? (
        <p role="alert" id={errorId} className={styles.localeError}>
          {tErrors("genericMessage")}
        </p>
      ) : null}
    </div>
  );
}
