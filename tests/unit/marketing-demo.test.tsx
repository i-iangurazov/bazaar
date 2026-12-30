// @vitest-environment jsdom
import type * as WaveModule from "@/components/marketing/SalesWave";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LandingDemo } from "@/components/marketing/LandingDemo";
import { getMarketingCopy } from "@/content/marketing";

vi.mock("@/components/marketing/SalesWave", async (importOriginal) => {
  const original = await importOriginal<typeof WaveModule>();
  return { ...original, SalesWave: () => null };
});

afterEach(cleanup);

describe("public store walkthrough", () => {
  it.each(["ru", "kg", "en"])(
    "keeps a trial receipt local and updates each view in %s",
    (locale) => {
      const { container } = render(
        <LandingDemo
          copy={getMarketingCopy(locale)}
          channels={["a", "b", "c", "d", "e"]}
          locale={locale}
          solutions={{ pos: "POS", inventory: "Inventory" }}
        />,
      );
      const get = (sel: string) => container.querySelector<HTMLElement>(sel)!;
      const num = (sel: string) => Number(get(sel).textContent?.replace(/[^0-9]/g, ""));
      const click = (sel: string) => fireEvent.click(get(sel));
      expect(
        new Set(
          Array.from(
            container.querySelectorAll<HTMLImageElement>('img[src*="gallery-teply-dom"]'),
            (el) => el.src,
          ),
        ).size,
      ).toBe(8);
      expect(get("#pay .primary").hasAttribute("disabled")).toBe(true);
      click(".photo");
      click(".order button:last-of-type");
      expect(num("#pay strong")).toBe(1380);
      click(".order button");
      click("#pay .primary");
      expect(num("#stock .stock:not(.caption) b")).toBe(23);
      for (const selector of [".num", ".answerNum", ".periodPanel strong"])
        expect(num(selector)).toBe(43540);
      click("#pay .primary");
      expect(num(".num")).toBe(43540);
      click("#stock .seg button:last-child");
      expect(num("#stock .stock:not(.caption) b")).toBe(86);
      click("#stock .foot button");
      expect(num(".num")).toBe(42850);
      expect(num("#stock .stock:not(.caption) b")).toBe(24);
      click(".prompts button:nth-child(3)");
      click(".evidence");
      expect(num(".num")).toBe(num(".answerNum"));
      expect(get(".entries [aria-selected=true]").id).toBe("module-0");
      fireEvent.keyDown(get("#module-0"), { key: "End" });
      expect(get("#detail").getAttribute("aria-labelledby")).toBe("module-5");
    },
  );
});
