"use client";
import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { MMarketCsvError } from "@/lib/mMarketCsv";
import { downloadTableFile } from "@/lib/fileExport";
import { formatDateTime } from "@/lib/i18nFormat";
import {
  MMARKET_SELLER_MAX_BYTES,
  MMARKET_SELLER_MAX_AGE_MS,
  parseMMarketSellerCsv,
  type MMarketSellerSnapshot,
} from "@/lib/mMarketSeller";

export function SellerStatement({
  onCompare,
  busy,
  allowEmpty,
}: {
  onCompare: (snapshot: MMarketSellerSnapshot) => void;
  busy: boolean;
  allowEmpty: boolean;
}) {
  const t = useTranslations("mMarketDrafts.seller");
  const locale = useLocale();
  const picker = useRef<HTMLInputElement>(null);
  const [statement, setStatement] = useState<MMarketSellerSnapshot>();
  const [checked, setChecked] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<"badFile" | "stale" | "downloadError">();
  const [fileIssue, setFileIssue] = useState<MMarketCsvError>();
  const [empty, setEmpty] = useState(false);
  const disabled = busy || reading;
  const read = async (file: File) => {
    setChecked(false);
    setReading(true);
    setFileIssue(undefined);
    setStatement(undefined);
    setError(undefined);
    try {
      if (file.size > MMARKET_SELLER_MAX_BYTES) throw Error();
      const rows = parseMMarketSellerCsv(await file.text());
      const age = Date.now() - file.lastModified;
      if (age < 0 || age > MMARKET_SELLER_MAX_AGE_MS) {
        setError("stale");
        return;
      }
      setStatement({ rows, complete: true, capturedAt: new Date(file.lastModified).toISOString() });
    } catch (e) {
      if (e instanceof MMarketCsvError) setFileIssue(e);
      setError("badFile");
    } finally {
      setReading(false);
    }
  };
  const compare = () => {
    if (!checked || disabled) return;
    if (empty && allowEmpty)
      onCompare({ complete: true, rows: [], capturedAt: new Date().toISOString() });
    else if (statement) {
      if (Date.now() - Date.parse(statement.capturedAt) > MMARKET_SELLER_MAX_AGE_MS) {
        setError("stale");
        setChecked(false);
        setStatement(undefined);
        return;
      }
      onCompare(statement);
    }
  };
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <p className="font-medium">{t("title")}</p>
        {!empty ? <p className="text-sm text-muted-foreground">{t("fileHint")}</p> : null}
      </div>
      {!empty ? (
        <div className="flex flex-wrap gap-2">
          <Input
            className="hidden"
            ref={picker}
            type="file"
            aria-label={t("file")}
            accept=".csv,.tsv,text/csv,text/tab-separated-values"
            disabled={disabled}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void read(file);
            }}
          />
          <Button
            type="button"
            variant="secondary"
            disabled={disabled}
            onClick={() => picker.current?.click()}
          >
            {reading ? <Spinner /> : null}
            {statement ? t("replace") : t("file")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() =>
              void downloadTableFile({
                format: "csv",
                fileNameBase: "m-market-stock",
                header: ["sku", "branch_id", "quantity", "price"],
                rows: [],
              }).catch(() => setError("downloadError"))
            }
          >
            {t("sample")}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error === "badFile" && fileIssue && fileIssue.code !== "format"
            ? t(fileIssue.code, { row: fileIssue.dataRow ?? 0 })
            : t(error)}
        </p>
      ) : null}
      {statement ? (
        <p className="text-sm tabular-nums">
          {t("loaded", {
            count: statement.rows.length,
            date: formatDateTime(statement.capturedAt, locale),
          })}
        </p>
      ) : null}
      {allowEmpty && !statement ? (
        <label className="flex cursor-pointer items-start gap-2 py-1">
          <Checkbox
            disabled={disabled}
            checked={empty}
            onCheckedChange={(v) => {
              setEmpty(v === true);
              setChecked(false);
              setError(undefined);
            }}
          />
          {t("first")}
        </label>
      ) : null}
      {statement || (empty && allowEmpty) ? (
        <>
          <label className="flex cursor-pointer items-start gap-2 py-1">
            <Checkbox
              checked={checked}
              disabled={disabled}
              onCheckedChange={(v) => setChecked(v === true)}
            />
            {empty ? t("confirmEmpty") : t("confirmFile")}
          </label>
          <Button type="button" disabled={!checked || disabled} onClick={compare}>
            {busy ? <Spinner /> : null}
            {t("compare")}
          </Button>
        </>
      ) : null}
    </div>
  );
}
