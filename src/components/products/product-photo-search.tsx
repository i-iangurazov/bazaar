"use client";
/* eslint-disable @next/next/no-img-element */

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { ArrowLeft, Camera, Check, Crop, ImageOff, ImagePlus, ScanLine, ScanText, X } from "lucide-react";
import { ViewIcon } from "@/components/icons";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { convertFromKgs, normalizeCurrencyCode } from "@/lib/currency";
import { formatCurrency, formatNumber } from "@/lib/i18nFormat";
import { prepareManagedProductImageForUpload } from "@/lib/productImageClientUpload";
import { productPhotoAccept } from "@/lib/productImageUpload";
import {
  productPhotoSearchMaxBytes, type ProductPhotoProgress, type ProductPhotoRegion, type ProductPhotoSearchResult,
} from "@/lib/productPhotoSearch";
import { cn } from "@/lib/utils";
import { ProductPhotoSearchTrigger } from "./product-photo-search-trigger";
import styles from "./product-photo-search.module.css";

const ProductPhotoRegionEditor = dynamic(
  () => import("./product-photo-region-editor").then((module) => module.ProductPhotoRegionEditor), { ssr: false },
);

type Props = {
  identityKey: string; storeId: string; stores: { id: string; name: string }[];
  disabled?: boolean; selectionMode?: "card" | "preview"; iconOnly?: boolean; iconOnMobile?: boolean;
  loadingStores?: boolean; storeError?: boolean; onRetryStores?: () => void; onSelectProduct?: (productId: string) => void;
  open?: boolean; onOpenChange?: (open: boolean) => void; returnFocusRef?: RefObject<HTMLElement | null>;
};

type View = { region: ProductPhotoRegion | null; automatic: boolean };
const automaticView: View = { region: null, automatic: true };
type Phase = "photo" | "catalog" | "search" | "text";

