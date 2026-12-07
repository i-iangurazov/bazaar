import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFile(path.join(process.cwd(), relativePath), "utf8");

describe("pos entry navigation", () => {
  it("does not auto-redirect away from the POS hub when a shift is already open", async () => {
    const source = await readSource("src/app/(app)/pos/pos-workspace.tsx");

    expect(source).toContain("router.push(`/pos/sell?registerId=${shift.registerId}`)");
    expect(source).not.toContain("router.replace(`/pos/sell?registerId=${selectedRegister.id}`)");
    expect(source).not.toContain("router.replace(`/pos/sell?registerId=");
    expect(source).toContain('t("entry.readyToSell")');
  });

  it("does not show a permanent entry spinner while no register is selected", async () => {
    const source = await readSource("src/app/(app)/pos/pos-workspace.tsx");

    expect(source).toContain(
      "const entryLoading = Boolean(selectedRegister && entryQuery.isLoading);",
    );
    expect(source).not.toContain("registersQuery.isLoading || entryQuery.isLoading");
    expect(source).not.toContain("{entryQuery.isLoading ? (");
  });

  it("shows a scoped close-shift path from the open-shift POS hub", async () => {
    const source = await readSource("src/app/(app)/pos/pos-workspace.tsx");

    expect(source).toContain("const activeRegisterId =");
    expect(source).toContain("href={`/pos/shifts?registerId=${activeRegisterId}`}");
    expect(source).toContain('t("shifts.closeShift")');
    expect(source).toMatch(/!openShift\s*\?\s*<Button disabled>/);
  });

  it("links back to shifts below the register-creation action on mobile", async () => {
    for (const file of ["src/app/(app)/pos/pos-workspace.tsx", "src/app/(app)/pos/registers/page.tsx"]) {
      const source = await readSource(file);
      expect(source).toMatch(/t\("registers\.create"\)[\s\S]+href="\/pos\/shifts">\{t\("shifts\.returnToShifts"\)\}/);
    }
  });

  it("uses real document values and saves a mobile comment from the first draft and on corrections", async () => {
    const source = await readSource("src/app/(app)/pos/sell/page.tsx");
    expect(source).toContain("const saleDocument = isCompletedSaleEdit ? journalSelectedSale : sale;");
    expect(source).toContain("value={saleDocument?.number ?? tCommon(\"notAvailable\")}");
    expect(source).toContain("saleStatusLabel(saleDocument.status)");
    const createDraft = source.slice(source.indexOf("const ensureSaleDraftId"), source.indexOf("const handleAddLine"));
    expect(createDraft).toContain("notes: isPhoneScreen === true ? mobileComment.trim() || undefined : undefined");
    const editReceipt = source.slice(source.indexOf("await editCompletedSaleMutation.mutateAsync"));
    expect(editReceipt).toContain("notes: mobileComment.trim() || null");
    expect(editReceipt).not.toContain("notes: mobileComment.trim() || journalSelectedSale.notes");
  });

  it("labels the ordinary mobile receipt and separates adjacent visible sale sections once", async () => {
    const [source, ru, kg, en] = await Promise.all([
      readSource("src/app/(app)/pos/sell/page.tsx"),
      readSource("messages/ru.json"),
      readSource("messages/kg.json"),
      readSource("messages/en.json"),
    ]);
    const saleForm = source.slice(source.indexOf("const renderRegisterPanel"), source.indexOf("const renderSaleScreen"));
    expect(saleForm).toContain('isCompletedSaleEdit ? checkoutPanelTitle : t("sell.mobile.order")');
    expect([ru, kg, en].map((messages) => JSON.parse(messages).pos.sell.mobile.order)).toEqual([
      "Данные чека", "Чектин маалыматы", "Receipt details",
    ]);
    expect(saleForm).not.toContain("border-y");
    const tabs = saleForm.slice(saleForm.indexOf("const renderDocumentTab"));
    expect(tabs.match(/className="divide-y divide-border/g)).toHaveLength(2);
    expect(saleForm).toContain('{saleOptions ? <div className="bg-card px-3">{saleOptions}</div> : null}');
  });

  it("keeps completed receipt corrections available without a current shift and respects loyalty restrictions", async () => {
    const source = await readSource("src/app/(app)/pos/sell/page.tsx");
    const service = await readSource("src/server/services/pos.ts");
    const discount = source.slice(source.indexOf("const canEditDocumentDiscount"), source.indexOf("const handleMobileDone"));
    expect(discount).toMatch(/isCompletedSaleEdit\s*\?[^\n]+loyalty\.status === "RELEASED"[^\n]*\s*:\s*hasOpenShift/);
    expect(discount).toContain("saleId && hasCartLines && canEditDocumentDiscount");
    expect(service).toContain('if (loyaltyApplication && loyaltyApplication.status !== "RELEASED")');
    expect(source).toContain("onEdit={activeStoreId || isCompletedSaleEdit ? () => setCustomerSelectorOpen(true)");
  });

  it("keeps shift and receipt blocker state fresh across POS navigation", async () => {
    const entrySource = await readSource("src/app/(app)/pos/pos-workspace.tsx");
    const sellSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const shiftsSource = await readSource("src/app/(app)/pos/shifts/page.tsx");

    expect(entrySource).toContain('refetchOnMount: "always"');
    expect(entrySource).toContain("staleTime: 0");
    expect(entrySource).toContain(
      "trpcUtils.pos.shifts.currentHeader.fetch(input, { staleTime: 0 })",
    );
    // Blocker counts come from the server; fabricated optimistic rows caused stale warnings.
    expect(sellSource).not.toContain("trpcUtils.pos.shifts.current.setData");
    expect(sellSource).toContain("trpcUtils.pos.shifts.current.invalidate(input)");
    expect(sellSource).toContain("const shiftStatePending =");
    expect(sellSource).toContain("const shiftStateError =");
    expect(shiftsSource).toContain('refetchOnMount: "always"');
    expect(shiftsSource).toContain("trpcUtils.pos.shifts.current.cancel(input)");
    expect(shiftsSource).toContain("trpcUtils.pos.shifts.currentHeader.cancel(input)");
    expect(shiftsSource).toContain("currentShiftQuery.refetch({ cancelRefetch: true })");
    expect(shiftsSource).toContain("const fresh = await refreshShift()");
    expect(shiftsSource).toContain('"shift.updated":');
    expect(shiftsSource).toContain("shiftId: targetShiftId");
    expect(shiftsSource).toContain("currentShiftQuery.isFetching ||");
  });

  it("requires a closing note in the shift UI when counted cash does not match expected cash", async () => {
    const source = await readSource("src/app/(app)/pos/shifts/page.tsx");

    expect(source).toContain("const closeNoteRequired =");
    expect(source).toContain("Math.abs(cashDifference) > 0.009");
    expect(source).toContain('t("shifts.differenceNoteRequired")');
    expect(source).toContain("!closeNoteValid");
  });

  it("shows explicit shift close and cash-out validation instead of silently disabling close", async () => {
    const pageSource = await readSource("src/app/(app)/pos/shifts/page.tsx");
    const serviceSource = await readSource("src/server/services/pos.ts");
    const routerSource = await readSource("src/server/trpc/routers/pos.ts");
    const ruMessages = await readSource("messages/ru.json");

    expect(pageSource).toContain("const closeBlockingMessage =");
    expect(pageSource).toContain("const closeWarningMessage =");
    expect(pageSource).toContain('t("shifts.overWithdrawalWarning"');
    expect(pageSource).toContain("Math.max(0, report.summary.expectedCashKgs)");
    expect(pageSource).toContain('t("shifts.countedCashNegative")');
    expect(pageSource).toContain('t("shifts.cashOutExceedsExpectedCash")');
    expect(pageSource).toContain('t("shifts.calculatedCash")');
    expect(pageSource).toContain('t("shifts.overWithdrawal")');
    expect(pageSource).toContain('t("shifts.countableCash")');
    expect(pageSource).toContain("cashOutReasonOptions");
    expect(pageSource).toContain('t("shifts.cashOutReasonCollection")');
    expect(serviceSource).not.toContain('throw new AppError("posShiftExpectedCashNegative"');
    expect(serviceSource).toContain('throw new AppError("posShiftExpectedCashInvalid"');
    expect(serviceSource).toContain('throw new AppError("posShiftCountedCashNegative"');
    expect(serviceSource).toContain('throw new AppError("posCashOutExceedsExpectedCash"');
    expect(serviceSource).toContain("overWithdrawalKgs");
    expect(serviceSource).toContain("countableCashKgs");
    expect(routerSource).toContain("closingCashCountedKgs: z.number()");
    expect(routerSource).not.toContain("closingCashCountedKgs: z.number().min(0)");
    expect(ruMessages).toContain("Изъятия превысили расчетную наличность");
    expect(ruMessages).toContain("Инкассация");
  });

  it("lets assigned-store cashiers close shifts and exposes every recoverable blocker", async () => {
    const pageSource = await readSource("src/app/(app)/pos/shifts/page.tsx");
    const serviceSource = await readSource("src/server/services/pos.ts");
    const routerSource = await readSource("src/server/trpc/routers/pos.ts");

    expect(routerSource).toContain("close: cashierProcedure");
    expect(routerSource).toContain("complete: cashierProcedure");
    expect(routerSource).toContain("cancel: cashierProcedure");
    expect(serviceSource).toContain("activeReceiptCount");
    expect(serviceSource).toContain("returnDraftCount");
    expect(serviceSource).toContain('route: "pos.returns.cancel"');
    expect(serviceSource).toContain('action: "POS_RETURN_CANCEL"');
    expect(pageSource).toContain("unresolvedDraftCount");
    expect(pageSource).toContain("transferDraftMutation");
    expect(pageSource).toContain("handleCancelReceipt");
    expect(pageSource).not.toContain("optimisticallyResolvedActiveReceiptIds");
    expect(pageSource).toContain("await cancelDraftMutation.mutateAsync({ saleId })");
    expect(pageSource).toContain("await refreshShift()");
    expect(pageSource).toContain("cancelDraftMutation.isLoading ||");
    expect(pageSource).toContain("cancelReturnMutation");
    expect(pageSource).toContain("parseMoneyInput(countedCash)");
  });

  it("shows cash and non-cash payment totals in shift close and shift history UI", async () => {
    const source = await readSource("src/app/(app)/pos/shifts/page.tsx");

    expect(source).toContain('t("shifts.salesSummary")');
    expect(source).toContain('t("shifts.cashSales")');
    expect(source).toContain("report.summary.cashSalesKgs");
    expect(source).toContain('t("shifts.nonCashSales")');
    expect(source).toContain("report.summary.nonCashSalesKgs");
    expect(source).toContain('t("shifts.nonCashTotal")');
    expect(source).toContain("report.summary.nonCashNetKgs");
    expect(source).toContain("shift.summary.cashSalesKgs");
    expect(source).toContain("shift.summary.nonCashSalesKgs");
    expect(source).toContain("shift.summary.totalSalesKgs");
  });

  it("keeps the cashier POS screen on theme tokens for dark mode support", async () => {
    const source = await readSource("src/app/(app)/pos/sell/page.tsx");

    expect(source).toContain("bg-card");
    expect(source).toContain("bg-muted/40");
    expect(source).toContain("text-success-foreground");
    expect(source).toContain("dark:hover:bg-accent/40");
    expect(source).not.toContain("bg-white");
    expect(source).not.toContain("bg-slate-50");
    expect(source).not.toContain("border-slate-200");
    expect(source).not.toContain("bg-[#fffdf4]");
    expect(source).not.toContain("bg-emerald-");
    expect(source).not.toContain("text-emerald-");
  });

  it("does not block adding out-of-stock or missing-price products to a POS sale", async () => {
    const source = await readSource("src/app/(app)/pos/sell/page.tsx");

    expect(source).toContain("const priceMissing = priceKgs === null;");
    expect(source).toContain(
      "void trackCartSyncPromise(handleAddLine(product.id, product, { refocusSearch: true }));",
    );
    expect(source).toContain("priceMissing ? priceMissingLabel : formatSaleMoney(priceKgs)");
    expect(source).toContain('priceMissingLabel={t("sell.priceMissing")}');
    expect(source).not.toContain("const productBlocked = priceMissing;");
    expect(source).not.toContain("aria-disabled={productBlocked}");
    expect(source).not.toContain('t("sell.priceMissingCannotSell")');
    expect(source).not.toContain("stockBlocked");
    expect(source).not.toContain('t("sell.insufficientStock")');
  });

  it("lets cashiers edit POS sale line unit prices inline", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const routerSource = await readSource("src/server/trpc/routers/pos.ts");
    const serviceSource = await readSource("src/server/services/pos.ts");

    expect(pageSource).toContain("handleUpdateLinePrice");
    expect(pageSource).toContain("formatSaleMoneyDraft(line.unitPriceKgs)");
    expect(pageSource).toContain("patchOptimisticLine(lineId, { unitPriceKgs });");
    expect(pageSource).toContain("scheduleLineSync(lineId, { unitPriceKgs });");
    expect(routerSource).toContain("unitPriceKgs: z.number().min(0).optional()");
    expect(serviceSource).toContain("unitPriceKgs: nextUnitPriceKgs");
    expect(serviceSource).toContain("lineTotalKgs: roundMoney(nextUnitPriceKgs * nextQty)");
  });

  it("keeps POS cart interactions local-first without remounting rows or refetching sale lines", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");

    expect(pageSource).toContain("serverLineId?: string;");
    expect(pageSource).toContain("serverLineId: updatedLine.id");
    expect(pageSource).toContain("const resolveRemoteLineId = useCallback");
    expect(pageSource).toContain("saleId && !journalEditSaleId");
    expect(pageSource).toContain(
      "!hasLocalCartLines || !trpcUtils.pos.sales.get.getData({ saleId })",
    );
    expect(pageSource).toContain("const PosProductButton = memo(function PosProductButton");
    expect(pageSource).toContain("const handleProductClick = useCallback");
    expect(pageSource).toContain("removedOptimisticLineIdsRef.current.add(lineId);");
    expect(pageSource).toContain("pendingAddProductIdsRef.current.has(productId)");
    expect(pageSource).toContain("scheduleLineSync(localLineId, { qty: nextQty });");
    expect(pageSource).toContain("await flushPendingLineSyncs();");
    expect(pageSource).not.toContain("id: updatedLine.id");
    expect(pageSource).not.toContain("endCartSync(targetSaleId)");
    expect(pageSource).not.toContain("setPendingCartMutationCount");
    expect(pageSource).not.toContain("[focusLineSearchInput, hasOpenShift, saleId]");
  });

  it("clears POS cart runtime sync state between receipt sessions", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const cleanupBlock = pageSource.slice(
      pageSource.indexOf("const clearCartRuntimeSyncState"),
      pageSource.indexOf("const createDraftMutation"),
    );
    const completeBlock = pageSource.slice(
      pageSource.indexOf("const completeMutation"),
      pageSource.indexOf("const sale = saleQuery.data"),
    );
    const cancelBlock = pageSource.slice(
      pageSource.indexOf("const cancelDraftMutation"),
      pageSource.indexOf("const updateCustomerMutation"),
    );
    const handleAddLineBlock = pageSource.slice(
      pageSource.indexOf("const handleAddLine"),
      pageSource.indexOf("useEffect(() => {\n    if (!hasOpenShift)"),
    );

    expect(pageSource).toContain("const cartSessionVersionRef = useRef(0);");
    expect(cleanupBlock).toContain("cartSessionVersionRef.current += 1;");
    expect(cleanupBlock).toContain("Object.values(lineSyncTimersRef.current)");
    expect(cleanupBlock).toContain("lineSyncDraftsRef.current = {};");
    expect(cleanupBlock).toContain("lineSyncInFlightRef.current.clear();");
    expect(cleanupBlock).toContain("lineSyncPendingRef.current.clear();");
    expect(cleanupBlock).toContain("pendingAddProductIdsRef.current.clear();");
    expect(cleanupBlock).toContain("pendingCartSyncPromisesRef.current.clear();");
    expect(cleanupBlock).toContain("pendingCartMutationCountRef.current = 0;");
    expect(cleanupBlock).toContain("draftCreationRef.current = null;");
    expect(cleanupBlock).toContain("completeSubmitInFlightRef.current = false;");
    expect(cleanupBlock).toContain("optimisticLineServerIdsRef.current = {};");
    expect(cleanupBlock).toContain("removedOptimisticLineIdsRef.current.clear();");
    expect(completeBlock).toContain("clearCartRuntimeSyncState();");
    expect(completeBlock).toContain("void Promise.all([");
    expect(cancelBlock).toContain("clearCartRuntimeSyncState();");
    expect(cancelBlock).toContain("void Promise.all([");
    expect(handleAddLineBlock).toContain(
      "const cartSessionVersion = cartSessionVersionRef.current;",
    );
    expect(handleAddLineBlock).toContain(
      "if (cartSessionVersionRef.current !== cartSessionVersion)",
    );
    expect(pageSource).not.toContain("onSuccess: (sale) =>");
  });

  it("reconciles server active drafts into the visible cart state", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const migrationSource = await readSource(
      "prisma/migrations/20260614143000_pos_active_draft_held_scope/migration.sql",
    );

    expect(pageSource).toContain("if (!activeDraft?.id || saleId || lastCompletedSale");
    expect(pageSource).toContain("setSaleId(activeDraft.id);");
    expect(pageSource).toContain("setOptimisticSaleLines(null);");
    expect(pageSource).toContain("paymentAutoFillRef.current = { saleId: null, totalKgs: null };");
    expect(pageSource).toContain("if (activeDraft?.id) {\n      handleResumeActiveDraft();");
    expect(pageSource).toContain("sale.status === CustomerOrderStatus.DRAFT");
    expect(pageSource).toContain("sale.status === CustomerOrderStatus.COMPLETED");
    expect(migrationSource).toContain(
      'DROP INDEX IF EXISTS "CustomerOrder_pos_active_draft_unique"',
    );
    expect(migrationSource).toContain('"isHeld" = false');
  });

  it("keeps the new POS view for desktop and uses the dedicated mobile quick-sale flow only for phones", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");

    expect(pageSource).toContain('window.matchMedia("(max-width: 767px)")');
    expect(pageSource).toContain("const DesktopPosSaleView = () => (");
    expect(pageSource).toContain("const MobilePosView = () => {");
    expect(pageSource).toContain("{isPhoneScreen ? MobilePosView() : DesktopPosSaleView()}");
    expect(pageSource).toContain("const MobileCustomerSheet = () => {");
    expect(pageSource).toContain("{MobileCustomerSheet()}");
    expect(pageSource).not.toContain("<MobileCustomerSheet />");
    expect(pageSource).toContain('t("sell.openCart")');
    expect(pageSource).toContain('t("sell.customerSelectorTitle")');
    expect(pageSource).toContain('t("sell.paymentsTitle")');
  });

  it("keeps POS customer management inside the sale screen with email-or-phone contact", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const customerServiceSource = await readSource("src/server/services/customers.ts");
    const posRouterSource = await readSource("src/server/trpc/routers/pos.ts");

    expect(pageSource).toContain("type CustomerCreatePanelProps = {");
    expect(pageSource).toContain("const CustomerCreatePanel = ({");
    expect(pageSource).toContain('emailPlaceholder={t("sell.customerEmailPlaceholder")}');
    expect(pageSource).toContain('phonePlaceholder={t("sell.customerPhonePlaceholder")}');
    expect(pageSource).toContain('addressPlaceholder={t("sell.customerAddressPlaceholder")}');
    expect(pageSource).toContain('const phoneDigits = phone.replace(/\\D/g, "");');
    expect(pageSource).toContain("if (!email && !phoneDigits) {");
    expect(pageSource).toContain("email: email || null");
    expect(pageSource).toContain("const openCustomerEdit = () => {");
    expect(pageSource).toContain("const handleUpdateSelectedCustomer = async () => {");
    expect(pageSource).toContain('title={t("sell.editCustomer")}');
    expect(pageSource).toContain("setReceiptJournalOpen(true)");
    expect(pageSource).toContain('title={t("sell.receiptJournal")}');
    expect(pageSource).toContain("const handleStartJournalReturn = async () => {");
    expect(posRouterSource).toContain("update: cashierProcedure");
    expect(posRouterSource).toContain("cashiers: router({");
    expect(customerServiceSource).toContain("normalizeOptionalCustomerPhone(input.phone)");
    expect(customerServiceSource).toContain("ensureCustomerContact({ email, phone });");
    expect(customerServiceSource).toContain(
      "normalizeUpdatedCustomerPhone(input.phone, existing.phone)",
    );
  });

  it("keeps receipt journal returns tied to loaded receipt lines and blocks zero-quantity completion", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const ruMessages = await readSource("messages/ru.json");

    expect(pageSource).toContain("const journalReturnAvailableQtyByLine =");
    expect(pageSource).toContain("const journalReturnLineStates =");
    expect(pageSource).toContain("const hasJournalReturnableLines =");
    expect(pageSource).toContain("const hasJournalReturnSelection =");
    expect(pageSource).toContain('t("history.returnLinesMissing")');
    expect(pageSource).toContain('t("history.returnNotAvailable")');
    expect(pageSource).toContain("disabled={isJournalReturnBusy || !hasJournalReturnableLines}");
    expect(pageSource).toContain(
      "isJournalReturnBusy || !hasJournalReturnableLines || !journalReturnQuoteReady",
    );
    expect(ruMessages).toContain('"returnLinesMissing"');
    expect(ruMessages).toContain('"returnNotAvailable"');
  });

  it("opens completed receipt corrections in the normal POS cart without draft mutations", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const historySource = await readSource("src/app/(app)/pos/history/page.tsx");
    const routerSource = await readSource("src/server/trpc/routers/pos.ts");
    const serviceSource = await readSource("src/server/services/pos.ts");

    expect(pageSource).toContain("completedSaleEditHydratedRef");
    expect(pageSource).toContain("receiptEditDeepLinkRef.current = null;");
    expect(pageSource).toContain(
      "const deepLinkedEditSaleId = receiptEditDeepLinkRef.current?.startsWith",
    );
    expect(pageSource).toContain("setJournalEditSaleId(deepLinkedEditSaleId);");
    expect(pageSource).toContain("journalSaleDetailQuery.isFetching");
    expect(pageSource).toContain(
      "void trpcUtils.pos.sales.get.invalidate({ saleId: saleItem.id });",
    );
    expect(pageSource).toContain("setOptimisticSaleLines(");
    expect(pageSource).toContain("serverLineId: line.id");
    expect(pageSource).toContain("setSelectedCustomer(");
    expect(pageSource).toContain("journalSelectedSale.discountKgs");
    expect(pageSource).toContain('t("sell.editingReceipt"');
    expect(pageSource).toContain("if (completedSaleEditIdRef.current)");
    expect(pageSource).toContain("completedSaleEditIdRef.current === targetSaleId");
    expect(pageSource).toContain("editCompletedSaleMutation.mutateAsync({");
    expect(pageSource).toContain("payments: paymentPayload.payments");
    expect(pageSource).toContain("readOnly={payments.length === 1}");
    expect(historySource).toContain("const openReceiptEditor = (saleId: string) =>");
    expect(historySource).toContain("&receiptId=${encodeURIComponent(saleId)}&mode=edit");
    expect(pageSource).toContain("completedSaleEditIdempotencyKeyRef.current");
    expect(pageSource).toContain("clearCompletedSaleEditUi();");
    expect(pageSource).toContain('t("sell.saveReceiptCorrection")');
    expect(pageSource).not.toContain("const JournalEditReceiptModal");
    expect(pageSource).not.toContain('data-testid="pos-receipt-edit-modal"');
    expect(routerSource).toContain("discountKgs: z.number().min(0).optional()");
    expect(routerSource).toContain("payments: z.array(paymentSchema).max(4).optional()");
    expect(serviceSource).toContain("requestedDiscountKgs");
    expect(serviceSource).toContain("const stockDelta = roundQuantity(oldQty - desiredQty);");
    expect(serviceSource).toContain('route: "pos.sales.editCompleted"');
    expect(serviceSource).toContain("cashDeltaKgs");
  });

  it("keeps mobile quick-sale on theme tokens with images, customer selection, editable price, discount, and receipt actions", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");

    const mobileHeaderClasses = Array.from(
      pageSource.matchAll(/<header className="([^"]*\bmd:hidden\b[^"]*)">/g),
      (match) => match[1].split(/\s+/),
    );
    expect(mobileHeaderClasses).toContainEqual(
      expect.arrayContaining(["sticky", "top-0", "border-border", "bg-background", "md:hidden"]),
    );
    // Photo rendering and interactions are covered by the runtime photo-button
    // tests and scripts/ux/pos-photo-wholesale-check.ts, rather than source spelling.
    expect(pageSource).toContain('variant="mobile"');
    expect(pageSource).toContain("currentCustomerLabel");
    expect(pageSource).toContain("handleSelectCustomer({");
    expect(pageSource).toContain("lineInputDrafts[line.id]?.price");
    expect(pageSource).not.toContain("key={`${line.id}:mobile-price:${line.unitPriceKgs}`}");
    expect(pageSource).toContain("handleUpdateLinePrice(");
    expect(pageSource).toContain('t("sell.saleDiscount")');
    expect(pageSource).toContain("const renderMobileDiscountSheet = () =>");
    expect(pageSource).toContain("openMobileDiscountEditor");
    expect(pageSource).toContain('data-testid="pos-mobile-discount-sheet"');
    expect(pageSource).toContain('data-testid="pos-mobile-discount-input"');
    expect(pageSource).toContain("{renderMobileDiscountSheet()}");
    expect(pageSource).toContain('if (!hasLocalCartLines) {\n        setDiscountDraft("");');
    expect(pageSource).toContain("subtotalKgs: updatedDiscount.subtotalKgs");
    expect(pageSource).toContain("handleComplete");
    expect(pageSource).toContain('handleReceiptPdf("print", "precheck")');
  });

  it("keeps POS product search stable while adding products optimistically", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const addLineMutationBlock = pageSource.slice(
      pageSource.indexOf("const addLineMutation"),
      pageSource.indexOf("const updateLineMutation"),
    );
    const handleAddLineBlock = pageSource.slice(
      pageSource.indexOf("const handleAddLine"),
      pageSource.indexOf("useEffect(() => {\n    if (!hasOpenShift)"),
    );

    expect(addLineMutationBlock).not.toContain("setLineSearch");
    expect(handleAddLineBlock).not.toContain('setLineSearch("")');
    expect(pageSource).toContain(
      "void trackCartSyncPromise(handleAddLine(product.id, product, { refocusSearch: true }));",
    );
    expect(pageSource).toContain(
      "!hasLocalCartLines || !trpcUtils.pos.sales.get.getData({ saleId })",
    );
  });

  it("keeps mobile POS catalog search and add selection stable by product id", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const handleAddLineBlock = pageSource.slice(
      pageSource.indexOf("const handleAddLine"),
      pageSource.indexOf("useEffect(() => {\n    if (!hasOpenShift)"),
    );
    const mobileSelectBlock = pageSource.slice(
      pageSource.indexOf("const handleMobileProductSelect"),
      pageSource.indexOf("const activeLineInputValue"),
    );

    expect(pageSource).toContain(
      'const useImmediateCatalogSearch = isPhoneScreen === true && mobileScreen === "catalog";',
    );
    expect(pageSource).toContain(
      "const searchTerm = useImmediateCatalogSearch ? lineSearch.trim() : debouncedLineSearch;",
    );
    expect(pageSource).toContain("keepPreviousData: !useImmediateCatalogSearch");
    expect(pageSource).toContain("refetchOnWindowFocus: false");
    expect(
      handleAddLineBlock.indexOf("pendingAddProductIdsRef.current.has(productId)"),
    ).toBeLessThan(handleAddLineBlock.indexOf("applyOptimisticAdd(productForCart"));
    expect(handleAddLineBlock).toContain(
      "const shouldIncrementExisting = options.incrementExisting ?? true;",
    );
    expect(handleAddLineBlock).toContain(
      "applyOptimisticAdd(productForCart, { incrementExisting: shouldIncrementExisting });",
    );
    expect(mobileSelectBlock).toContain("mobilePendingProductId === product.id");
    expect(mobileSelectBlock).toContain("mobileProductSelectLocksRef.current[product.id]");
    expect(mobileSelectBlock).toContain("setMobilePendingProductId(product.id)");
    expect(mobileSelectBlock).toContain(
      "handleAddLine(product.id, product, { refocusSearch: false, incrementExisting: false })",
    );
    expect(pageSource).toContain("const isPendingProduct = mobilePendingProductId === product.id;");
    expect(pageSource).toContain("data-product-id={product.id}");
  });

  it("shows real product identity in the mobile catalog and guards active receipts on back", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const mobileCatalogBlock = pageSource.slice(
      pageSource.indexOf("const renderCatalogScreen"),
      pageSource.indexOf("const renderScannerScreen"),
    );

    expect(mobileCatalogBlock).toContain("{product.name}");
    expect(mobileCatalogBlock).toContain("data-pos-product-name");
    expect(mobileCatalogBlock).toContain("data-pos-product-stock");
    expect(mobileCatalogBlock).toContain("data-pos-product-price");
    expect(mobileCatalogBlock).toContain('t("sell.priceMissing")');
    expect(mobileCatalogBlock).not.toContain(
      'const productName = priceKgs === null ? t("sell.mobile.freePriceProduct") : product.name;',
    );
    expect(pageSource).toContain("const hasMobileNavigationRisk =");
    expect(pageSource).toContain("const requestMobileExit = useCallback");
    expect(pageSource).toContain('window.addEventListener("popstate", handlePopState)');
    expect(pageSource).toContain('window.addEventListener("beforeunload", handleBeforeUnload)');
    expect(pageSource).toContain("open={mobileExitConfirmationOpen}");
    expect(pageSource).toContain('title={t("sell.mobile.exitTitle")}');
    expect(pageSource).toContain("onClick={requestMobileExit}");
    expect(pageSource).toContain("{isPhoneScreen ? MobilePosView() : DesktopPosSaleView()}");
  });

  it("renders cashier products as readable rows with in-cart quantity controls", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");

    expect(pageSource).toContain("data-pos-product-name");
    expect(pageSource).toContain("cartQtyByProductId");
    expect(pageSource).toContain("onProductDecrement");
    expect(pageSource).toContain('addProductLabel={t("sell.addProduct")}');
    expect(pageSource).toContain("divide-y divide-border overflow-hidden rounded-md border");
    expect(pageSource).not.toContain(
      "grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4 2xl:grid-cols-5",
    );
  });

  it("validates POS payments after local cart sync and intentionally allows zero-total sales", async () => {
    const pageSource = await readSource("src/app/(app)/pos/sell/page.tsx");
    const routerSource = await readSource("src/server/trpc/routers/pos.ts");
    const serviceSource = await readSource("src/server/services/pos.ts");

    expect(pageSource).toContain("await waitForCartSync();");
    expect(pageSource).toContain("const completeSubmitInFlightRef = useRef(false);");
    expect(pageSource).toContain("completeSubmitInFlightRef.current ||");
    expect(pageSource).toContain("rejectEmptyCartSubmit();");
    expect(pageSource).toContain("const currentLines = getCurrentCartLines();");
    expect(pageSource).toContain("if (!currentLines.length)");
    expect(pageSource).toContain("const currentCartTotalKgs =");
    expect(pageSource).toContain("buildPosPaymentSubmitPayload({");
    expect(pageSource).toContain("cartTotalKgs: currentCartTotalKgs");
    expect(pageSource).toContain('paymentPayload.status === "paymentRequired"');
    expect(pageSource).toContain('paymentPayload.status === "paymentMismatch"');
    expect(pageSource).toContain("payments: paymentPayload.payments");
    expect(pageSource).toContain("clientState: {");
    expect(pageSource).toContain("visibleCartLineCount: currentLines.length");
    expect(pageSource).toContain("visibleCartTotalKgs: currentCartTotalKgs");
    expect(pageSource).toContain("paymentsRef.current");
    expect(pageSource).toContain("readOnly={payments.length === 1}");
    expect(pageSource).not.toContain("readOnly={isCompletedSaleEdit || payments.length === 1}");
    expect(pageSource).toContain("await flushAllPendingCartSync();");
    expect(pageSource).toContain("clearActiveDraftCache();");
    expect(pageSource).toContain("releaseUnresolvableLineSync");
    expect(pageSource).toContain("optimisticLineServerIdsRef");
    expect(routerSource).not.toContain("payments.length < 1");
    expect(serviceSource).toContain("normalizePayments(input.payments, { requirePayment: false })");
    expect(serviceSource.indexOf('throw new AppError("salesOrderEmpty"')).toBeLessThan(
      serviceSource.indexOf('throw new AppError("posPaymentTotalMismatch"'),
    );
    expect(serviceSource).toContain('errorCode: "posSaleUniqueConflict"');
    expect(serviceSource).toContain('throw new AppError("posSubmitAlreadyProcessed"');
    expect(serviceSource).toContain("orderTotalMinorUnits > 0 && !normalizedPayments.length");
    expect(serviceSource).toContain("paymentTotalMinorUnits !== orderTotalMinorUnits");
    expect(routerSource).toContain("posCheckoutClientStateSchema");
    expect(serviceSource).toContain(
      "visibleCartLineCount: input.clientState?.visibleCartLineCount",
    );
    expect(serviceSource).toContain("serverLineCount: sale.lines.length");
    expect(serviceSource).toContain("idempotencyKey: input.idempotencyKey");
    expect(serviceSource).toContain("backendStack");
  });

  it("keeps duplicate-record copy out of cashier-visible translations", async () => {
    const ruMessages = await readSource("messages/ru.json");

    expect(ruMessages).not.toContain("Запись с такими данными уже существует");
    expect(ruMessages).toContain("Добавьте товары в чек");
    expect(ruMessages).toContain("Текущий чек устарел");
    expect(ruMessages).toContain("Этот чек уже обрабатывается");
  });
});
