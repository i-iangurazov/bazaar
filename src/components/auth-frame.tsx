"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import { useLocale } from "next-intl";
import { PublicControls } from "./marketing/PublicControls";
import "./auth-frame.css";

export function AuthFrame({
  children,
  login = false,
  backLabel,
}: {
  children: ReactNode;
  login?: boolean;
  backLabel?: string;
}) {
  const locale = useLocale();
  return (
    <main className="bzAuth">
      <header className="flex items-center justify-between gap-2">
        <Link
          className="inline-flex min-h-11 items-center gap-2 text-sm font-medium hover:text-primary"
          href={login ? "/" : "/login"}
        >
          <ArrowLeft size={17} />
          {login
            ? locale === "kg"
              ? "Башкы бет"
              : locale === "en"
                ? "Home"
                : "На главную"
            : (backLabel ?? (locale === "kg" ? "Кирүү" : locale === "en" ? "Log in" : "Войти"))}
        </Link>
        <PublicControls />
      </header>
      <section>
        <Image
          width={54}
          height={51}
          unoptimized
          className="mx-auto mb-5"
          src="/brand/icon.png"
          alt="Bazaar"
          priority
        />
        {children}
      </section>
    </main>
  );
}