function Photo({ src, fallback, alt, className, onDimensions }: {
  src: string | null; fallback?: string | null; alt: string; className: string;
  onDimensions?: (size: { width: number; height: number }) => void;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const active = [src, fallback].find((url): url is string => !!url && !failed.includes(url));
  return active ? <img src={active} alt={alt} className={className} referrerPolicy="no-referrer" decoding="async"
    onError={() => setFailed((urls) => [...urls, active])}
    onLoad={(event) => onDimensions?.({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} /> :
    <div className={cn(className, "grid place-items-center bg-secondary")} role="img" aria-label={alt}>
      <ImageOff className="h-6 w-6 text-muted-foreground" aria-hidden />
    </div>;
}

async function requestJson<T>(url: string, init: RequestInit, signal: AbortSignal, timeoutMs = 25_000): Promise<T> {
  const request = new AbortController();
  const abort = () => request.abort();
  signal.addEventListener("abort", abort, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; request.abort(); }, timeoutMs);
  try {
    if (signal.aborted) request.abort();
    const response = await fetch(url, { ...init, cache: "no-store", signal: request.signal });
    const body = await response.json();
    if (!response.ok) throw new Error(body.message ?? "photoSearchUnavailable");
    return body as T;
  } catch (error) {
    if (timedOut) throw new Error("photoSearchTimeout");
    if (error instanceof SyntaxError) throw new Error("photoSearchUnavailable");
    throw error;
  } finally { clearTimeout(timeout); signal.removeEventListener("abort", abort); }
}

function pause(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 2000);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function ProductPhotoSearchButton(props: Props) {
  return <Workspace key={`${props.identityKey}:${props.storeId}`} {...props} />;
}

function Workspace({
  storeId, stores, disabled, selectionMode = "card", iconOnly, iconOnMobile,
  loadingStores, storeError, onRetryStores, onSelectProduct,
  open: controlledOpen, onOpenChange, returnFocusRef,
}: Props) {
  const t = useTranslations("productPhotoSearch");
  const common = useTranslations("common");
  const errors = useTranslations("errors");
  const locale = useLocale();
  const router = useRouter();
  const storeField = useId();
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const [selectedStore, setSelectedStore] = useState(storeId);
  const [file, setFile] = useState<File | null>(null);
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewDimensions, setPreviewDimensions] = useState<{ width: number; height: number } | null>(null);
  const [view, setView] = useState<View>(automaticView);
  const [editingRegion, setEditingRegion] = useState(false);
  const [unconfigured, setUnconfigured] = useState(false);
  const [reload, setReload] = useState(0);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [readLabel, setReadLabel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProductPhotoProgress | null>(null);
  const [searchResult, setResult] = useState<ProductPhotoSearchResult | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const statusController = useRef<AbortController | null>(null);
  const preparedFile = useRef<{ source: File; value: File } | null>(null);
  const lastSearchReadText = useRef(false);
  const currentStore = stores.find((store) => store.id === selectedStore) ?? (stores.length === 1 ? stores[0] : undefined);
  const scope = currentStore?.id ?? "";
  const result = scope && searchResult?.storeId === scope ? searchResult : null;
  const busy = phase !== null;
  const chosen = result?.items.find(({ id }) => id === selectedId);
  const shownRegion = view.region ?? result?.recognition?.region ?? null;
  const singleCandidate = result?.items.length === 1 && !chosen;
  const statusUrl = (id: string) => `/api/products/photo-search?storeId=${encodeURIComponent(id)}`;

  const cancel = () => {
    controller.current?.abort();
    controller.current = null;
    setPhase(null);
  };
  useEffect(() => () => {
    controller.current?.abort();
    statusController.current?.abort();
  }, []);
  useEffect(() => {
    setPreviewDimensions(null);
    if (!previewFile) { setPreview(null); return; }
    const url = URL.createObjectURL(previewFile);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [previewFile]);
  useEffect(() => {
    if (!open || !scope || file) return;
    const active = new AbortController();
    statusController.current = active;
    setUnconfigured(false);
    setError(null);
    void requestJson<{ configured: boolean }>(`/api/products/photo-search?storeId=${encodeURIComponent(scope)}&availability=1`, {}, active.signal)
      .then((body) => { if (!active.signal.aborted) setUnconfigured(!body.configured); })
      .catch(() => { if (!active.signal.aborted) setError("photoSearchUnavailable"); });
    return () => active.abort();
  }, [open, scope, file, reload]);

  function resetPhoto() {
    cancel();
    preparedFile.current = null;
    setFile(null);
    setPreviewFile(null);
    setResult(null);
    setSelectedId(null);
    setProgress(null);
    setError(null);
    setReadLabel(false);
    setView(automaticView);
    setEditingRegion(false);
  }

  function changeOpen(value: boolean) {
    if (!value) { resetPhoto(); statusController.current?.abort(); }
    if (controlledOpen === undefined) setLocalOpen(value);
    onOpenChange?.(value);
  }

  type Search = { input: File; store: string; regionView?: View; text?: boolean; retryImages?: boolean };
  async function search({ input, store, regionView = view, text = false, retryImages = false }: Search) {
    if (!store) return;
    cancel();
    statusController.current?.abort();
    const active = new AbortController();
    controller.current = active;
    const { signal } = active;
    lastSearchReadText.current = text;
    setPhase("photo");
    setError(null);
    setUnconfigured(false);
    setSelectedId(null);
    if (!text) setResult(null);
    try {
      let normalized = preparedFile.current?.source === input ? preparedFile.current.value : null;
      if (!normalized) {
        const converted = await prepareManagedProductImageForUpload({ file: input, maxImageBytes: productPhotoSearchMaxBytes,
          maxInputImageBytes: 32 * 1024 * 1024, serverConversionMaxBytes: productPhotoSearchMaxBytes });
        signal.throwIfAborted();
        if (!converted.ok) throw new Error(converted.code);
        normalized = converted.file;
        preparedFile.current = { source: input, value: normalized };
        setPreviewFile(normalized);
      }
      const form = new FormData();
      form.append("file", normalized);
      form.append("storeId", store);
      form.append("allowPartial", "1");
      form.append("includeSimilar", "1");
      form.append("readText", text ? "1" : "0");
      if (regionView.region) form.append("region", JSON.stringify(regionView.region));
      if (!regionView.automatic) form.append("autoRegion", "0");

      const prepareCatalog = async (retryFailed: boolean) => {
        setPhase("catalog");
        const initial = await requestJson<{ progress: ProductPhotoProgress }>("/api/products/photo-search/prepare", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ storeId: store, retryFailed }),
        }, signal);
        signal.throwIfAborted();
        let next = initial.progress;
        setProgress(next);
        for (let poll = 0; !next.ready && next.pending > 0 && poll < 3; poll += 1) {
          await pause(signal);
          const status = await requestJson<{ progress: ProductPhotoProgress }>(statusUrl(store), {}, signal);
          signal.throwIfAborted();
          next = status.progress;
          setProgress(next);
        }
        return next.ready > 0 || next.pending === 0;
      };

      if (retryImages && !await prepareCatalog(true)) return;
      let catalogRequested = retryImages;
      let busyRetries = 0;
      while (!signal.aborted) {
        setPhase(text ? "text" : "search");
        try {
          const body = await requestJson<ProductPhotoSearchResult>("/api/products/photo-search", { method: "POST", body: form }, signal, 56_000);
          signal.throwIfAborted();
          if (body.storeId !== store || !Array.isArray(body.items)) throw new Error("photoSearchUnavailable");
          if (!body.progress.ready && body.progress.pending > 0 && !catalogRequested) {
            catalogRequested = true;
            if (!await prepareCatalog(false)) return;
            continue;
          }
          setResult(body);
          setProgress(body.progress);
          setReadLabel(text);
          return;
        } catch (cause) {
          if (cause instanceof Error && cause.message === "photoSearchBusy" && busyRetries < 2) {
            busyRetries += 1;
            await pause(signal);
            continue;
          }
          if (cause instanceof Error && cause.message === "photoSearchPreparing" && !catalogRequested) {
            catalogRequested = true;
            if (!await prepareCatalog(false)) return;
            continue;
          }
          throw cause;
        }
      }
    } catch (cause) {
      if (!signal.aborted) {
        if (cause instanceof Error && cause.message === "photoSearchNotConfigured") setUnconfigured(true);
        else setError(cause instanceof Error ? cause.message : "photoSearchUnavailable");
      }
    } finally {
      if (!signal.aborted) { controller.current = null; setPhase(null); }
    }
  }

  function chooseFile(value?: File) {
    if (!value) return;
    resetPhoto();
    setFile(value);
    setPreviewFile(value);
    if (scope) void search({ input: value, store: scope, regionView: automaticView });
  }

  const searchAgain = (options: Pick<Search, "regionView" | "text" | "retryImages"> = {}) => {
    if (file && scope) void search({ input: file, store: scope, ...options });
  };
  const changeView = (next: View) => {
    setView(next);
    setEditingRegion(false);
    searchAgain({ regionView: next });
  };

  const errorText = error ? errors.has(error) ? errors(error) : errors("genericMessage") : null;
  const stageText = phase === "photo" ? t("readingPhoto") : phase === "text" ? t("readingLabel") :
    phase === "catalog" && progress?.pending ? t("preparing", { ready: progress.ready, total: progress.total }) : t("searching");
  const waiting = !busy && !result && !!progress?.pending && !progress.ready && !error;

  return <>
    {controlledOpen === undefined ? (
      <ProductPhotoSearchTrigger
        open={open}
        onOpen={() => changeOpen(true)}
        disabled={disabled || (!stores.length && !loadingStores && !storeError)}
        iconOnly={iconOnly}
        iconOnMobile={iconOnMobile}
      />
    ) : null}
    <Modal open={open} onOpenChange={changeOpen} title={t("open")} bodyClassName="p-0 sm:p-0"
      returnFocusRef={returnFocusRef}
      headerClassName="items-center max-sm:pt-[max(1rem,env(safe-area-inset-top))]"
      className={cn(
        "max-sm:h-dvh max-sm:max-h-dvh max-sm:rounded-none max-sm:border-0 sm:rounded-2xl sm:data-[state=open]:-translate-y-1/2 sm:data-[state=closed]:-translate-y-1/2",
        file && !chosen && !editingRegion ? "sm:max-w-5xl" : "sm:max-w-xl",
      )}
      animated mobileSheet>
      {editingRegion && preview && previewDimensions ? <ProductPhotoRegionEditor image={preview} dimensions={previewDimensions} initial={shownRegion}
        onCancel={() => setEditingRegion(false)} onApply={(region) => changeView({ region, automatic: true })} /> :
      <div className={cn("grid pb-[env(safe-area-inset-bottom)]", file && !chosen && "md:grid-cols-[280px_minmax(0,1fr)]")}>
        {!chosen ? <section className={cn("min-w-0 space-y-3 p-4 sm:p-5", file ? "border-b bg-muted/40 md:border-b-0 md:border-r" : "mx-auto w-full max-w-lg sm:py-8")}
          aria-label={t("queryPhoto")}>
          {stores.length > 1 || !scope ? <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3">
            <label htmlFor={storeField} className="text-sm font-medium">{common("store")}</label>
            <Select value={scope} onValueChange={(id) => {
              setSelectedStore(id);
              setProgress(null);
              setUnconfigured(false);
              if (file) void search({ input: file, store: id });
            }}>
              <SelectTrigger id={storeField} className="min-w-0 bg-card"><SelectValue placeholder={common("selectStore")} /></SelectTrigger>
              <SelectContent>{stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}</SelectContent>
            </Select>
          </div> : <p className="text-sm font-medium">{currentStore?.name}</p>}
          {loadingStores ? <p className="flex items-center gap-2 text-sm" role="status"><Spinner className="h-4 w-4" />{common("loading")}</p> : null}
          {storeError ? <Alert variant="destructive" role="alert"><p>{errors("genericMessage")}</p>
            <Button type="button" variant="secondary" className="mt-2" onClick={onRetryStores}>{common("tryAgain")}</Button>
          </Alert> : null}

          <input hidden ref={camera} type="file" accept={productPhotoAccept} capture="environment" aria-label={t("camera")}
            disabled={!scope} onChange={(event) => { chooseFile(event.target.files?.[0]); event.target.value = ""; }} />
          <input hidden ref={upload} type="file" accept={productPhotoAccept} aria-label={t("upload")}
            disabled={!scope} onChange={(event) => { chooseFile(event.target.files?.[0]); event.target.value = ""; }} />
          {file ? <>
            <div className="relative grid h-40 place-items-center overflow-hidden rounded-xl border bg-card px-3 py-2 sm:h-48">
              {shownRegion && previewDimensions && preview ? <svg className="h-full w-full" viewBox={`0 0 ${previewDimensions.width} ${previewDimensions.height}`} role="img" aria-label={t("preview")}>
                <image href={preview} width={previewDimensions.width} height={previewDimensions.height} />
                <rect x={shownRegion.x * previewDimensions.width} y={shownRegion.y * previewDimensions.height}
                  width={shownRegion.width * previewDimensions.width} height={shownRegion.height * previewDimensions.height}
                  fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" className="text-primary" />
              </svg> : <Photo key={preview} src={preview} alt={t("preview")} className="h-full max-h-full w-full min-h-0 object-contain" onDimensions={setPreviewDimensions} />}
              {busy && phase === "search" ? <div className={styles.scan} aria-hidden /> : null}
              <Button type="button" variant="secondary" size="icon" className="absolute right-2 top-2 h-10 w-10 bg-card shadow-sm"
                aria-label={t("remove")} title={t("remove")} onClick={resetPhoto}><X className="h-4 w-4" aria-hidden /></Button>
            </div>
            <p title={file.name} className="truncate text-sm text-muted-foreground">{file.name}</p>
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal px-2" disabled={!previewDimensions}
                title={!previewDimensions ? t("cropNeedsPreview") : undefined} onClick={() => { cancel(); setEditingRegion(true); }}>
                <Crop className="h-4 w-4" aria-hidden />{t("editRegion")}
              </Button>
              <Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal px-2" disabled={!scope} onClick={() => upload.current?.click()}>
                <ImagePlus className="h-4 w-4" aria-hidden />{t("replacePhoto")}
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <Button type="button" variant="ghost" className="h-auto min-h-9 px-0 text-sm" onClick={() => camera.current?.click()} disabled={!scope}>{t("camera")}</Button>
              <Button type="button" variant="ghost" className="h-auto min-h-9 px-0 text-sm"
                onClick={() => changeView({ region: null, automatic: !view.automatic })}>
                {view.automatic ? t("wholePhoto") : t("automaticRegion")}
              </Button>
            </div>
          </> : <div className="space-y-4 rounded-2xl border border-primary/20 bg-primary/5 p-4 sm:p-6">
            <div className="flex items-center gap-4">
              <span className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
                <ScanLine className="h-7 w-7" aria-hidden />
              </span>
              <div><h2 className="text-lg font-semibold">{t("choosePhoto")}</h2>
                <p className="text-sm leading-5 text-muted-foreground">{t("oneProduct")}</p></div>
            </div>
            <div className="grid gap-2 min-[380px]:grid-cols-2">
              <Button type="button" className="min-h-11" disabled={!scope || unconfigured} onClick={() => camera.current?.click()}>
                <Camera className="h-4 w-4" aria-hidden />{t("camera")}
              </Button>
              <Button type="button" variant="outline" className="min-h-11 bg-card" disabled={!scope || unconfigured}
                onClick={() => upload.current?.click()}><ImagePlus className="h-4 w-4" aria-hidden />{t("upload")}</Button>
            </div>
          </div>}
        </section> : null}

        {file || unconfigured || errorText ? <section className={cn("min-w-0 space-y-4 p-4 sm:p-5", !file && "mx-auto w-full max-w-lg")}
          aria-label={t("results")} aria-busy={busy}>
          {file ? <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold tracking-tight">{chosen ? t("selected") : t("results")}</h2>
            {chosen ? <Button type="button" variant="secondary" size="sm" onClick={() => setSelectedId(null)}>
              <ArrowLeft className="h-4 w-4" aria-hidden />{t("backToResults")}
            </Button> : result?.items.length ? <span className="rounded-full bg-secondary px-3 py-1 text-sm tabular-nums">{result.items.length}</span> : null}
          </div> : null}
          {unconfigured || errorText ? <Alert variant={errorText ? "destructive" : "warning"} role="alert">
            <p>{errorText ?? t("notConnected")}</p>
            <Button type="button" variant="secondary" className="mt-2" onClick={() => {
              if (file) searchAgain({ text: lastSearchReadText.current, retryImages: error === "photoSearchImagesFailed" });
              else setReload((value) => value + 1);
            }}>{common("tryAgain")}</Button>
          </Alert> : null}
          {busy ? <>
            <div className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-3" role="status">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-sm font-medium">
                  <Spinner className="h-4 w-4 shrink-0 motion-reduce:animate-none" />{stageText}
                </span>
                <Button type="button" variant="ghost" size="sm" onClick={cancel}>{common("cancel")}</Button>
              </div>
              {phase === "catalog" && progress && progress.total > 0 && progress.pending > 0 ?
                <progress className="h-1.5 w-full accent-primary" aria-label={t("catalogProgress")}
                  value={progress.ready + progress.failed} max={progress.total} /> : null}
            </div>
            {!result ? <div className="grid grid-cols-2 gap-3 lg:grid-cols-3" aria-hidden>
              {[0, 1, 2, 3].map((index) => <div key={index} className="space-y-3">
                <Skeleton className="aspect-square rounded-xl motion-reduce:animate-none" />
                <Skeleton className="h-4 w-3/4 motion-reduce:animate-none" /></div>)}
            </div> : null}
          </> : null}
          {waiting ? <Alert variant="warning">
            <p>{t("preparing", { ready: progress.ready, total: progress.total })}</p>
            <Button type="button" variant="secondary" className="mt-2" onClick={() => searchAgain()}>{common("tryAgain")}</Button>
          </Alert> : null}
          {result ? <div className={cn("space-y-3", styles.enter)}>
            {!chosen && result.weakSimilarity ? <p className="text-sm text-muted-foreground">{t("weakSimilarity")}</p> : null}
            {!chosen && result.partial ? <Alert variant="warning">
              <p>{t("partial", { ready: result.progress.ready, total: result.progress.total, failed: result.progress.failed })}</p>
              {result.progress.failed > 0 ? <Button type="button" variant="secondary" className="mt-2" disabled={busy}
                onClick={() => searchAgain({ retryImages: true })}>{t("retryImages")}</Button> : null}
            </Alert> : null}
            {!chosen && readLabel && result.recognition ? <Alert>
              <p>{t(`label_${result.recognition.labelStatus}`)}</p>
              {result.recognition.text ? <p className="mt-1 break-words text-sm font-medium">{t("readLabel", { text: result.recognition.text })}</p> : null}
              {result.items.some((item) => item.matchSource === "text") ? <p className="mt-1 text-sm">{t("textOnlyHelp")}</p> : null}
            </Alert> : null}
            {result.items.length ? <TooltipProvider>
              <ul className={cn("grid gap-3", chosen ? "mx-auto max-w-sm" : singleCandidate ? "max-w-lg" : "grid-cols-2 lg:grid-cols-3")}>
                {(chosen ? [chosen] : result.items).map((item) => <li key={item.id} className={cn(
                  "min-w-0 overflow-hidden rounded-xl border bg-card",
                  singleCandidate ? "grid grid-cols-[minmax(6rem,36%)_minmax(0,1fr)]" : "flex flex-col",
                )}>
                  <div className={cn("relative aspect-square overflow-hidden bg-muted/40", singleCandidate ? "border-r" : "border-b")}>
                    <Photo src={(chosen ? item.previewImageUrl : item.thumbnailUrl) ?? item.imageUrl} fallback={item.imageUrl}
                      alt={item.name} className="absolute inset-0 h-full w-full object-contain p-2" />
                  </div>
                  <div className="flex flex-1 flex-col gap-2 p-3">
                    <p className="break-words text-sm font-semibold leading-5">{item.name}</p>
                    {item.sku ? <p className="break-all text-xs text-muted-foreground">{item.sku}</p> : null}
                    {item.labelMatched ? <p className="flex items-center gap-1 text-xs font-medium text-primary">
                      <Check className="h-3 w-3 shrink-0" aria-hidden />{t(item.matchSource === "text" ? "textOnlyBadge" : "labelBadge")}
                    </p> : null}
                    <div className="mt-auto flex items-end justify-between gap-1">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-semibold">{item.priceKgs === null ? t("noPrice") : formatCurrency(convertFromKgs(item.priceKgs, result.currencyRateKgsPerUnit, normalizeCurrencyCode(result.currencyCode)), locale, normalizeCurrencyCode(result.currencyCode))}</p>
                        <p className="text-xs text-muted-foreground">{t("onHand", { count: formatNumber(item.onHand, locale) })}</p>
                      </div>
                      {!chosen ? <Tooltip><TooltipTrigger asChild>
                        <Button type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0"
                          aria-label={t("choose", { name: item.name })} onClick={() => {
                            if (onSelectProduct) { changeOpen(false); onSelectProduct(item.id); return; }
                            if (selectionMode === "preview") { setSelectedId(item.id); return; }
                            const returnTo = window.location.pathname + window.location.search;
                            changeOpen(false);
                            router.push(`/products/${encodeURIComponent(item.id)}?${new URLSearchParams({ storeId: scope, returnTo })}`);
                          }}><ViewIcon aria-hidden className="h-4 w-4" /></Button>
                      </TooltipTrigger><TooltipContent>{t("choose", { name: item.name })}</TooltipContent></Tooltip> : null}
                    </div>
                  </div>
                </li>)}
              </ul>
            </TooltipProvider> : !busy ? <div className="flex min-h-36 flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-5 text-center" role="status">
              <ImageOff className="h-6 w-6 text-muted-foreground" aria-hidden />
              <p className="font-medium">{result.progress.total ? t("noMatchesTitle") : t("noPhotosTitle")}</p>
              <p className="text-sm leading-5 text-muted-foreground">{result.progress.total ? t("empty") : t("noPhotos")}</p>
            </div> : null}
            {!chosen && result.progress.ready > 0 ? <Button type="button" variant="outline" disabled={busy} onClick={() => searchAgain({ text: true })}>
              <ScanText className="h-4 w-4" aria-hidden />{t("refineByLabel")}
            </Button> : null}
          </div> : null}
          {file && !busy && !result && !errorText && !unconfigured && !waiting ?
            <Button type="button" disabled={!scope} onClick={() => searchAgain()}>{t("search")}</Button> : null}
        </section> : null}
      </div>}
    </Modal>
  </>;
}
