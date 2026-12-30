"use client";

import Link from "next/link";
import { useState, useEffect } from "react";
import {
  ArrowUpRight,
  Download,
  Laptop,
  Monitor,
  Smartphone,
  TabletSmartphone,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsPanel } from "@/components/ui/tabs";
import { detectPwaEnvironment, usePwaInstall } from "@/hooks/usePwaInstall";
import { getInstallCopy } from "@/content/marketing/installation";
import { installers } from "@/lib/installers";
import s from "./install.module.css";

const systems = ["iPhone", "Android", "macOS", "Windows"] as const;
const icons = { Android: TabletSmartphone, macOS: Laptop, Windows: Monitor, iPhone: Smartphone };
function releaseFor(system: System) {
  if (system === "iPhone") return null;
  const release = installers[system];
  return release.enabled ? release : null;
}
type System = (typeof systems)[number];
const store = "https://apps.apple.com/kg/app/bazaar-pos/id6833508529";

export function InstallBazaar({ locale }: { locale: string }) {
  const t = getInstallCopy(locale);
  const [current, setCurrent] = useState<System | null>();
  const [selected, select] = useState<System>();
  const [browserOnly, setBrowserOnly] = useState(false);
  const [state, change] = useState<"idle" | "busy" | "manual" | "installed">("idle");
  const { isInstalled, canPrompt, promptInstall, isUnsupported, isSecureInstallContext } =
    usePwaInstall();
  useEffect(() => {
    const ua = navigator.userAgent;
    const system = detectPwaEnvironment(window).isIOS
      ? "iPhone"
      : /Android/i.test(ua)
        ? "Android"
        : /Windows/i.test(ua)
          ? "Windows"
          : /Macintosh/i.test(ua)
            ? "macOS"
            : undefined;
    setCurrent(system ?? null);
    const onInstall = () => change("installed");
    window.addEventListener("appinstalled", onInstall);
    return () => window.removeEventListener("appinstalled", onInstall);
  }, []);
  const active = selected ?? current ?? "Windows";
  const [checked, setChecked] = useState<{ system: System; ok: boolean }>();
  useEffect(() => {
    if (current === undefined) return;
    setChecked(undefined);
    const release = releaseFor(active);
    if (!release) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setChecked({ system: active, ok: false });
    }, 8500);
    fetch(release.path, {
      method: "HEAD",
      redirect: "error",
      cache: "default",
      signal: controller.signal,
    })
      .then((response) => {
        const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
        if (controller.signal.aborted) return;
        const ok =
          !response.redirected &&
          response.status === 200 &&
          (response.headers.get("x-installer-size") ?? response.headers.get("content-length")) ===
            release.size &&
          (mime === release.mime ||
            mime === "application/octet-stream" ||
            (active === "Windows" && mime === "application/x-msdos-program"));
        setChecked({ system: active, ok });
      })
      .catch(() => {
        if (!controller.signal.aborted) setChecked({ system: active, ok: false });
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [active, current]);
  const release = releaseFor(active);
  const checking = checked?.system !== active;
  const label = active === "Android" ? t.apk : active === "macOS" ? t.dmg : t.exe;
  const installed = active === current && (isInstalled || state === "installed");
  const canInstall =
    active === current &&
    !installed &&
    canPrompt &&
    !isUnsupported &&
    isSecureInstallContext &&
    state !== "manual";

  async function install() {
    change("busy");
    try {
      await promptInstall();
    } finally {
      change((old) => (old === "installed" ? old : "manual"));
    }
  }
  return (
    <section className={s.install} id="download" aria-labelledby="installation">
      <h2 id="installation">{t.title}</h2>
      <Tabs>
        <TabsList className={s.systems} aria-label={t.choose}>
          {systems.map((os) => {
            const Icon = icons[os];
            return (
              <TabsTrigger
                key={os}
                id={"device-" + os}
                aria-controls={"setup-" + os}
                active={active === os}
                onClick={() => {
                  select(os);
                  setBrowserOnly(false);
                }}
              >
                <Icon size={30} strokeWidth={1.6} aria-hidden />
                {os}
              </TabsTrigger>
            );
          })}
        </TabsList>
        {systems.map((os) => (
          <TabsPanel
            key={os}
            className={s.panel}
            hidden={os !== active}
            id={"setup-" + os}
            aria-labelledby={"device-" + os}
          >
            {os === "iPhone" ? (
              <Button asChild>
                <a href={store}>
                  {t.store}
                  <ArrowUpRight aria-hidden size={17} />
                </a>
              </Button>
            ) : os === active && release && (checking || checked?.ok) && !browserOnly ? (
              <>
                <p>{t.files[os]}</p>
                <div className="flex flex-wrap items-center justify-center gap-x-2">
                  {checking ? (
                    <Button disabled aria-busy="true">
                      <Download size={18} aria-hidden />
                      {label}
                    </Button>
                  ) : (
                    <Button asChild>
                      <a href={release.path} download>
                        <Download size={18} aria-hidden />
                        {label}
                      </a>
                    </Button>
                  )}
                  {os !== "Android" && (
                    <Button
                      variant="link"
                      disabled={state === "busy"}
                      onClick={() => {
                        setBrowserOnly(true);
                        if (canInstall) void install().catch(() => change("manual"));
                      }}
                    >
                      {t.browser}
                    </Button>
                  )}
                </div>
              </>
            ) : canInstall ? (
              <Button
                disabled={state === "busy"}
                onClick={() => void install().catch(() => change("manual"))}
              >
                <Download size={17} aria-hidden />
                {t.browser}
              </Button>
            ) : (
              <>
                <p role="status">{installed ? t.installed : t[os]}</p>
                <Button asChild>
                  <Link href="/dashboard" prefetch={false}>
                    {t.open}
                  </Link>
                </Button>
              </>
            )}
          </TabsPanel>
        ))}
      </Tabs>
    </section>
  );
}
