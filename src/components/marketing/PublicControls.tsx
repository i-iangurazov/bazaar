"use client";
import { useLocale } from "next-intl";
import { Moon, Sun } from "lucide-react";
import { applyThemePreference, persistThemeCookie } from "@/lib/theme";
import { MarketingLocaleSwitcher } from "./MarketingLocaleSwitcher";

export function PublicControls() {
  const locale = useLocale();
  return (
    <div className="flex items-center gap-1">
      <MarketingLocaleSwitcher compact />
      <button
        type="button"
        className="flex size-10 items-center justify-center rounded-full hover:bg-muted focus-visible:outline focus-visible:outline-primary"
        aria-label={
          locale === "kg" ? "Теманы өзгөртүү" : locale === "en" ? "Change theme" : "Сменить тему"
        }
        onClick={() => {
          const next = document.documentElement.classList.contains("dark") ? "LIGHT" : "DARK";
          applyThemePreference(next);
          persistThemeCookie(next);
        }}
      >
        <Moon size={18} className="dark:hidden" />
        <Sun size={18} className="hidden dark:block" />
      </button>
    </div>
  );
}
