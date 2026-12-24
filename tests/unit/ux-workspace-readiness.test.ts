// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dashboardKpisAreReady, dashboardKpiValueSelector, productListIsReady } from "../../scripts/ux/workspace-readiness";

const search = `<section data-list-toolbar><input type="search" id="products-search"></section>`;
const kpis = ["sales", "receipts", "average", "profit"]
  .map((key) => `<a data-dashboard-kpi="${key}"><p>0</p><p>description</p></a>`)
  .join("");

beforeEach(() => {
  vi.spyOn(document, "readyState", "get").mockReturnValue("complete");
  // jsdom has no layout. Model rendered and hidden subtrees explicitly.
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    return (this.closest("[hidden]") ? [] : [{ width: 100, height: 20 }]) as unknown as DOMRectList;
  });
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("strict workspace readiness", () => {
  it("requires the unique enabled product search inside the settled toolbar", () => {
    document.body.innerHTML = search;
    expect(productListIsReady()).toBe(true);
    const input = document.querySelector<HTMLInputElement>("#products-search")!;
    input.disabled = true;
    expect(productListIsReady()).toBe(false);
    input.disabled = false;
    const toolbar = document.querySelector("[data-list-toolbar]")!;
    toolbar.setAttribute("aria-busy", "true");
    expect(productListIsReady()).toBe(false);
    toolbar.removeAttribute("aria-busy");
    document.body.insertAdjacentHTML("beforeend", `<div hidden>${search.replace("type=", "disabled type=")}</div>`);
    // The former visible-toolbar predicate accepted this exact CI failure shape.
    expect(document.querySelectorAll("#products-search")).toHaveLength(2);
    expect(productListIsReady()).toBe(false);
    document.querySelector("[hidden]")!.remove();
    expect(productListIsReady()).toBe(true);
    document.body.insertAdjacentHTML("beforeend", search);
    expect(productListIsReady()).toBe(false);
  });

  it("requires every KPI exactly once, even when the duplicate is hidden", () => {
    document.body.innerHTML = kpis;
    expect(dashboardKpisAreReady()).toBe(true);
    expect(document.querySelectorAll(dashboardKpiValueSelector("sales"))).toHaveLength(1);
    expect(document.querySelector(dashboardKpiValueSelector("sales"))?.textContent).toBe("0");
    document.body.insertAdjacentHTML("beforeend", `<div hidden>${kpis}</div>`);
    expect(dashboardKpisAreReady()).toBe(false);
    expect(document.querySelectorAll(dashboardKpiValueSelector("sales"))).toHaveLength(2);
    document.querySelector("[hidden]")!.remove();
    expect(dashboardKpisAreReady()).toBe(true);
    document.querySelector('[data-dashboard-kpi="receipts"]')!.setAttribute("data-dashboard-kpi", "sales");
    expect(dashboardKpisAreReady()).toBe(false);
  });

  it("does not accept a partially streamed document", () => {
    document.body.innerHTML = search + kpis;
    vi.mocked(Object.getOwnPropertyDescriptor(document, "readyState")!.get!).mockReturnValue("interactive");
    expect(productListIsReady()).toBe(false);
    expect(dashboardKpisAreReady()).toBe(false);
  });
});
