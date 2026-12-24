// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dashboardKpisAreReady, dashboardKpiValueSelector, listWorkspaceIsReady } from "../../scripts/ux/workspace-readiness";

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
  it.each(["products-search", "inventory-search"] as const)("requires the unique enabled %s inside the settled toolbar", (searchId) => {
    const workspaceSearch = search.replace("products-search", searchId);
    document.body.innerHTML = workspaceSearch;
    expect(listWorkspaceIsReady(searchId)).toBe(true);
    const input = document.querySelector<HTMLInputElement>(`#${searchId}`)!;
    input.disabled = true;
    expect(listWorkspaceIsReady(searchId)).toBe(false);
    input.disabled = false;
    const toolbar = document.querySelector("[data-list-toolbar]")!;
    toolbar.setAttribute("aria-busy", "true");
    expect(listWorkspaceIsReady(searchId)).toBe(false);
    toolbar.removeAttribute("aria-busy");
    document.body.insertAdjacentHTML("beforeend", `<div hidden>${workspaceSearch.replace("type=", "disabled type=")}</div>`);
    // The former visible-toolbar predicate accepted this exact CI failure shape.
    expect(document.querySelectorAll(`#${searchId}`)).toHaveLength(2);
    expect(listWorkspaceIsReady(searchId)).toBe(false);
    document.querySelector("[hidden]")!.remove();
    expect(listWorkspaceIsReady(searchId)).toBe(true);
    document.body.insertAdjacentHTML("beforeend", workspaceSearch);
    expect(listWorkspaceIsReady(searchId)).toBe(false);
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
    expect(listWorkspaceIsReady("products-search")).toBe(false);
    expect(listWorkspaceIsReady("inventory-search")).toBe(false);
    expect(dashboardKpisAreReady()).toBe(false);
  });
});
