"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

import { getNativePlatform } from "@/lib/native/platform";

const easing = "cubic-bezier(0.2, 0.75, 0.25, 1)";

export function useIOSRouteMotion(pathname: string) {
  const surfaceRef = useRef<HTMLElement | null>(null);
  const previousPath = useRef(pathname);

  useLayoutEffect(() => {
    const from = previousPath.current;
    previousPath.current = pathname;
    const surface = surfaceRef.current;
    if (
      from === pathname || !surface?.animate || getNativePlatform() !== "ios" ||
      !window.matchMedia("(max-width: 767px)").matches ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) return;

    const offset = pathname.startsWith(`${from}/`) ? "12px"
      : from.startsWith(`${pathname}/`) ? "-12px" : undefined;
    const header = offset ? surface.querySelector<HTMLElement>("[data-page-header], [data-pos-mobile-header]") : null;
    // Keep fixed checkout actions, scroll and the shell in their original
    // coordinate system. Only the title carries the directional cue.
    const fade = surface.animate([{ opacity: 0.86 }, { opacity: 1 }], {
      duration: header ? 220 : 180,
      easing,
    });
    const slide = offset && header?.animate?.([{ translate: offset }, { translate: "0px" }], {
      duration: 220,
      easing,
    });
    return () => {
      fade.cancel();
      if (slide) slide.cancel();
    };
  }, [pathname]);

  return useCallback((surface: HTMLElement | null) => {
    surfaceRef.current = surface;
  }, []);
}
