"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { DownloadIcon, PrintIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { downloadPdfBlob, fetchPdfBlob, printPdfBlob } from "@/lib/pdfClient";
import { isNativeApp } from "@/lib/native/platform";

type ReturnReceiptActionsProps = {
  saleId: string;
  returnId: string;
  number: string;
  iconOnly?: boolean;
};

export function ReturnReceiptActions({
  saleId,
  returnId,
  number,
  iconOnly = true,
}: ReturnReceiptActionsProps) {
  const t = useTranslations("pos");
  const { toast } = useToast();
  const [action, setAction] = useState<"print" | "download" | null>(null);

  async function handlePdf(mode: "print" | "download") {
    if (action) return;
    setAction(mode);
    let printWindow: Window | null = null;
    try {
      // Reserve the browser window before the PDF request loses user activation.
      if (mode === "print" && !isNativeApp()) {
        printWindow = window.open("", "_blank");
      }
      const params = new URLSearchParams({
        returnId,
        kind: "precheck",
        action: mode === "print" ? "reprint" : "download",
      });
      const blob = await fetchPdfBlob({
        url: `/api/pos/receipts/${encodeURIComponent(saleId)}/pdf?${params}`,
      });
      if (mode === "print") {
        const result = await printPdfBlob(blob, printWindow);
        if (
          !result.autoPrintAttempted &&
          result.nativeShareStatus !== "cancelled" &&
          result.nativeShareStatus !== "discarded"
        ) {
          toast({ variant: "info", description: t("sell.receiptPrintFallback") });
        }
      } else {
        downloadPdfBlob(blob, `pos-return-${number}.pdf`);
      }
    } catch {
      printWindow?.close();
      toast({ variant: "error", description: t("history.receiptPdfFailed") });
    } finally {
      setAction(null);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant={iconOnly ? "ghost" : "outline"}
        size={iconOnly ? "icon" : "default"}
        aria-label={t("history.downloadReturnReceipt")}
        title={t("history.downloadReturnReceipt")}
        disabled={Boolean(action)}
        onClick={() => void handlePdf("download")}
      >
        {action === "download" ? (
          <Spinner className="h-4 w-4" />
        ) : (
          <DownloadIcon className="h-4 w-4" aria-hidden />
        )}
        {iconOnly ? null : t("history.downloadReturnReceipt")}
      </Button>
      <Button
        type="button"
        variant={iconOnly ? "ghost" : "primary"}
        size={iconOnly ? "icon" : "default"}
        aria-label={t("history.printReturnReceipt")}
        title={t("history.printReturnReceipt")}
        disabled={Boolean(action)}
        onClick={() => void handlePdf("print")}
      >
        {action === "print" ? (
          <Spinner className="h-4 w-4" />
        ) : (
          <PrintIcon className="h-4 w-4" aria-hidden />
        )}
        {iconOnly ? null : t("history.printReturnReceipt")}
      </Button>
    </>
  );
}

export type CompletedReturnReceipt = {
  saleId: string;
  returnId: string;
  number: string;
  amount: string;
  manualRefundRequired: boolean;
  refundRequestId?: string;
};

export function CompletedReturnReceiptDialog({
  receipt,
  onClose,
}: {
  receipt: CompletedReturnReceipt | null;
  onClose: () => void;
}) {
  const t = useTranslations("pos");
  return (
    <Modal
      open={Boolean(receipt)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("history.returnSuccess")}
      subtitle={receipt?.number}
    >
      {receipt ? (
        <>
          <p className="text-lg font-semibold text-foreground">{receipt.amount}</p>
          {receipt.manualRefundRequired ? (
            <p className="mt-2 text-sm text-warning">
              {t("history.manualRefundRequired", { requestId: receipt.refundRequestId ?? "-" })}
            </p>
          ) : null}
          <ModalFooter>
            <ReturnReceiptActions
              saleId={receipt.saleId}
              returnId={receipt.returnId}
              number={receipt.number}
              iconOnly={false}
            />
          </ModalFooter>
        </>
      ) : null}
    </Modal>
  );
}
