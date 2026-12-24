/** These predicates run in the real browser. Count the entire DOM, including
 * streamed/hidden elements, because Playwright's strict CSS locators do too.
 * Never pick the first match or silently allow duplicate controls to remain. */
export function listWorkspaceIsReady(searchId: "products-search" | "inventory-search"): boolean {
  if (document.readyState !== "complete") return false;
  const toolbars = document.querySelectorAll("[data-list-toolbar]");
  const searches = document.querySelectorAll<HTMLInputElement>(`#${searchId}`);
  if (toolbars.length !== 1 || searches.length !== 1) return false;
  const toolbar = toolbars[0];
  const search = searches[0];
  return (
    toolbar.getAttribute("aria-busy") !== "true" &&
    toolbar.contains(search) &&
    toolbar.getClientRects().length > 0 &&
    search.getClientRects().length > 0 &&
    getComputedStyle(search).visibility === "visible" &&
    !search.disabled
  );
}

export function dashboardKpisAreReady(): boolean {
  if (document.readyState !== "complete") return false;
  const kpis = [...document.querySelectorAll("[data-dashboard-kpi]")];
  return (
    kpis.length === 4 &&
    ["sales", "receipts", "average", "profit"].every(
      (key) => kpis.filter((element) => element.getAttribute("data-dashboard-kpi") === key).length === 1,
    ) &&
    kpis.every(
      (element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible",
    )
  );
}

/** A KPI card contains both its value and a descriptive paragraph. Select the
 * value in every matching card, not the first global match (which could hide a
 * duplicate card). The strict locator still rejects a second card's value. */
export function dashboardKpiValueSelector(key: "sales" | "receipts"): string {
  return `[data-dashboard-kpi="${key}"] > p:first-of-type`;
}
