// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InstallBazaar } from "@/components/marketing/InstallBazaar";
import { getInstallCopy } from "@/content/marketing/installation";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["ru", "kg", "en"])("installation %s", (locale) => {
  const t = getInstallCopy(locale);
  it("keeps Windows metadata concise", () => {
    expect(t.files.Windows).toBe("Windows x64 · 111 " + (locale === "en" ? "MB" : "МБ"));
  });
  it("distinguishes platform instructions and does not link unpublished binaries", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const { container } = render(<InstallBazaar locale={locale} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["iPhone", "Android", "macOS", "Windows"]);
    for (const system of ["Android", "macOS", "Windows"] as const) {
      fireEvent.click(screen.getByRole("tab", { name: system }));
      await waitFor(() => expect(screen.getByRole("tabpanel").textContent).toContain(t[system]));
    }
    fireEvent.keyDown(tabs[2], { key: "End" });
    expect(document.activeElement).toBe(tabs[3]);
    fireEvent.keyDown(tabs[3], { key: "ArrowRight" });
    expect(document.activeElement).toBe(tabs[0]);
    expect(screen.getByRole("link", { name: t.store }).getAttribute("href")).toBe(
      "https://apps.apple.com/kg/app/bazaar-pos/id6833508529",
    );
    expect(container.querySelector("a[download]")).toBeNull();
  });
  it("selects iPhone on iOS and does not override a manual selection", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("iPhone AppleWebKit Safari");
    render(<InstallBazaar locale={locale} />);
    expect(within(screen.getByRole("tabpanel")).getByRole("link").textContent).toContain(t.store);
    fireEvent.click(screen.getByRole("tab", { name: "macOS" }));
    await waitFor(() => expect(screen.getByRole("tabpanel").textContent).toContain(t.macOS));
  });
});

describe("direct downloads", () => {
  const t = getInstallCopy("ru");
  const response = (bytes: string, type = "application/octet-stream", status = 200) =>
    new Response(null, { status, headers: { "content-type": type, "content-length": bytes } });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    [
      "macOS",
      "NEXT_PUBLIC_BAZAAR_MACOS_BUILD",
      "1.0.2-arm64",
      "118479279",
      "application/x-apple-diskimage",
      t.dmg,
      "/downloads/Bazaar-1.0.2-arm64.dmg",
    ],
    [
      "Windows",
      "NEXT_PUBLIC_BAZAAR_WINDOWS_BUILD",
      "1.0.2-x64-unsigned",
      "116051366",
      "application/x-msdownload",
      t.exe,
      "/downloads/Bazaar-1.0.2-x64.exe",
    ],
    [
      "Android",
      "NEXT_PUBLIC_BAZAAR_ANDROID_BUILD",
      "1.0.2-7",
      "25994381",
      "application/vnd.android.package-archive",
      t.apk,
      "/downloads/Bazaar-1.0.2-7.apk",
    ],
  ])(
    "only offers the selected, staged %s package",
    async (os, env, build, size, mime, label, url) => {
      vi.stubEnv(env, build);
      const request = vi.fn().mockResolvedValue(response(size, mime));
      vi.stubGlobal("fetch", request);
      render(<InstallBazaar locale="ru" />);
      fireEvent.click(screen.getByRole("tab", { name: os }));
      const link = await screen.findByRole("link", { name: label });
      expect(link.getAttribute("href")).toBe(url);
      expect(request).toHaveBeenCalledWith(
        url,
        expect.objectContaining({ method: "HEAD", redirect: "error", cache: "default" }),
      );
      if (os !== "Android") {
        if (os === "Windows") expect(screen.getByText("Windows x64 · 111 МБ")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: t.browser }));
        expect(screen.getByRole("tabpanel").textContent).toContain(
          os === "Windows" ? t.Windows : t.macOS,
        );
      }
      fireEvent.click(screen.getByRole("tab", { name: "iPhone" }));
      expect(document.querySelector("a[download]")).toBeNull();
    },
  );

  it.each([
    response("0"),
    response("116051366", "text/html"),
    response("116051366", "application/octet-stream", 404),
  ])("keeps browser installation available for a missing or invalid file", async (reply) => {
    vi.stubEnv("NEXT_PUBLIC_BAZAAR_WINDOWS_BUILD", "1.0.2-x64-unsigned");
    const request = vi.fn().mockResolvedValue(reply);
    vi.stubGlobal("fetch", request);
    render(<InstallBazaar locale="ru" />);
    fireEvent.click(screen.getByRole("tab", { name: "Windows" }));
    await request.mock.results[0].value;
    expect(document.querySelector("a[download]")).toBeNull();
    await waitFor(() => expect(screen.getByRole("tabpanel").textContent).toContain(t.Windows));
  });
});
