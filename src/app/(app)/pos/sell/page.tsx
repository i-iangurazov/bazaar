"use client";

import { SalesDocumentActions } from "@/components/sales-document-actions";
import { parseQuantity, isValidQuantity, roundQuantity } from "@/lib/quantity";
import { PosTransferDialog } from "@/components/pos/transfer-dialog";

import { posShiftCloseHref } from "@/lib/posShiftClose";

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import Link from "next/link";
import { CustomerOrderStatus, PosPaymentMethod } from "@prisma/client";
import {
  CalendarIcon as CalendarBlank,
  ChatIcon as ChatCircle,
  ClipboardIcon as ClipboardText,
  CoinsIcon as Coins,
  HashIcon as Hash,
  StoresIcon as Storefront,
  UserIcon as UserGlyph,
} from "@/components/icons";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { useEffectivePermissions } from "@/lib/useEffectivePermissions";
import { useLocale, useTranslations } from "next-intl";

import {
  BackIcon,
  AddIcon,
  ChevronDownIcon,
  CloseIcon,
  DeleteIcon,
  DownloadIcon,
  EmptyIcon,
  EditIcon,
  PrintIcon,
  SearchIcon,
  SalesOrdersIcon,
  StoresIcon,
  TagIcon,
  TransferIcon,
  ViewIcon,
  BarcodeIcon,
} from "@/components/icons";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { SearchInput } from "@/components/search-input";
import { ScanInput } from "@/components/ScanInput";
import { ProductPhotoSearchButton } from "@/components/products/product-photo-search";
import { MobileSaleProperty } from "@/components/pos/mobile-sale-property";
import { PosPaymentMethodControl } from "@/components/pos/payment-method-control";
import { PosReturnQuantityInput } from "@/components/pos/return-quantity-input";
import { CompletedReturnReceiptDialog, ReturnReceiptActions, type CompletedReturnReceipt } from "@/components/pos/return-receipt-actions";
import { QueryErrorState } from "@/components/query-error-state";
import { PosProductPhotoButton, PosProductPhotoDialog, type PosProductPhoto } from "@/components/pos/product-photo-dialog";
import { LoyaltyDialog } from "@/components/pos/loyalty-dialog";
import { LoyaltyButton, CompletedLoyaltySummary } from "@/components/pos/loyalty-panel";
import { ContextualHelpButton } from "@/components/help/ContextualHelpButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import {
  isValidOptionalCustomerAddress,
  isValidOptionalCustomerPhone,
} from "@/lib/customerContact";
import {
  currencySourceWithFallback,
  displayMoneyFromKgs,
  displayMoneyToKgs,
  formatKgsMoney,
  resolveCurrency,
} from "@/lib/currencyDisplay";
import { formatDateTime, formatNumber } from "@/lib/i18nFormat";
import { isPosSaleChannelEnabled } from "@/lib/featureFlags";
import {
  resolveMobilePosCompletionAttempt,
  type MobilePosCompletionAttempt,
} from "@/lib/mobilePosState";
import { parseMoneyInput } from "@/lib/moneyInput";
import { hasMobilePosNavigationRisk } from "@/lib/mobilePosNavigationGuard";
import { nativeHaptics } from "@/lib/native/haptics";
import { getQzTrayBinding, printPdfBlobViaQzTray, qzTrayErrorMessageKey } from "@/lib/qzTrayPrint";
import { downloadPdfBlob, fetchPdfBlob, printPdfBlob } from "@/lib/pdfClient";
import {
  addPosPaymentDraftRow,
  posCheckoutPaymentMethod,
  createDefaultPosPaymentDraft,
  removePosPaymentDraftRow,
  type PosPaymentAutoFillState,
  type PosPaymentDraft,
  reconcilePosPaymentDraftsForSaleTotal,
} from "@/lib/posPaymentDrafts";
import {
  buildPosPaymentSubmitPayload,
  calculatePosReceiptDiscount,
  type PosReceiptDiscountMode,
  calculatePosCartSubtotalKgs as calculateCartSubtotalKgs,
  recalculatePosCartLine as recalculateCartLine,
  roundPosMoney as roundMoney,
  type PosCartLinePatch,
} from "@/lib/posSaleMath";
import { canDirectlyAddPosBaseProduct, posCartVariantKey } from "@/lib/posProductSelection";
import { normalizeScanValue } from "@/lib/scanning/normalize";
import { usePosSaleChannel } from "@/lib/usePosSaleChannel";
import { SaleChannelControl } from "@/components/pos/sale-channel-control";
import { useSse } from "@/lib/useSse";
import {
  resolveScanResult,
  shouldSubmitFromKey,
  type ScanResolvedResult,
} from "@/lib/scanning/scanRouter";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { businessDateKey, businessDateOnlyEndUtc, businessDateOnlyToUtc } from "@/lib/timezone";
import { usePosRegisterSelection } from "@/lib/usePosRegisterSelection";
import { cn } from "@/lib/utils";
const keyboardScanResetMs = 300;
const keyboardScanMaxLength = 128;
const catalogPageSize = 40;

const isEditableElement = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  if (target.closest("[contenteditable='true']")) {
    return true;
  }
  const tagName = target.tagName;
  return tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT";
};

const createIdempotencyKey = () => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `pos-${Date.now()}-${Math.random().toString(16).slice(2)}`;
};

const hasTouchKeyboard = () => {
  if (typeof window === "undefined") {
    return false;
  }
  return (
    (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches) ||
    (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0)
  );
};

type PosCustomerSelection = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  address?: string | null;
};

type CustomerCreatePanelProps = {
  name: string;
  email: string;
  phone: string;
  address: string;
  namePlaceholder: string;
  emailPlaceholder: string;
  phonePlaceholder: string;
  addressPlaceholder: string;
  submitLabel: string;
  isLoading: boolean;
  disabled: boolean;
  onNameChange: (value: string) => void;
  onEmailChange: (value: string) => void;
  onPhoneChange: (value: string) => void;
  onAddressChange: (value: string) => void;
  onSubmit: () => void;
};

const CustomerCreatePanel = ({
  name,
  email,
  phone,
  address,
  namePlaceholder,
  emailPlaceholder,
  phonePlaceholder,
  addressPlaceholder,
  submitLabel,
  isLoading,
  disabled,
  onNameChange,
  onEmailChange,
  onPhoneChange,
  onAddressChange,
  onSubmit,
}: CustomerCreatePanelProps) => (
  <div className="space-y-2 border-t border-border px-3 py-3">
    <Input
      value={name}
      onChange={(event) => onNameChange(event.target.value)}
      placeholder={namePlaceholder}
      autoComplete="name"
    />
    <Input
      value={email}
      onChange={(event) => onEmailChange(event.target.value)}
      placeholder={emailPlaceholder}
      autoComplete="email"
      inputMode="email"
    />
    <Input
      value={phone}
      onChange={(event) => onPhoneChange(event.target.value)}
      placeholder={phonePlaceholder}
      autoComplete="tel"
    />
    <Textarea
      value={address}
      onChange={(event) => onAddressChange(event.target.value)}
      placeholder={addressPlaceholder}
      autoComplete="street-address"
      className="min-h-20"
    />
    <Button
      type="button"
      className="h-10 w-full justify-start"
      onClick={onSubmit}
      disabled={disabled}
    >
      {isLoading ? <Spinner className="h-4 w-4" /> : <AddIcon className="h-4 w-4" aria-hidden />}
      {submitLabel}
    </Button>
  </div>
);

type PosQuantityUnit = { code: string; labelRu: string; labelKg: string; quantityPrecision: number };
const cartQuantityStep = (line: PosCartLine) => line.product.baseUnit?.quantityPrecision === 3 ? 0.1 : 1;
const minimumCartQuantity = (line: PosCartLine) => line.product.baseUnit?.quantityPrecision === 3 ? 0.001 : 1;

type PosCartProduct = {
  baseUnit?: PosQuantityUnit;
  variantCount?: number;
  inventorySnapshots?: Array<{ storeId?: string; variantId?: string | null; onHand: number }>;
  variantId?: string | null;
  variantName?: string | null;
  id: string;
  sku?: string | null;
  name: string;
  isBundle?: boolean;
  basePriceKgs?: number | null;
  effectivePriceKgs?: number | null;
  photoUrl?: string | null;
  primaryImage?: string | null;
  images?: Array<{ url: string }>;
  complianceFlags?: {
    requiresMarking: boolean;
    markingType?: string | null;
  } | null;
};

type PosCatalogProduct = PosCartProduct & {
  onHandQty?: number | null;
  barcodes?: Array<{ value: string }>;
};

type PosCartLine = {
  id: string;
  serverLineId?: string;
  productId?: string;
  variantId?: string | null;
  variantKey?: string | null;
  variant?: { name: string | null } | null;
  qty: number;
  unitPriceKgs: number;
  manualPrice?: boolean;
  lineTotalKgs: number;
  unitCostKgs?: number | null;
  lineCostTotalKgs?: number | null;
  markingCodes: string[];
  product: {
    baseUnit?: PosQuantityUnit;
    id: string;
    sku?: string | null;
    name: string;
    primaryImage?: string | null;
    isBundle?: boolean;
    complianceFlags?: {
      requiresMarking: boolean;
      markingType?: string | null;
    } | null;
  };
};

type LineInputDraft = {
  price?: string;
  qty?: string;
};

type PendingLinePatch = PosCartLinePatch;

const optimisticLinePrefix = "optimistic:";

const isOptimisticLineId = (lineId: string) => lineId.startsWith(optimisticLinePrefix);

const optimisticLineIdForProduct = (productId: string, variantKey = "BASE") =>
  `${optimisticLinePrefix}${productId}:${variantKey}`;

const getCartLineProductId = (line: PosCartLine) => line.productId ?? line.product.id;

const findCartLineForProduct = (lines: PosCartLine[], productId: string, variantKey = "BASE") =>
  lines.find(
    (line) =>
      getCartLineProductId(line) === productId && posCartVariantKey(line) === variantKey,
  );

const parseDraftNumber = parseMoneyInput;

const buildOptimisticLine = (product: PosCartProduct): PosCartLine => {
  const unitPriceKgs = product.effectivePriceKgs ?? product.basePriceKgs ?? 0;
  const primaryImage = product.primaryImage ?? product.images?.[0]?.url ?? product.photoUrl ?? null;

  return {
    id: optimisticLineIdForProduct(product.id, product.variantId ?? "BASE"),
    productId: product.id,
    variantId: product.variantId ?? null,
    variantKey: product.variantId ?? "BASE",
    variant: product.variantId ? { name: product.variantName ?? null } : null,
    qty: 1,
    unitPriceKgs,
    lineTotalKgs: roundMoney(unitPriceKgs),
    unitCostKgs: null,
    lineCostTotalKgs: null,
    markingCodes: [],
    product: {
      id: product.id,
      sku: product.sku ?? "",
      name: product.name,
      baseUnit: product.baseUnit,
      primaryImage,
      isBundle: Boolean(product.isBundle),
      complianceFlags: product.complianceFlags ?? null,
    },
  };
};

type ProductStockMeta = {
  label: string;
  className: string;
};

type PosProductButtonProps = {
  product: PosCatalogProduct;
  variant: "desktop" | "mobile";
  disabled: boolean;
  cartQty: number;
  addProductLabel: string;
  decreaseQtyLabel: string;
  increaseQtyLabel: string;
  priceMissingLabel: string;
  formatSaleMoney: (amountKgs: number) => string;
  stockMeta: (stockQty: number | null, unit?: PosQuantityUnit | null) => ProductStockMeta;
  onProductClick: (product: PosCatalogProduct) => void;
  onChooseVariant: (product: PosCatalogProduct) => void;
  chooseVariantLabel: string;
  onProductDecrement: (product: PosCatalogProduct) => void;
  onPhotoPreview: (photo: PosProductPhoto) => void;
};

const PosProductButton = memo(function PosProductButton({
  product,
  variant,
  disabled,
  cartQty,
  addProductLabel,
  decreaseQtyLabel,
  increaseQtyLabel,
  priceMissingLabel,
  formatSaleMoney,
  stockMeta,
  onProductClick,
  onChooseVariant,
  chooseVariantLabel,
  onProductDecrement,
  onPhotoPreview,
}: PosProductButtonProps) {
  const priceKgs = product.effectivePriceKgs ?? product.basePriceKgs ?? null;
  const stockQty = product.onHandQty ?? null;
  const primaryImage = product.images?.[0]?.url ?? product.primaryImage ?? product.photoUrl;
  const stock = stockMeta(stockQty, product.baseUnit);
  const priceMissing = priceKgs === null;

  const activateProduct = () => {
    if (disabled) {
      return;
    }
    onProductClick(product);
  };

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      data-testid="pos-product-button"
      data-product-id={product.id}
      onClick={activateProduct}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activateProduct();
        }
      }}
      className={`group grid w-full cursor-pointer items-center gap-3 bg-card text-left transition hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-60 dark:hover:bg-accent/40 ${
        variant === "mobile"
          ? "min-h-[72px] grid-cols-[56px_minmax(0,1fr)_auto] rounded-md border border-border p-2"
          : "min-h-[72px] grid-cols-[56px_minmax(0,1fr)_116px] px-3 py-2"
      }`}
    >
      {primaryImage ? (
        <PosProductPhotoButton photo={{ name: product.name, url: primaryImage }}
          onPreview={onPhotoPreview} disabled={disabled}
          className="grid h-14 w-14 place-items-center rounded-md border border-border bg-muted/30"
          imageClassName="absolute inset-0 h-full w-full bg-card object-contain" />
      ) : (
        <span data-pos-product-image className="relative grid h-14 w-14 place-items-center overflow-hidden rounded-md border border-border bg-muted/30">
          <EmptyIcon className="h-5 w-5 text-muted-foreground" aria-hidden />
        </span>
      )}

      <div
        className={
          variant === "desktop"
            ? "grid min-w-0 grid-cols-[minmax(0,1fr)_120px] items-center gap-2 xl:grid-cols-[minmax(0,1fr)_56px_128px] xl:gap-3"
            : "min-w-0"
        }
      >
        <div className="flex min-w-0 items-center gap-1">
          <p
            data-pos-product-name
            className="min-w-0 flex-1 break-words text-sm font-medium leading-5 text-foreground [overflow-wrap:anywhere]"
          >
            {product.name}
          </p>
          {canDirectlyAddPosBaseProduct(product) ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9"
              aria-label={chooseVariantLabel}
              disabled={disabled}
              onClick={(event) => {
                event.stopPropagation();
                onChooseVariant(product);
              }}
            >
              <ChevronDownIcon className="h-4 w-4" aria-hidden />
            </Button>
          ) : null}
        </div>
        <div
          className={
            variant === "desktop" ? "flex flex-col items-end gap-1 xl:contents" : "mt-1 flex flex-wrap items-center gap-x-3 gap-y-1"
          }
        >
          <span
            data-pos-product-stock
            className={`whitespace-nowrap text-right text-xs tabular-nums ${stock.className}`}
          >
            {stock.label}
          </span>
          <span
            data-pos-product-price
            className={`text-right text-sm tabular-nums ${priceMissing ? "font-medium text-muted-foreground" : "whitespace-nowrap font-semibold text-foreground"}`}
          >
            {priceMissing ? priceMissingLabel : formatSaleMoney(priceKgs)}
          </span>
        </div>
      </div>

      <div
        className="flex shrink-0 items-center justify-end"
        onClick={(event) => event.stopPropagation()}
      >
        {cartQty > 0 ? (
          <div className="inline-flex h-11 items-center overflow-hidden rounded-md border border-border bg-background">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-11 w-11 rounded-md text-base font-semibold leading-none text-foreground"
              onClick={() => onProductDecrement(product)}
              disabled={disabled || cartQty <= 0}
              aria-label={decreaseQtyLabel}
            >
              −
            </Button>
            <span className="min-w-7 px-1 text-center text-sm font-semibold tabular-nums text-foreground">
              {cartQty}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-11 w-11 rounded-md text-base font-semibold leading-none text-foreground"
              onClick={() => onProductClick(product)}
              disabled={disabled}
              aria-label={increaseQtyLabel}
            >
              +
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            variant="secondary"
            className="h-11 w-11 shrink-0 px-0"
            onClick={() => onProductClick(product)}
            disabled={disabled}
            aria-label={addProductLabel}
          >
            <AddIcon className="h-4 w-4" aria-hidden />
          </Button>
        )}
      </div>
    </div>
  );
});

const PosSellPage = () => {
  const t = useTranslations("pos");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const tLoyalty = useTranslations("loyalty");
  const tMovementJournal = useTranslations("inventory.movementJournal");
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const trpcUtils = trpc.useUtils();
  const { data: session } = useSession();
  const effectivePermissions = useEffectivePermissions();
  const canRefundPaidSale = effectivePermissions.can("refundPaidSale");
  const { toast } = useToast();

  const [saleId, setSaleId] = useState<string | null>(null);
  const [lineSearch, setLineSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("");
  const [photoPreview, setPhotoPreview] = useState<PosProductPhoto | null>(null);
  const [catalogPage, setCatalogPage] = useState(1);
  const [markingInput, setMarkingInput] = useState<Record<string, string>>({});
  const [payments, setPaymentsState] = useState<PosPaymentDraft[]>(() => [
    createDefaultPosPaymentDraft(),
  ]);
  const [discountDraft, setDiscountDraft] = useState("");
  const [discountMode, setDiscountMode] = useState<PosReceiptDiscountMode>("AMOUNT");
  const [discountEditorOpen, setDiscountEditorOpen] = useState(false);
  const [discountSaving, setDiscountSaving] = useState(false);
  const discountSavingRef = useRef(false);
  const [sellInDebt, setSellInDebt] = useState(false);
  const [debtFullName, setDebtFullName] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<PosCustomerSelection | null>(null);
  const [loyaltyOpen, setLoyaltyOpen] = useState(false);
  const reconcileLoyaltyCartRef = useRef<() => void>(() => undefined);
  const [transferOpen, setTransferOpen] = useState(false);
  const [variantChoice, setVariantChoice] = useState<{ product: PosCartProduct; variants: Array<{ id: string; name: string | null; sku: string | null }>; decrement?: boolean } | null>(null);
  const [priceMode, setPriceMode] = useState<"RETAIL" | "WHOLESALE">("RETAIL");
  const [priceConfirmation, setPriceConfirmation] = useState<{mode:"RETAIL"|"WHOLESALE";totalKgs:number;fingerprint:string;pointsReleased:boolean}|null>(null);
  const [cartPriceSync, setCartPriceSync] = useState<{ saleId: string | null; error: string | null } | null>(null);
  const cartPriceSyncRef = useRef(false);
  const cartPriceRefreshInFlightRef = useRef(false);
  const changePriceMutation = trpc.posTools.changePriceMode.useMutation();
  const [customerSelectorOpen, setCustomerSelectorOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerCreateOpen, setCustomerCreateOpen] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState("");
  const [newCustomerEmail, setNewCustomerEmail] = useState("");
  const [newCustomerPhone, setNewCustomerPhone] = useState("");
  const [newCustomerAddress, setNewCustomerAddress] = useState("");
  const [customerEditOpen, setCustomerEditOpen] = useState(false);
  const [customerEditName, setCustomerEditName] = useState("");
  const [customerEditEmail, setCustomerEditEmail] = useState("");
  const [customerEditPhone, setCustomerEditPhone] = useState("");
  const [customerEditAddress, setCustomerEditAddress] = useState("");
  const [receiptJournalOpen, setReceiptJournalOpen] = useState(false);
  const [journalSearch, setJournalSearch] = useState("");
  const [journalDateFrom, setJournalDateFrom] = useState("");
  const [journalDateTo, setJournalDateTo] = useState("");
  const [journalStatusFilter, setJournalStatusFilter] = useState<CustomerOrderStatus | "ALL">(
    "ALL",
  );
  const [journalPaymentMethodFilter, setJournalPaymentMethodFilter] = useState<
    PosPaymentMethod | "ALL"
  >("ALL");
  const [journalReturnStateFilter, setJournalReturnStateFilter] = useState<
    "ALL" | "NONE" | "RETURNED"
  >("ALL");
  const [journalHeldStateFilter, setJournalHeldStateFilter] = useState<"ALL" | "HELD" | "ACTIVE">(
    "ALL",
  );
  const [journalCashierId, setJournalCashierId] = useState("");
  const [journalPage, setJournalPage] = useState(1);
  const [journalDetailSaleId, setJournalDetailSaleId] = useState<string | null>(null);
  const [journalReturnSaleId, setJournalReturnSaleId] = useState<string | null>(null);
  const [completedReturn, setCompletedReturn] = useState<CompletedReturnReceipt | null>(null);
  const [journalEditSaleId, setJournalEditSaleId] = useState<string | null>(null);
  const [journalReturnQtyByLine, setJournalReturnQtyByLine] = useState<Record<string, string>>({});
  const [journalRefundMethod, setJournalRefundMethod] = useState<PosPaymentMethod>(
    PosPaymentMethod.CASH,
  );
  const [journalReturnNotes, setJournalReturnNotes] = useState("");
  const [journalReceiptAction, setJournalReceiptAction] = useState<{
    saleId: string;
    mode: "download" | "print";
    kind: "precheck" | "fiscal";
  } | null>(null);
  const [optimisticSaleLines, setOptimisticSaleLinesState] = useState<PosCartLine[] | null>(null);
  const [lineInputDrafts, setLineInputDrafts] = useState<Record<string, LineInputDraft>>({});
  const [lastCompletedSale, setLastCompletedSale] = useState<{
    id: string;
    number: string;
    kkmStatus: "NOT_SENT" | "SENT" | "FAILED";
  } | null>(null);
  const [receiptAction, setReceiptAction] = useState<{
    mode: "download" | "print";
    kind: "precheck" | "fiscal";
  } | null>(null);
  const [autoReceiptStatus, setAutoReceiptStatus] = useState<
    "idle" | "printing" | "ready" | "blocked" | "failed"
  >("idle");
  const [mobileCheckoutOpen, setMobileCheckoutOpen] = useState(false);
  const [mobileScreen, setMobileScreen] = useState<"sale" | "catalog" | "scanner">("sale");
  const [mobileSaleTab, setMobileSaleTab] = useState<"document" | "payment">("document");
  const [mobilePropertiesExpanded, setMobilePropertiesExpanded] = useState(false);
  const [mobileActiveLineId, setMobileActiveLineId] = useState<string | null>(null);
  const [mobilePendingProductId, setMobilePendingProductId] = useState<string | null>(null);
  const [mobilePendingLineInputMode, setMobilePendingLineInputMode] = useState<"price" | "qty">(
    "qty",
  );
  const [mobileLineInputMode, setMobileLineInputMode] = useState<"price" | "qty">("qty");
  const [mobileKeypadReplaceNext, setMobileKeypadReplaceNext] = useState(true);
  const [mobileComment, setMobileComment] = useState("");
  const [mobileExitConfirmationOpen, setMobileExitConfirmationOpen] = useState(false);
  const [isPhoneScreen, setIsPhoneScreen] = useState<boolean | null>(null);
  const lineSearchInputRef = useRef<HTMLInputElement | null>(null);
  const paymentsSectionRef = useRef<HTMLDivElement | null>(null);
  const firstPaymentAmountRef = useRef<HTMLInputElement | null>(null);
  const keyboardScanBufferRef = useRef("");
  const keyboardScanResetTimerRef = useRef<number | null>(null);
  const keyboardScanSubmittingRef = useRef(false);
  const optimisticSaleLinesRef = useRef<PosCartLine[] | null>(null);
  const optimisticLineServerIdsRef = useRef<Record<string, string>>({});
  const pendingCartMutationCountRef = useRef(0);
  const removedOptimisticLineIdsRef = useRef<Set<string>>(new Set());
  const pendingAddProductIdsRef = useRef<Set<string>>(new Set());
  const mobileProductSelectLocksRef = useRef<Record<string, number>>({});
  const pendingCartSyncPromisesRef = useRef<Set<Promise<void>>>(new Set());
  const draftCreationRef = useRef<Promise<{ id: string }> | null>(null);
  const lineSyncTimersRef = useRef<Record<string, number>>({});
  const lineSyncDraftsRef = useRef<Record<string, PendingLinePatch>>({});
  const lineSyncInFlightRef = useRef<Set<string>>(new Set());
  const lineSyncPendingRef = useRef<Set<string>>(new Set());
  const cartSessionVersionRef = useRef(0);
  const mobileNavigationRiskRef = useRef(false);
  const mobileHistoryGuardActiveRef = useRef(false);
  const mobileHistoryCleanupRef = useRef(false);
  const mobileExitConfirmedRef = useRef(false);
  const mobileExitHrefRef = useRef("/pos");
  const visibleProductsRef = useRef<PosCatalogProduct[]>([]);
  const autoPrintedSaleIdRef = useRef<string | null>(null);
  const paymentsRef = useRef<PosPaymentDraft[]>(payments);
  const paymentAutoFillRef = useRef<PosPaymentAutoFillState>({
    saleId: null,
    totalKgs: null,
  });
  const completeSubmitInFlightRef = useRef(false);
  const completionAttemptRef = useRef<MobilePosCompletionAttempt | null>(null);
  const mobileCommentHydratedSaleIdRef = useRef<string | null>(null);
  const receiptEditDeepLinkRef = useRef<string | null>(null);
  const heldReceiptResumeDeepLinkRef = useRef<string | null>(null);
  const requestedReceiptId =
    searchParams.get("mode") === "resume" ? searchParams.get("receiptId") : null;
  const requestedReceiptIdRef = useRef(requestedReceiptId);
  requestedReceiptIdRef.current = requestedReceiptId;
  const [resumeError, setResumeError] = useState<{ id: string; message: string } | null>(null);
  const fromShiftClose = searchParams.get("from") === "shift-close";
  const completedSaleEditIdRef = useRef<string | null>(null);
  const completedSaleEditHydratedRef = useRef<string | null>(null);
  const completedSaleEditIdempotencyKeyRef = useRef<string | null>(null);
  const isFromMovements = searchParams.get("from") === "movements";
  const movementReturnHref = searchParams.get("returnTo") ?? "/inventory/movements";

  completedSaleEditIdRef.current = journalEditSaleId;

  const setPayments = useCallback((updater: SetStateAction<PosPaymentDraft[]>) => {
    const next =
      typeof updater === "function"
        ? (updater as (current: PosPaymentDraft[]) => PosPaymentDraft[])(paymentsRef.current)
        : updater;
    paymentsRef.current = next;
    setPaymentsState(next);
  }, []);

  const rejectEmptyCartSubmit = useCallback(() => {
    setPayments([createDefaultPosPaymentDraft()]);
    paymentAutoFillRef.current = { saleId: null, totalKgs: null };
    setMobileCheckoutOpen(true);
    toast({ variant: "error", description: t("sell.emptyCartTitle") });
  }, [setPayments, t, toast]);

  const registersQuery = trpc.pos.registers.list.useQuery();
  const {
    registerId,
    selectRegister,
    issue: registerSelectionIssue,
    isReady: registerSelectionReady,
    initialExplicitRegisterId,
  } = usePosRegisterSelection({
    registers: registersQuery.data ?? [],
    registersReady: registersQuery.data !== undefined,
  });
  const selectedRegister = (registersQuery.data ?? []).find((item) => item.id === registerId);
  const enableSku = selectedRegister?.store.enableSku ?? true;

  useEffect(() => {
    if (!registerSelectionIssue) {
      return;
    }
    toast({ description: t("entry.registerUnavailable") });
  }, [registerSelectionIssue, t, toast]);

  useEffect(() => {
    const receiptId = searchParams.get("receiptId");
    const mode = searchParams.get("mode");
    if (mode !== "edit" || !receiptId) {
      receiptEditDeepLinkRef.current = null;
      return;
    }
    const deepLinkKey = `${mode}:${receiptId}`;
    if (receiptEditDeepLinkRef.current === deepLinkKey) {
      return;
    }
    receiptEditDeepLinkRef.current = deepLinkKey;
    completedSaleEditHydratedRef.current = null;
    completedSaleEditIdempotencyKeyRef.current = createIdempotencyKey();
    setReceiptJournalOpen(false);
    setJournalDetailSaleId(null);
    setJournalReturnSaleId(null);
    setJournalEditSaleId(receiptId);
  }, [searchParams]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      setIsPhoneScreen(false);
      return;
    }

    const phoneQuery = window.matchMedia("(max-width: 767px)");
    const updatePhoneScreen = () => setIsPhoneScreen(phoneQuery.matches);

    updatePhoneScreen();
    phoneQuery.addEventListener("change", updatePhoneScreen);

    return () => {
      phoneQuery.removeEventListener("change", updatePhoneScreen);
    };
  }, []);

  const shiftRegisterId = registerId || initialExplicitRegisterId || "";
  const shiftQuery = trpc.pos.shifts.currentHeader.useQuery(
    { registerId: shiftRegisterId },
    {
      enabled: Boolean(shiftRegisterId),
      refetchOnMount: "always",
      refetchOnWindowFocus: true,
      staleTime: 0,
      trpc: { abortOnUnmount: true },
    },
  );
  const registerConfirmed = Boolean(registerSelectionReady && selectedRegister?.isActive);
  const shiftNeedsRecheck = registerConfirmed &&
    registersQuery.isFetchedAfterMount &&
    shiftQuery.dataUpdatedAt > 0 &&
    shiftQuery.dataUpdatedAt < registersQuery.dataUpdatedAt &&
    (shiftQuery.data?.id ?? null) !== (selectedRegister?.openShift?.id ?? null);
  const activeShift = registerConfirmed && !shiftNeedsRecheck ? shiftQuery.data : undefined;
  const refetchShift = shiftQuery.refetch;
  useEffect(() => {
    if (shiftNeedsRecheck) {
      // A newer register list disagrees with the earlier shift response.
      void refetchShift({ cancelRefetch: false });
    }
  }, [refetchShift, shiftNeedsRecheck]);
  // A register can warm its catalog and draft while the current shift is
  // checked. The confirmed shift still gates the catalog and sale controls.
  const warmRegister = registerSelectionReady && shiftQuery.isInitialLoading && selectedRegister?.openShift
    ? selectedRegister
    : null;

  const hasLocalCartLines = Boolean(optimisticSaleLines?.length);
  const saleQuery = trpc.pos.sales.get.useQuery(
    { saleId: saleId ?? "" },
    {
      // Local lines keep scanning responsive, but a cold receipt cache still
      // needs its saved discount, customer and currency before checkout.
      enabled: Boolean(
        saleId && !journalEditSaleId && (
          !hasLocalCartLines || !trpcUtils.pos.sales.get.getData({ saleId })
        ),
      ),
      refetchOnWindowFocus: true,
    },
  );
  const activeDraftQuery = trpc.pos.sales.activeDraft.useQuery(
    { registerId },
    { enabled: Boolean(activeShift?.id || warmRegister), refetchOnWindowFocus: true },
  );
  const activeShiftId = activeShift?.id;
  const registerShiftId = selectedRegister?.openShift?.id;
  const activeDraft = activeShiftId && activeDraftQuery.data?.shiftId === activeShiftId
    ? activeDraftQuery.data
    : null;
  const refetchActiveDraft = activeDraftQuery.refetch;
  useEffect(() => {
    if (activeShiftId && registerShiftId && registerShiftId !== activeShiftId) {
      void refetchActiveDraft({ cancelRefetch: true });
    }
  }, [activeShiftId, refetchActiveDraft, registerShiftId]);

  const warmDraftId = warmRegister && activeDraftQuery.data?.shiftId === registerShiftId
    ? activeDraftQuery.data?.id
    : null;
  const hasReceiptDeepLink = Boolean(requestedReceiptId || searchParams.get("mode") === "edit");
  useEffect(() => {
    if (!warmDraftId || saleId || journalEditSaleId || lastCompletedSale || hasReceiptDeepLink) {
      return;
    }
    // The cart adopts this receipt only after the current shift is confirmed.
    void trpcUtils.pos.sales.get.prefetch({ saleId: warmDraftId });
  }, [hasReceiptDeepLink, journalEditSaleId, lastCompletedSale, saleId, trpcUtils, warmDraftId]);

  const requestedReceiptQuery = trpc.pos.sales.get.useQuery(
    { saleId: requestedReceiptId ?? "" },
    { enabled: Boolean(requestedReceiptId), staleTime: 0, refetchOnWindowFocus: true },
  );
  const posReturnHref = fromShiftClose
    ? posShiftCloseHref(registerId)
    : `/pos${registerId ? `?registerId=${encodeURIComponent(registerId)}` : ""}`;

  const focusLineSearchInput = useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }
    window.requestAnimationFrame(() => {
      if (hasTouchKeyboard()) {
        lineSearchInputRef.current?.blur();
        return;
      }
      lineSearchInputRef.current?.focus();
      lineSearchInputRef.current?.select();
    });
  }, []);

  const focusPaymentsInput = useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }
    window.requestAnimationFrame(() => {
      paymentsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      firstPaymentAmountRef.current?.focus();
      firstPaymentAmountRef.current?.select();
    });
  }, []);

  const debouncedLineSearch = useDebouncedValue(lineSearch.trim(), 180);
  const debouncedCustomerSearch = useDebouncedValue(customerSearch.trim(), 200);
  const debouncedJournalSearch = useDebouncedValue(journalSearch.trim(), 250);
  const useImmediateCatalogSearch = isPhoneScreen === true && mobileScreen === "catalog";
  const searchTerm = useImmediateCatalogSearch ? lineSearch.trim() : debouncedLineSearch;
  const hasSearchTerm = lineSearch.trim().length >= 1;
  const activeStoreId = activeShift?.store.id;
  const catalogStoreId = activeStoreId ?? warmRegister?.store.id;
  const posToolsQuery = trpc.posTools.options.useQuery({storeId:activeStoreId ?? ""},{enabled:Boolean(activeStoreId),refetchOnWindowFocus:false});
  useEffect(() => { setPriceMode("RETAIL"); setTransferOpen(false); setPriceConfirmation(null); }, [activeStoreId]);
  const journalStoreId = activeStoreId ?? selectedRegister?.store.id;
  const journalSelectedSaleId = journalReturnSaleId ?? journalDetailSaleId ?? journalEditSaleId;
  const receiptPrintSettingsQuery = trpc.stores.hardware.useQuery(
    { storeId: activeStoreId ?? "" },
    { enabled: Boolean(activeStoreId), staleTime: 60_000 },
  );
  const receiptPrintSettings = receiptPrintSettingsQuery.data?.settings;
  const productCategoriesQuery = trpc.productCategories.list.useQuery(
    undefined,
    { enabled: Boolean(activeStoreId), staleTime: 60_000 },
  );
  const catalogProductsQuery = trpc.products.list.useQuery(
    {
      search: searchTerm || undefined,
      category: selectedCategory || undefined,
      storeId: catalogStoreId,
      priceMode: priceMode === "WHOLESALE" && posToolsQuery.data?.priceTypesEnabled ? priceMode : undefined,
      page: catalogPage,
      pageSize: catalogPageSize,
      sortKey: "name",
      sortDirection: "asc",
    },
    {
      enabled: Boolean(catalogStoreId),
      keepPreviousData: !useImmediateCatalogSearch,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
      retry: false,
      trpc: { abortOnUnmount: true },
    },
  );

  useEffect(() => {
    setCatalogPage(1);
  }, [activeStoreId, searchTerm, selectedCategory]);
  const customerSearchQuery = trpc.pos.customers.search.useQuery(
    {
      storeId: activeStoreId ?? "",
      search: debouncedCustomerSearch || undefined,
      pageSize: 20,
    },
    {
      enabled: customerSelectorOpen && Boolean(activeStoreId),
      staleTime: 15_000,
    },
  );
  const journalCashiersQuery = trpc.pos.cashiers.list.useQuery(
    { storeId: journalStoreId ?? undefined },
    {
      enabled: receiptJournalOpen && Boolean(journalStoreId),
      staleTime: 60_000,
    },
  );
  const journalSalesQuery = trpc.pos.sales.list.useQuery(
    {
      storeId: journalStoreId ?? undefined,
      search: debouncedJournalSearch || undefined,
      statuses: journalStatusFilter === "ALL" ? undefined : [journalStatusFilter],
      cashierId: journalCashierId || undefined,
      paymentMethod: journalPaymentMethodFilter === "ALL" ? undefined : journalPaymentMethodFilter,
      returnState:
        journalReturnStateFilter === "NONE"
          ? "none"
          : journalReturnStateFilter === "RETURNED"
            ? "returned"
            : undefined,
      heldState:
        journalHeldStateFilter === "HELD"
          ? "held"
          : journalHeldStateFilter === "ACTIVE"
            ? "active"
            : undefined,
      dateFrom: journalDateFrom ? businessDateOnlyToUtc(journalDateFrom) : undefined,
      dateTo: journalDateTo ? businessDateOnlyEndUtc(journalDateTo) : undefined,
      page: journalPage,
      pageSize: 25,
    },
    {
      enabled: receiptJournalOpen && Boolean(journalStoreId),
      keepPreviousData: true,
      refetchOnWindowFocus: false,
    },
  );
  const journalSaleDetailQuery = trpc.pos.sales.get.useQuery(
    { saleId: journalSelectedSaleId ?? "" },
    {
      enabled: Boolean(journalSelectedSaleId),
      refetchOnWindowFocus: false,
    },
  );
  const saleChannel = usePosSaleChannel({
    userId: session?.user?.id, registerId,
    saleId: saleId ?? activeDraft?.id,
    saved: saleId ? (saleQuery.data?.id === saleId ? saleQuery.data.saleChannel : activeDraft?.id === saleId ? activeDraft.saleChannel : undefined) : activeDraft?.saleChannel,
  });
  const clearActiveDraftCache = useCallback(
    (targetRegisterId = registerId) => {
      if (!targetRegisterId) {
        return;
      }
      trpcUtils.pos.sales.activeDraft.setData({ registerId: targetRegisterId }, null);
    },
    [registerId, trpcUtils.pos.sales.activeDraft],
  );

  const clearCartRuntimeSyncState = useCallback(() => {
    cartSessionVersionRef.current += 1;
    if (typeof window !== "undefined") {
      Object.values(lineSyncTimersRef.current).forEach((timer) => window.clearTimeout(timer));
    }
    lineSyncTimersRef.current = {};
    lineSyncDraftsRef.current = {};
    lineSyncInFlightRef.current.clear();
    lineSyncPendingRef.current.clear();
    pendingAddProductIdsRef.current.clear();
    pendingCartSyncPromisesRef.current.clear();
    pendingCartMutationCountRef.current = 0;
    draftCreationRef.current = null;
    completeSubmitInFlightRef.current = false;
    completionAttemptRef.current = null;
    optimisticLineServerIdsRef.current = {};
    removedOptimisticLineIdsRef.current.clear();
  }, []);

  const createDraftMutation = trpc.pos.sales.createDraft.useMutation({
    onSuccess: async (_draft, variables) => {
      const input = { registerId: variables.registerId };
      await Promise.all([
        trpcUtils.pos.shifts.current.invalidate(input),
        trpcUtils.pos.shifts.currentHeader.invalidate(input),
      ]).catch(() => undefined);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const addLineMutation = trpc.pos.sales.addLine.useMutation({
    onSuccess: () => { reconcileLoyaltyCartRef.current(); },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const updateLineMutation = trpc.pos.sales.updateLine.useMutation({
    onSuccess: () => { reconcileLoyaltyCartRef.current(); },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const removeLineMutation = trpc.pos.sales.removeLine.useMutation({
    onSuccess: () => { reconcileLoyaltyCartRef.current(); },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const updateDiscountMutation = trpc.pos.sales.updateDiscount.useMutation({
    onSuccess: () => { reconcileLoyaltyCartRef.current(); },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const upsertMarkingCodesMutation = trpc.pos.sales.upsertMarkingCodes.useMutation({
    onSuccess: (result) => {
      setMarkingInput((current) => ({
        ...current,
        [result.lineId]: result.codes.join(", "),
      }));
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const cancelDraftMutation = trpc.pos.sales.cancelDraft.useMutation({
    onSuccess: async () => {
      saleChannel.reset();
      clearActiveDraftCache();
      setSaleId(null);
      setLineSearch("");
      setPayments([createDefaultPosPaymentDraft()]);
      setDiscountMode("AMOUNT");
      setDiscountDraft("");
      setDiscountEditorOpen(false);
      setSellInDebt(false);
      setDebtFullName("");
      setSelectedCustomer(null);
      setCustomerSelectorOpen(false);
      setCustomerSearch("");
      setCustomerCreateOpen(false);
      setNewCustomerEmail("");
      setNewCustomerAddress("");
      setCustomerEditOpen(false);
      setMobileCheckoutOpen(true);
      setMobileScreen("sale");
      setMobileSaleTab("document");
      setMobileActiveLineId(null);
      setMobilePendingProductId(null);
      setMobilePendingLineInputMode("qty");
      setMobileComment("");
      mobileCommentHydratedSaleIdRef.current = null;
      setOptimisticSaleLines(null);
      clearCartRuntimeSyncState();
      setLineInputDrafts({});
      paymentAutoFillRef.current = { saleId: null, totalKgs: null };
      await Promise.all([
        activeDraftQuery.refetch(),
        trpcUtils.pos.sales.list.invalidate(),
        shiftQuery.refetch(),
      ]).catch(() => undefined);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const holdDraftMutation = trpc.pos.sales.holdDraft.useMutation({
    onSuccess: async (result) => {
      saleChannel.reset();
      clearActiveDraftCache();
      toast({
        variant: "success",
        description: t("sell.holdReceiptSuccess", { number: result.number }),
      });
      setSaleId(null);
      setLineSearch("");
      setPayments([createDefaultPosPaymentDraft()]);
      setDiscountMode("AMOUNT");
      setDiscountDraft("");
      setDiscountEditorOpen(false);
      setSellInDebt(false);
      setDebtFullName("");
      setSelectedCustomer(null);
      setCustomerSelectorOpen(false);
      setCustomerSearch("");
      setCustomerCreateOpen(false);
      setNewCustomerEmail("");
      setNewCustomerAddress("");
      setCustomerEditOpen(false);
      setMobileCheckoutOpen(false);
      setMobileScreen("sale");
      setMobileSaleTab("document");
      setMobileActiveLineId(null);
      setMobilePendingProductId(null);
      setMobilePendingLineInputMode("qty");
      setMobileComment("");
      mobileCommentHydratedSaleIdRef.current = null;
      setOptimisticSaleLines(null);
      clearCartRuntimeSyncState();
      setLineInputDrafts({});
      paymentAutoFillRef.current = { saleId: null, totalKgs: null };
      void Promise.all([
        activeDraftQuery.refetch(),
        journalSalesQuery.refetch(),
        trpcUtils.pos.sales.list.invalidate(),
        shiftQuery.refetch(),
      ]).catch(() => undefined);
      if (isPhoneScreen === true) {
        setReceiptJournalOpen(true);
      }
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const resumeHeldDraftMutation = trpc.pos.sales.resumeHeldDraft.useMutation({
    onMutate: () => {
      setResumeError(null);
    },
    onSuccess: async (result, variables) => {
      if (requestedReceiptIdRef.current && requestedReceiptIdRef.current !== variables.saleId)
        return;
      setResumeError(null);
      clearActiveDraftCache();
      setLastCompletedSale(null);
      setAutoReceiptStatus("idle");
      setMobileCheckoutOpen(false);
      setMobileScreen("sale");
      setMobileSaleTab("document");
      setDiscountEditorOpen(false);
      setCustomerSelectorOpen(false);
      setCustomerSearch("");
      setCustomerCreateOpen(false);
      setSelectedCustomer(
        result.customerName || result.customerEmail || result.customerPhone
          ? {
              id: "",
              name: result.customerName ?? result.customerEmail ?? result.customerPhone ?? "",
              email: result.customerEmail,
              phone: result.customerPhone,
              address: result.customerAddress,
            }
          : null,
      );
      setOptimisticSaleLines(null);
      clearCartRuntimeSyncState();
      setLineInputDrafts({});
      paymentAutoFillRef.current = { saleId: null, totalKgs: null };
      setMobileComment(result.notes ?? "");
      mobileCommentHydratedSaleIdRef.current = result.id;
      setSaleId(result.id);
      setReceiptJournalOpen(false);
      setJournalDetailSaleId(null);
      setJournalReturnSaleId(null);
      toast({
        variant: "success",
        description: t("sell.resumeHeldReceiptSuccess", { number: result.number }),
      });
      await Promise.all([
        activeDraftQuery.refetch(),
        journalSalesQuery.refetch(),
        trpcUtils.pos.sales.get.invalidate({ saleId: result.id }),
        shiftQuery.refetch(),
      ]);
      if (searchParams.get("mode") === "resume") {
        const nextParams = new URLSearchParams(searchParams.toString());
        nextParams.delete("mode");
        nextParams.delete("receiptId");
        router.replace(`/pos/sell${nextParams.size ? `?${nextParams.toString()}` : ""}`);
      }
    },
    onError: (error, variables) => {
      if (requestedReceiptIdRef.current === variables.saleId) {
        setResumeError({
          id: variables.saleId,
          message:
            fromShiftClose && error.message === "posActiveDraftExists"
              ? t("shifts.resumeConflict")
              : translateError(tErrors, error),
        });
        void requestedReceiptQuery.refetch();
      } else {
        toast({ variant: "error", description: translateError(tErrors, error) });
      }
    },
  });

  useEffect(() => {
    const receiptId = searchParams.get("receiptId");
    const mode = searchParams.get("mode");
    if (mode !== "resume" || !receiptId) {
      heldReceiptResumeDeepLinkRef.current = null;
      return;
    }
    if (!registerId || isPhoneScreen === null) {
      return;
    }
    const deepLinkKey = `${mode}:${registerId}:${receiptId}`;
    if (heldReceiptResumeDeepLinkRef.current === deepLinkKey || resumeHeldDraftMutation.isLoading) {
      return;
    }
    heldReceiptResumeDeepLinkRef.current = deepLinkKey;
    resumeHeldDraftMutation.mutate({ saleId: receiptId, registerId });
  }, [isPhoneScreen, registerId, resumeHeldDraftMutation, searchParams]);

  const updateCustomerMutation = trpc.pos.sales.updateCustomer.useMutation({
    onSuccess: async (result) => {
      setSelectedCustomer((current) =>
        result.customerName || result.customerEmail || result.customerPhone
          ? {
              id: current?.id ?? "",
              name: result.customerName ?? result.customerEmail ?? result.customerPhone ?? "",
              email: result.customerEmail,
              phone: result.customerPhone,
              address: result.customerAddress,
            }
          : null,
      );
      await Promise.all([
        saleId ? trpcUtils.pos.sales.get.invalidate({ saleId }) : Promise.resolve(),
        activeDraftQuery.refetch(),
      ]);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const updateNotesMutation = trpc.pos.sales.updateNotes.useMutation({
    onSuccess: (result) => {
      trpcUtils.pos.sales.get.setData({ saleId: result.id }, (current) =>
        current ? { ...current, notes: result.notes } : current,
      );
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const createCustomerMutation = trpc.pos.customers.create.useMutation({
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const updateCustomerProfileMutation = trpc.pos.customers.update.useMutation({
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const createReturnMutation = trpc.pos.returns.createDraft.useMutation({
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const addReturnLineMutation = trpc.pos.returns.addLine.useMutation({
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const completeReturnMutation = trpc.pos.returns.complete.useMutation({
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const editCompletedSaleMutation = trpc.pos.sales.editCompleted.useMutation({
    onSuccess: async (result) => {
      toast({ variant: "success", description: t("sell.editReceiptSaved") });
      await Promise.all([
        journalSalesQuery.refetch(),
        journalSaleDetailQuery.refetch(),
        trpcUtils.pos.sales.get.invalidate({ saleId: result.id }),
        trpcUtils.inventory.productMovements.invalidate(),
      ]);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const setOptimisticSaleLines = useCallback(
    (updater: PosCartLine[] | null | ((current: PosCartLine[] | null) => PosCartLine[] | null)) => {
      // Resolve once against the synchronous cart. React can replay a state
      // updater; mutating this ref inside it could add the same item twice.
      const next = typeof updater === "function" ? updater(optimisticSaleLinesRef.current) : updater;
      optimisticSaleLinesRef.current = next;
      setOptimisticSaleLinesState(next);
    },
    [],
  );

  const beginCartSync = useCallback(() => {
    pendingCartMutationCountRef.current += 1;
  }, []);

  const endCartSync = useCallback(() => {
    pendingCartMutationCountRef.current = Math.max(0, pendingCartMutationCountRef.current - 1);
  }, []);

  const trackCartSyncPromise = useCallback(<T,>(promise: Promise<T>): Promise<T> => {
    const tracked = promise.then(
      () => undefined,
      () => undefined,
    );
    pendingCartSyncPromisesRef.current.add(tracked);
    void tracked.finally(() => {
      pendingCartSyncPromisesRef.current.delete(tracked);
    });
    return promise;
  }, []);

  const waitForCartSync = useCallback(async () => {
    while (pendingCartSyncPromisesRef.current.size > 0) {
      await Promise.allSettled(Array.from(pendingCartSyncPromisesRef.current));
    }
  }, []);

  const resetCompletedSaleUi = (result: {
    id: string;
    number: string;
    kkmStatus: "NOT_SENT" | "SENT" | "FAILED";
  }) => {
    void nativeHaptics.success();
    saleChannel.reset();
    clearActiveDraftCache();
    setLastCompletedSale(result);
    setAutoReceiptStatus("idle");
    setSaleId(null);
    setPayments([createDefaultPosPaymentDraft()]);
    setDiscountMode("AMOUNT");
    setDiscountDraft("");
    setDiscountEditorOpen(false);
    setSellInDebt(false);
    setDebtFullName("");
    setSelectedCustomer(null);
    setCustomerSelectorOpen(false);
    setCustomerSearch("");
    setCustomerCreateOpen(false);
    setNewCustomerEmail("");
    setNewCustomerAddress("");
    setCustomerEditOpen(false);
    setMobileCheckoutOpen(true);
    setMobileScreen("sale");
    setMobileSaleTab("payment");
    setMobileActiveLineId(null);
    setMobilePendingProductId(null);
    setMobilePendingLineInputMode("qty");
    setMobileComment("");
    mobileCommentHydratedSaleIdRef.current = null;
    setOptimisticSaleLines(null);
    setLineInputDrafts({});
    paymentAutoFillRef.current = { saleId: null, totalKgs: null };
  };

  const clearCompletedSaleEditUi = useCallback(() => {
    setJournalEditSaleId(null);
    completedSaleEditHydratedRef.current = null;
    completedSaleEditIdempotencyKeyRef.current = null;
    setSaleId(null);
    setLineSearch("");
    setPayments([createDefaultPosPaymentDraft()]);
    setDiscountMode("AMOUNT");
    setDiscountDraft("");
    setDiscountEditorOpen(false);
    setSellInDebt(false);
    setDebtFullName("");
    setSelectedCustomer(null);
    setCustomerSelectorOpen(false);
    setCustomerSearch("");
    setCustomerCreateOpen(false);
    setCustomerEditOpen(false);
    setMobileCheckoutOpen(false);
    setMobileScreen("sale");
    setMobileSaleTab("document");
    setMobileActiveLineId(null);
    setMobilePendingProductId(null);
    setMobilePendingLineInputMode("qty");
    setMobileComment("");
    mobileCommentHydratedSaleIdRef.current = null;
    setOptimisticSaleLines(null);
    clearCartRuntimeSyncState();
    setLineInputDrafts({});
    paymentAutoFillRef.current = { saleId: null, totalKgs: null };

    if (searchParams.get("mode") === "edit") {
      const nextParams = new URLSearchParams(searchParams.toString());
      nextParams.delete("mode");
      nextParams.delete("receiptId");
      router.replace(`/pos/sell${nextParams.size ? `?${nextParams.toString()}` : ""}`);
    }
  }, [clearCartRuntimeSyncState, router, searchParams, setOptimisticSaleLines, setPayments]);

  const completeMutation = trpc.pos.sales.complete.useMutation({
    onSuccess: (result) => {
      resetCompletedSaleUi(result);
      clearCartRuntimeSyncState();
      void Promise.all([
        shiftQuery.refetch(),
        activeDraftQuery.refetch(),
        trpcUtils.pos.sales.list.invalidate(),
      ]).catch(() => undefined);
    },
  });

  const sale = saleQuery.data;
  useEffect(() => { if (sale?.priceMode === "RETAIL" || sale?.priceMode === "WHOLESALE") setPriceMode(sale.priceMode); }, [sale?.id, sale?.priceMode]);
  const currencySource = currencySourceWithFallback(
    journalEditSaleId ? journalSaleDetailQuery.data : sale,
    currencySourceWithFallback(
      activeShift,
      activeShift?.store ?? selectedRegister?.store ?? null,
    ),
  );
  const saleLines: PosCartLine[] =
    optimisticSaleLines ?? (sale?.lines as PosCartLine[] | undefined) ?? [];
  const hasCartLines = saleLines.length > 0;
  const cartSubtotalKgs = calculateCartSubtotalKgs(saleLines);
  const discountDraftActive = discountEditorOpen || discountDraft.trim().length > 0;
  const parsedDiscountDraft = discountDraftActive
    ? discountDraft.trim().length > 0 ? parseDraftNumber(discountDraft) : 0
    : null;
  const percentageDiscount = discountDraftActive && discountMode === "PERCENTAGE"
    ? calculatePosReceiptDiscount({ raw: discountDraft, mode: discountMode, subtotalKgs: cartSubtotalKgs, currencySource })
    : null;
  const draftDiscountKgs = discountMode === "PERCENTAGE"
    ? percentageDiscount?.status === "ok" ? percentageDiscount.discountKgs : null
    : parsedDiscountDraft === null ? null : roundMoney(displayMoneyToKgs(parsedDiscountDraft, currencySource));
  const cartDiscountKgs = Math.min(
    cartSubtotalKgs,
    Math.max(0, draftDiscountKgs ?? sale?.discountKgs ?? 0),
  );
  const cartTotalKgs = roundMoney(Math.max(0, cartSubtotalKgs - cartDiscountKgs));
  const cartDisplayTotal = roundMoney(displayMoneyFromKgs(cartTotalKgs, currencySource));
  const cartDisplayTotalDraft = Number.isFinite(cartDisplayTotal) ? String(cartDisplayTotal) : "";
  const hasMobileNavigationRisk = hasMobilePosNavigationRisk({
    cartLineCount: saleLines.length,
    payments,
    discountKgs: cartDiscountKgs,
    comment: mobileComment,
    hasCustomer: Boolean(selectedCustomer),
    sellInDebt,
  });
  const handleRegisterChange = useCallback(
    (nextRegisterId: string) => {
      if (nextRegisterId === registerId) {
        return;
      }
      if (saleId || hasMobileNavigationRisk) {
        toast({ description: t("sell.registerChangeBlockedActiveSale") });
        return;
      }
      selectRegister(nextRegisterId);
    },
    [hasMobileNavigationRisk, registerId, saleId, selectRegister, t, toast],
  );
  const saleIdForPaymentInit = sale?.id ?? (saleId && hasCartLines ? saleId : undefined);
  const saleTotalForPaymentInit = hasCartLines ? cartTotalKgs : sale?.totalKgs;
  const saleCustomerName = sale?.customerName ?? null;
  const saleCustomerEmail = sale?.customerEmail ?? null;
  const saleCustomerPhone = sale?.customerPhone ?? null;
  const saleCustomerAddress = sale?.customerAddress ?? null;
  const saleMarkingEnabled = sale?.store.complianceProfile?.enableMarking ?? false;
  const saleMarkingMode = sale?.store.complianceProfile?.markingMode;

  mobileNavigationRiskRef.current = hasMobileNavigationRisk && !requestedReceiptId;
  mobileExitHrefRef.current = posReturnHref;

  const requestMobileExit = useCallback(() => {
    if (isPhoneScreen && mobileNavigationRiskRef.current) {
      setMobileExitConfirmationOpen(true);
      return;
    }
    router.push(mobileExitHrefRef.current);
  }, [isPhoneScreen, router]);

  const confirmMobileExit = useCallback(() => {
    setMobileExitConfirmationOpen(false);
    if (mobileHistoryGuardActiveRef.current && typeof window !== "undefined") {
      mobileExitConfirmedRef.current = true;
      window.history.back();
      return;
    }
    router.replace(mobileExitHrefRef.current);
  }, [router]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    if (!isPhoneScreen) {
      if (mobileHistoryGuardActiveRef.current) {
        mobileHistoryGuardActiveRef.current = false;
        window.history.back();
      }
      return;
    }

    const handlePopState = () => {
      if (mobileExitConfirmedRef.current) {
        mobileExitConfirmedRef.current = false;
        mobileHistoryGuardActiveRef.current = false;
        router.replace(mobileExitHrefRef.current);
        return;
      }
      if (mobileHistoryCleanupRef.current) {
        mobileHistoryCleanupRef.current = false;
        mobileHistoryGuardActiveRef.current = false;
        return;
      }
      if (!mobileNavigationRiskRef.current) {
        return;
      }

      window.history.pushState({ bazaarMobilePosGuard: true }, "", window.location.href);
      mobileHistoryGuardActiveRef.current = true;
      setMobileExitConfirmationOpen(true);
    };
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!mobileNavigationRiskRef.current) {
        return;
      }
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("popstate", handlePopState);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [isPhoneScreen, router]);

  useEffect(() => {
    // Do not retain the one-shot resume URL under the mobile history guard.
    // Its cleanup after checkout must not navigate back into a completed receipt's resume gate.
    if (!isPhoneScreen || typeof window === "undefined" || requestedReceiptId) {
      return;
    }
    if (hasMobileNavigationRisk && !mobileHistoryGuardActiveRef.current) {
      window.history.pushState({ bazaarMobilePosGuard: true }, "", window.location.href);
      mobileHistoryGuardActiveRef.current = true;
      return;
    }
    if (!hasMobileNavigationRisk && mobileHistoryGuardActiveRef.current) {
      mobileHistoryCleanupRef.current = true;
      window.history.back();
    }
  }, [hasMobileNavigationRisk, isPhoneScreen, requestedReceiptId]);

  useEffect(() => {
    if (!mobilePendingProductId) {
      return;
    }
    const pendingLine = findCartLineForProduct(
      optimisticSaleLines ?? (sale?.lines as PosCartLine[] | undefined) ?? [],
      mobilePendingProductId,
    );
    if (!pendingLine) {
      return;
    }
    setMobileActiveLineId(pendingLine.id);
    setMobileLineInputMode(mobilePendingLineInputMode);
    setMobileKeypadReplaceNext(true);
    setMobilePendingProductId(null);
    setMobilePendingLineInputMode("qty");
  }, [mobilePendingLineInputMode, mobilePendingProductId, optimisticSaleLines, sale?.lines]);

  useEffect(() => {
    if (completedSaleEditIdRef.current) {
      return;
    }
    if (!activeDraft?.id || saleId || lastCompletedSale || completeMutation.isLoading) {
      return;
    }

    setLastCompletedSale(null);
    setAutoReceiptStatus("idle");
    setMobileCheckoutOpen(true);
    setDiscountEditorOpen(false);
    setCustomerSelectorOpen(false);
    setCustomerSearch("");
    setCustomerCreateOpen(false);
    setSelectedCustomer(
      activeDraft.customerName || activeDraft.customerEmail || activeDraft.customerPhone
        ? {
            id: "",
            name:
              activeDraft.customerName ??
              activeDraft.customerEmail ??
              activeDraft.customerPhone ??
              "",
            email: activeDraft.customerEmail,
            phone: activeDraft.customerPhone,
            address: activeDraft.customerAddress,
          }
        : null,
    );
    setOptimisticSaleLines(null);
    clearCartRuntimeSyncState();
    setLineInputDrafts({});
    paymentAutoFillRef.current = { saleId: null, totalKgs: null };
    setMobileComment(activeDraft.notes ?? "");
    mobileCommentHydratedSaleIdRef.current = activeDraft.id;
    setSaleId(activeDraft.id);
  }, [
    activeDraft?.customerAddress,
    activeDraft?.customerEmail,
    activeDraft?.customerName,
    activeDraft?.customerPhone,
    activeDraft?.id,
    activeDraft?.notes,
    clearCartRuntimeSyncState,
    completeMutation.isLoading,
    lastCompletedSale,
    saleId,
    setOptimisticSaleLines,
  ]);

  useSse({
    "products.updated": () => {
      void trpcUtils.products.invalidate(undefined, undefined, { cancelRefetch: false });
    },
    "assortment.updated": () => { void trpcUtils.products.invalidate(); },
    "pricing.updated": () => { void trpcUtils.products.invalidate(); },
    "inventory.updated": () => {
      void Promise.all([catalogProductsQuery.refetch()]);
    },
    "shift.opened": () => {
      void Promise.all([
        shiftQuery.refetch(),
        registersQuery.refetch(),
        activeDraftQuery.refetch(),
      ]);
    },
    "shift.closed": () => {
      void Promise.all([
        shiftQuery.refetch(),
        registersQuery.refetch(),
        activeDraftQuery.refetch(),
      ]);
    },
    "sale.completed": () => {
      void Promise.all([activeDraftQuery.refetch(), trpcUtils.pos.sales.list.invalidate()]);
    },
    "debt.settled": () => {
      void Promise.all([shiftQuery.refetch(), trpcUtils.pos.sales.list.invalidate()]);
    },
  });

  useEffect(() => {
    if (!saleIdForPaymentInit || saleTotalForPaymentInit === undefined) {
      return;
    }
    if (sellInDebt) {
      return;
    }
    const previousAutoFill = paymentAutoFillRef.current;
    setPayments((currentPayments) => {
      const next = reconcilePosPaymentDraftsForSaleTotal({
        currentPayments,
        saleId: saleIdForPaymentInit,
        totalKgs: saleTotalForPaymentInit,
        displayTotal: cartDisplayTotal,
        previousAutoFill,
      });
      return next.payments;
    });
    paymentAutoFillRef.current = {
      saleId: saleIdForPaymentInit,
      totalKgs: saleTotalForPaymentInit,
      displayTotal: cartDisplayTotal,
    };
  }, [cartDisplayTotal, saleIdForPaymentInit, saleTotalForPaymentInit, sellInDebt, setPayments]);

  useEffect(() => {
    if (completedSaleEditIdRef.current) {
      return;
    }
    if (!sale) {
      if (!hasLocalCartLines) {
        setDiscountDraft("");
        setDiscountMode("AMOUNT");
      }
      return;
    }
    if (discountEditorOpen) {
      return;
    }
    setDiscountMode("AMOUNT");
    setDiscountDraft(String(displayMoneyFromKgs(sale.discountKgs ?? 0, currencySource)));
  }, [currencySource, discountEditorOpen, hasLocalCartLines, sale?.discountKgs, sale?.id, sale]);

  useEffect(() => {
    setSaleId(null);
    setLineSearch("");
    setPayments([createDefaultPosPaymentDraft()]);
    setDiscountMode("AMOUNT");
    setDiscountDraft("");
    setDiscountEditorOpen(false);
    setSellInDebt(false);
    setDebtFullName("");
    setSelectedCustomer(null);
    setCustomerSelectorOpen(false);
    setCustomerSearch("");
    setCustomerCreateOpen(false);
    setNewCustomerEmail("");
    setNewCustomerAddress("");
    setCustomerEditOpen(false);
    setReceiptJournalOpen(false);
    setJournalDetailSaleId(null);
    setJournalReturnSaleId(null);
    setJournalReturnQtyByLine({});
    setJournalReturnNotes("");
    const deepLinkedEditSaleId = receiptEditDeepLinkRef.current?.startsWith("edit:")
      ? receiptEditDeepLinkRef.current.slice("edit:".length)
      : null;
    setJournalEditSaleId(deepLinkedEditSaleId);
    completedSaleEditHydratedRef.current = null;
    completedSaleEditIdempotencyKeyRef.current = null;
    setOptimisticSaleLines(null);
    clearCartRuntimeSyncState();
    setLineInputDrafts({});
    paymentAutoFillRef.current = { saleId: null, totalKgs: null };
    setLastCompletedSale(null);
    setAutoReceiptStatus("idle");
    setMobileCheckoutOpen(false);
    setMobileScreen("sale");
    setMobileSaleTab("document");
    setMobilePropertiesExpanded(false);
    setMobileActiveLineId(null);
    setMobilePendingProductId(null);
    setMobilePendingLineInputMode("qty");
    setMobileLineInputMode("qty");
    setMobileKeypadReplaceNext(true);
    setMobileComment("");
    mobileCommentHydratedSaleIdRef.current = null;
    autoPrintedSaleIdRef.current = null;
  }, [clearCartRuntimeSyncState, registerId, setOptimisticSaleLines, setPayments]);

  useEffect(() => {
    if (!saleId || completedSaleEditIdRef.current) {
      return;
    }
    if (!saleQuery.isFetched || saleQuery.isLoading || saleQuery.isFetching) {
      return;
    }
    if (saleQuery.data !== null) {
      return;
    }
    setSaleId(null);
    setOptimisticSaleLines(null);
    clearCartRuntimeSyncState();
    setPayments([createDefaultPosPaymentDraft()]);
    paymentAutoFillRef.current = { saleId: null, totalKgs: null };
    setMarkingInput({});
    setSelectedCustomer(null);
    setCustomerCreateOpen(false);
    setCustomerEditOpen(false);
  }, [
    clearCartRuntimeSyncState,
    saleId,
    saleQuery.data,
    saleQuery.isFetched,
    saleQuery.isFetching,
    saleQuery.isLoading,
    setOptimisticSaleLines,
    setPayments,
  ]);

  useEffect(() => {
    // The edit query shares the receipt cache with saleQuery. A completed
    // receipt loaded for correction must remain in the editable cart.
    if (completedSaleEditIdRef.current) {
      return;
    }
    if (!sale?.id || sale.status === CustomerOrderStatus.DRAFT) {
      return;
    }

    setSaleId(null);
    setOptimisticSaleLines(null);
    clearCartRuntimeSyncState();
    setLineInputDrafts({});
    setPayments([createDefaultPosPaymentDraft()]);
    paymentAutoFillRef.current = { saleId: null, totalKgs: null };
    setMarkingInput({});
    setSelectedCustomer(null);
    setCustomerCreateOpen(false);
    setCustomerEditOpen(false);
    if (sale.status === CustomerOrderStatus.COMPLETED) {
      setLastCompletedSale({
        id: sale.id,
        number: sale.number,
        kkmStatus: sale.kkmStatus,
      });
    }
  }, [clearCartRuntimeSyncState, sale, setOptimisticSaleLines, setPayments]);

  useEffect(() => {
    if (!sale?.id) {
      return;
    }
    if (saleCustomerName || saleCustomerEmail || saleCustomerPhone) {
      setSelectedCustomer((current) => ({
        id: current?.id ?? "",
        name: saleCustomerName ?? saleCustomerEmail ?? saleCustomerPhone ?? "",
        email: saleCustomerEmail,
        phone: saleCustomerPhone,
        address: saleCustomerAddress,
      }));
      return;
    }
    setSelectedCustomer(null);
  }, [sale?.id, saleCustomerAddress, saleCustomerEmail, saleCustomerName, saleCustomerPhone]);

  useEffect(() => {
    if (!sale?.id || mobileCommentHydratedSaleIdRef.current === sale.id) {
      return;
    }
    setMobileComment(sale.notes ?? "");
    mobileCommentHydratedSaleIdRef.current = sale.id;
  }, [sale?.id, sale?.notes]);

  useEffect(() => {
    if (!sale?.lines?.length) {
      setMarkingInput({});
      return;
    }
    setMarkingInput(
      Object.fromEntries(sale.lines.map((line) => [line.id, (line.markingCodes ?? []).join(", ")])),
    );
  }, [sale?.id, sale?.lines]);

  const hasOpenShift = Boolean(activeShift?.id);
  const shiftStatePending = registersQuery.isInitialLoading ||
    (!registersQuery.isError && !registerSelectionReady) ||
    (registerConfirmed &&
      (shiftQuery.isInitialLoading ||
        (shiftQuery.isFetching && !activeShift) ||
        (shiftNeedsRecheck && !shiftQuery.isError)));
  const shiftStateError = registersQuery.isError ||
    (registerConfirmed && shiftQuery.isError && !activeShift);
  const entryError = registersQuery.error ?? (registerConfirmed ? shiftQuery.error : null);
  const retryEntry = () => registersQuery.isError ? registersQuery.refetch() : shiftQuery.refetch();
  const isLineBusy =
    Boolean(cartPriceSync) ||
    discountSaving ||
    removeLineMutation.isLoading ||
    updateDiscountMutation.isLoading ||
    updateCustomerMutation.isLoading ||
    updateNotesMutation.isLoading ||
    upsertMarkingCodesMutation.isLoading ||
    cancelDraftMutation.isLoading ||
    holdDraftMutation.isLoading ||
    resumeHeldDraftMutation.isLoading;
  const totalPayment = roundMoney(
    payments.reduce((sum, payment) => {
      const amount = parseDraftNumber(payment.amount);
      if (amount === null) {
        return sum;
      }
      return sum + amount;
    }, 0),
  );
  const totalPaymentKgs =
    hasCartLines && payments.length === 1
      ? cartTotalKgs
      : roundMoney(displayMoneyToKgs(totalPayment, currencySource));
  const catalogSearchPending =
    !catalogProductsQuery.error &&
    (lineSearch.trim() !== searchTerm || catalogProductsQuery.isPreviousData);
  const productResults: PosCatalogProduct[] =
    activeStoreId && !catalogSearchPending && !catalogProductsQuery.error
      ? (catalogProductsQuery.data?.items ?? [])
      : [];
  const visibleProducts = productResults;
  const catalogTotal = catalogProductsQuery.data?.total ?? 0;
  const catalogTotalPages = Math.max(1, Math.ceil(catalogTotal / catalogPageSize));
  const productGridLoading = Boolean(
    activeStoreId &&
      !catalogProductsQuery.error &&
      (catalogSearchPending || (catalogProductsQuery.isLoading && !catalogProductsQuery.data)),
  );
  const productCategories = productCategoriesQuery.data ?? [];

  useEffect(() => {
    visibleProductsRef.current = visibleProducts;
  }, [visibleProducts]);

  useEffect(() => {
    if (catalogPage > catalogTotalPages) {
      setCatalogPage(catalogTotalPages);
    }
  }, [catalogPage, catalogTotalPages]);

  const renderCatalogPagination = () => {
    if (catalogTotalPages <= 1) {
      return null;
    }
    return (
      <div
        className="mt-3 flex items-center justify-between gap-3 border-t border-border pt-3 text-sm text-muted-foreground"
        data-testid="pos-catalog-pagination"
      >
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setCatalogPage((current) => Math.max(1, current - 1))}
          disabled={catalogPage <= 1 || catalogProductsQuery.isFetching}
        >
          {tCommon("back")}
        </Button>
        <span>
          {catalogPage} / {catalogTotalPages} · {catalogTotal}
        </span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setCatalogPage((current) => Math.min(catalogTotalPages, current + 1))}
          disabled={catalogPage >= catalogTotalPages || catalogProductsQuery.isFetching}
        >
          {t("sell.nextPage")}
        </Button>
      </div>
    );
  };

  const getCurrentCartLines = useCallback(
    () => optimisticSaleLinesRef.current ?? (sale?.lines as PosCartLine[] | undefined) ?? [],
    [sale?.lines],
  );

  const resolveRemoteLineId = useCallback(
    (lineId: string) => {
      const rememberedRemoteLineId = optimisticLineServerIdsRef.current[lineId];
      if (rememberedRemoteLineId) {
        return rememberedRemoteLineId;
      }

      const line = getCurrentCartLines().find((item) => item.id === lineId);
      if (line?.serverLineId) {
        return line.serverLineId;
      }
      if (line && !isOptimisticLineId(line.id)) {
        return line.id;
      }
      return isOptimisticLineId(lineId) ? null : lineId;
    },
    [getCurrentCartLines],
  );

  const applyOptimisticAdd = useCallback(
    (product: PosCartProduct, options: { incrementExisting?: boolean } = {}) => {
      setOptimisticSaleLines((current) => {
        const baseLines = current ?? getCurrentCartLines();
        const existingLine = findCartLineForProduct(baseLines, product.id, product.variantId ?? "BASE");
        const existingIndex = existingLine ? baseLines.indexOf(existingLine) : -1;

        if (existingIndex >= 0) {
          if (options.incrementExisting === false) {
            return baseLines;
          }
          return baseLines.map((line, index) =>
            index === existingIndex ? recalculateCartLine(line, { qty: roundQuantity(line.qty + 1) }) : line,
          );
        }

        return [...baseLines, buildOptimisticLine(product)];
      });
    },
    [getCurrentCartLines, setOptimisticSaleLines],
  );

  const patchOptimisticLine = useCallback(
    (lineId: string, patch: PendingLinePatch) => {
      setOptimisticSaleLines((current) => {
        const baseLines = current ?? getCurrentCartLines();
        return baseLines.map((line) =>
          line.id === lineId ? recalculateCartLine(line, patch) : line,
        );
      });
    },
    [getCurrentCartLines, setOptimisticSaleLines],
  );

  const markLineSyncPending = useCallback(
    (lineId: string) => {
      if (lineSyncPendingRef.current.has(lineId)) {
        return;
      }
      lineSyncPendingRef.current.add(lineId);
      beginCartSync();
    },
    [beginCartSync],
  );

  const releaseLineSyncPending = useCallback(
    (lineId: string) => {
      if (!lineSyncPendingRef.current.has(lineId)) {
        return;
      }
      lineSyncPendingRef.current.delete(lineId);
      endCartSync();
    },
    [endCartSync],
  );

  const releaseUnresolvableLineSync = useCallback(
    (lineId: string) => {
      const line = getCurrentCartLines().find((item) => item.id === lineId);
      const productId = line ? getCartLineProductId(line) : null;
      if (productId && pendingAddProductIdsRef.current.has(productId)) {
        return false;
      }

      delete lineSyncDraftsRef.current[lineId];
      releaseLineSyncPending(lineId);
      return true;
    },
    [getCurrentCartLines, releaseLineSyncPending],
  );

  const flushLineSync = useCallback(
    (lineId: string) => {
      if (lineSyncInFlightRef.current.has(lineId)) {
        return;
      }

      const remoteLineId = resolveRemoteLineId(lineId);
      if (!remoteLineId) {
        releaseUnresolvableLineSync(lineId);
        return;
      }

      const patch = lineSyncDraftsRef.current[lineId];
      if (!patch) {
        releaseLineSyncPending(lineId);
        return;
      }

      delete lineSyncDraftsRef.current[lineId];
      lineSyncInFlightRef.current.add(lineId);
      const cartSessionVersion = cartSessionVersionRef.current;

      const syncPromise = (async () => {
        let shouldReleasePending = true;
        try {
          await updateLineMutation.mutateAsync({ lineId: remoteLineId, ...patch });
        } catch {
          if (cartSessionVersionRef.current !== cartSessionVersion) {
            shouldReleasePending = false;
            return;
          }
          lineSyncDraftsRef.current[lineId] = {
            ...patch,
            ...lineSyncDraftsRef.current[lineId],
          };
          shouldReleasePending = false;
        } finally {
          if (cartSessionVersionRef.current !== cartSessionVersion) {
            return;
          }
          lineSyncInFlightRef.current.delete(lineId);
          if (lineSyncDraftsRef.current[lineId] && shouldReleasePending) {
            lineSyncTimersRef.current[lineId] = window.setTimeout(() => {
              delete lineSyncTimersRef.current[lineId];
              flushLineSync(lineId);
            }, 0);
            return;
          }
          releaseLineSyncPending(lineId);
        }
      })();
      void trackCartSyncPromise(syncPromise);
    },
    [
      releaseLineSyncPending,
      releaseUnresolvableLineSync,
      resolveRemoteLineId,
      trackCartSyncPromise,
      updateLineMutation,
    ],
  );

  const scheduleLineSync = useCallback(
    (lineId: string, patch: PendingLinePatch) => {
      if (completedSaleEditIdRef.current) {
        return;
      }
      lineSyncDraftsRef.current[lineId] = {
        ...lineSyncDraftsRef.current[lineId],
        ...patch,
      };
      markLineSyncPending(lineId);

      const existingTimer = lineSyncTimersRef.current[lineId];
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      lineSyncTimersRef.current[lineId] = window.setTimeout(() => {
        delete lineSyncTimersRef.current[lineId];
        flushLineSync(lineId);
      }, 180);
    },
    [flushLineSync, markLineSyncPending],
  );

  const ensureSaleDraftId = useCallback(async () => {
    const existingSaleId = saleId ?? activeDraft?.id ?? null;
    if (existingSaleId) {
      setSaleId(existingSaleId);
      return existingSaleId;
    }

    const cartSessionVersion = cartSessionVersionRef.current;
    if (!draftCreationRef.current) {
      draftCreationRef.current = createDraftMutation
        .mutateAsync({
          registerId,
          priceMode,
          saleChannel: saleChannel.get() ?? "IN_STORE",
          customerId: selectedCustomer?.id || undefined,
          customerName:
            selectedCustomer && !selectedCustomer.id ? selectedCustomer.name : undefined,
          customerEmail:
            selectedCustomer && !selectedCustomer.id ? selectedCustomer.email : undefined,
          customerPhone:
            selectedCustomer && !selectedCustomer.id ? selectedCustomer.phone : undefined,
          customerAddress:
            selectedCustomer && !selectedCustomer.id ? selectedCustomer.address : undefined,
          notes: isPhoneScreen === true ? mobileComment.trim() || undefined : undefined,
        })
        .then((draft) => { saleChannel.adopt(draft.id); return { id: draft.id }; })
        .finally(() => {
          draftCreationRef.current = null;
        });
    }

    const draft = await draftCreationRef.current;
    if (cartSessionVersionRef.current !== cartSessionVersion) {
      return draft.id;
    }
    setSaleId(draft.id);
    return draft.id;
  }, [activeDraft?.id, createDraftMutation, isPhoneScreen, mobileComment, priceMode, registerId, saleId, saleChannel, selectedCustomer]);

  const handleAddLine = useCallback(
    async (
      productId: string,
      product?: PosCartProduct,
      options: { refocusSearch?: boolean; incrementExisting?: boolean; variantId?: string | null; variantName?: string | null; forceVariantChoice?: boolean } = {},
    ): Promise<boolean> => {
      if (!registerId || cartPriceSyncRef.current || discountSavingRef.current) {
        return false;
      }

      if (pendingAddProductIdsRef.current.has(productId)) {
        return true;
      }

      const cartSessionVersion = cartSessionVersionRef.current;
      let productForCart =
        product ??
        visibleProductsRef.current.find((visibleProduct) => visibleProduct.id === productId);
      const selectedVariantId =
        options.variantId === undefined && !options.forceVariantChoice && productForCart &&
        canDirectlyAddPosBaseProduct(productForCart)
          ? null
          : options.variantId;
      if (selectedVariantId === undefined && productForCart?.variantCount) {
        try {
          const detail = await trpcUtils.products.getById.fetch({ productId });
          setVariantChoice({ product: productForCart, variants: (detail?.variants ?? []).filter(variant => variant.isActive) });
          setMobilePendingProductId(null);
        } catch (error) { toast({ variant: "error", description: error instanceof Error && tErrors.has(error.message) ? tErrors(error.message) : tErrors("unexpectedError") }); }
        return false;
      }
      const variantKey = selectedVariantId ?? "BASE";
      if (productForCart) productForCart = { ...productForCart, variantId: selectedVariantId, variantName: options.variantName };
      const optimisticLineId = optimisticLineIdForProduct(productId, variantKey);
      const linesBeforeOptimisticAdd = getCurrentCartLines();
      const existingLineBeforeAdd = productForCart
        ? findCartLineForProduct(linesBeforeOptimisticAdd, productId, variantKey)
        : null;
      const shouldIncrementExisting = options.incrementExisting ?? true;
      if (productForCart) {
        applyOptimisticAdd(productForCart, { incrementExisting: shouldIncrementExisting });
        setLastCompletedSale(null);
        setAutoReceiptStatus("idle");
        setMobileCheckoutOpen(true);
        if (options.refocusSearch) {
          focusLineSearchInput();
        }
      }

      if (completedSaleEditIdRef.current) {
        return Boolean(productForCart);
      }

      if (existingLineBeforeAdd) {
        if (!shouldIncrementExisting) {
          return true;
        }
        const localLineId = existingLineBeforeAdd?.id ?? optimisticLineId;
        const nextQty = roundQuantity((existingLineBeforeAdd?.qty ?? 0) + 1);
        if (nextQty > 0) {
          scheduleLineSync(localLineId, { qty: nextQty });
        }
        return true;
      }

      beginCartSync();
      pendingAddProductIdsRef.current.add(productId);
      let targetSaleId: string | null = null;
      try {
        targetSaleId = await ensureSaleDraftId();
        if (cartSessionVersionRef.current !== cartSessionVersion) {
          return false;
        }
        setSaleId(targetSaleId);
        const currentLineBeforeServerAdd = findCartLineForProduct(getCurrentCartLines(), productId, variantKey);
        if (
          !shouldIncrementExisting &&
          currentLineBeforeServerAdd &&
          (currentLineBeforeServerAdd.serverLineId ||
            !isOptimisticLineId(currentLineBeforeServerAdd.id))
        ) {
          return true;
        }

        const updatedLine = await trackCartSyncPromise(
          addLineMutation.mutateAsync({
            saleId: targetSaleId,
            productId,
            variantId: selectedVariantId,
            qty: 1,
          }),
        );
        if (cartSessionVersionRef.current !== cartSessionVersion) {
          return true;
        }

        const currentLocalLine = findCartLineForProduct(
          optimisticSaleLinesRef.current ?? [],
          productId,
          variantKey,
        );
        const localLineId = currentLocalLine?.id ?? optimisticLineId;
        optimisticLineServerIdsRef.current[localLineId] = updatedLine.id;
        const lineWasRemoved =
          removedOptimisticLineIdsRef.current.has(localLineId) || !currentLocalLine;

        if (lineWasRemoved) {
          removedOptimisticLineIdsRef.current.delete(localLineId);
          delete optimisticLineServerIdsRef.current[localLineId];
          await trackCartSyncPromise(removeLineMutation.mutateAsync({ lineId: updatedLine.id }));
          return true;
        }

        setOptimisticSaleLines((current) =>
          current
            ? current.map((line) => {
                if (line.id !== localLineId) {
                  return line;
                }
                return {
                  ...line,
                  serverLineId: updatedLine.id,
                  productId: updatedLine.productId,
                  variantId: updatedLine.variantId,
                  variantKey: updatedLine.variantKey,
                  unitPriceKgs: lineSyncDraftsRef.current[localLineId]?.unitPriceKgs ?? updatedLine.unitPriceKgs,
                  lineTotalKgs: roundMoney((lineSyncDraftsRef.current[localLineId]?.unitPriceKgs ?? updatedLine.unitPriceKgs) * line.qty),
                  manualPrice: lineSyncDraftsRef.current[localLineId]?.unitPriceKgs !== undefined || updatedLine.manualPrice,
                };
              })
            : current,
        );

        const localLine = optimisticSaleLinesRef.current?.find((line) => line.id === localLineId);
        const patch: PendingLinePatch = {};
        if (localLine?.qty && localLine.qty !== updatedLine.qty) {
          patch.qty = localLine.qty;
        }
        const manualDraftPrice = lineSyncDraftsRef.current[localLineId]?.unitPriceKgs;
        if (manualDraftPrice !== undefined) patch.unitPriceKgs = manualDraftPrice;
        if (patch.qty !== undefined || patch.unitPriceKgs !== undefined) {
          scheduleLineSync(localLineId, patch);
        } else {
          flushLineSync(localLineId);
        }

        return true;
      } catch {
        if (cartSessionVersionRef.current !== cartSessionVersion) {
          return false;
        }
        if (productForCart && !existingLineBeforeAdd) {
          setOptimisticSaleLines((current) => {
            if (!current) {
              return current;
            }
            const currentLine = findCartLineForProduct(current, productId, variantKey);
            if (!currentLine || currentLine.serverLineId) {
              return current;
            }
            delete optimisticLineServerIdsRef.current[currentLine.id];
            delete lineSyncDraftsRef.current[currentLine.id];
            releaseLineSyncPending(currentLine.id);
            removedOptimisticLineIdsRef.current.delete(currentLine.id);
            return current.filter((line) => line.id !== currentLine.id);
          });
        }
        // handled by mutation onError
        return false;
      } finally {
        pendingAddProductIdsRef.current.delete(productId);
        endCartSync();
      }
    },
    [
      trpcUtils.products.getById,
      tErrors,
      toast,
      addLineMutation,
      applyOptimisticAdd,
      beginCartSync,
      endCartSync,
      ensureSaleDraftId,
      flushLineSync,
      focusLineSearchInput,
      getCurrentCartLines,
      registerId,
      releaseLineSyncPending,
      removeLineMutation,
      scheduleLineSync,
      setOptimisticSaleLines,
      trackCartSyncPromise,
    ],
  );

  useEffect(() => {
    if (!hasOpenShift) {
      return;
    }
    focusLineSearchInput();
  }, [focusLineSearchInput, hasOpenShift]);

  const handleScanResolved = useCallback(
    async (result: ScanResolvedResult): Promise<boolean> => {
      if (cartPriceSyncRef.current) return false;
      if (result.kind === "notFound") {
        toast({ variant: "info", description: t("sell.noSearchResults") });
        return false;
      }
      if (result.kind === "multiple") {
        return true;
      }
      const scannedProduct: PosCartProduct = result.item;
      const visibleProduct = visibleProductsRef.current.find((product) => product.id === result.item.id);
      // Barcode lookup returns total stock. Reuse only the already-loaded, same-store
      // catalog row when it also matches the current scan's stock and variant count.
      const canUseVisibleBase =
        scannedProduct.variantId === undefined &&
        Boolean(scannedProduct.variantCount) &&
        activeStoreId !== undefined &&
        visibleProduct !== undefined &&
        visibleProduct.variantCount === scannedProduct.variantCount &&
        visibleProduct.onHandQty === result.item.onHandQty &&
        visibleProduct.inventorySnapshots?.every((snapshot) => snapshot.storeId === activeStoreId) &&
        canDirectlyAddPosBaseProduct(visibleProduct);
      return trackCartSyncPromise(
        handleAddLine(result.item.id, result.item, {
          refocusSearch: true,
          variantId: canUseVisibleBase ? null : scannedProduct.variantId,
        }),
      );
    },
    [activeStoreId, handleAddLine, t, toast, trackCartSyncPromise],
  );

  const handlePhotoProductSelect = async (productId: string) => {
    if (!activeStoreId || !hasOpenShift || cartPriceSyncRef.current) return;

    const cartSessionVersion = cartSessionVersionRef.current;
    try {
      const catalog = await trpcUtils.products.list.fetch({
        productId,
        storeId: activeStoreId,
        priceMode: posToolsQuery.data?.priceTypesEnabled ? priceMode : undefined,
        pageSize: 1,
      });
      if (cartSessionVersionRef.current !== cartSessionVersion) return;
      const product = catalog.items.find((item) => item.id === productId);
      if (!product) {
        toast({ variant: "info", description: t("sell.noSearchResults") });
        return;
      }
      const added = await trackCartSyncPromise(
        handleAddLine(productId, product, { refocusSearch: true }),
      );
      if (added && isPhoneScreen && cartSessionVersionRef.current === cartSessionVersion) {
        setMobileScreen("sale");
        setMobileSaleTab("document");
      }
    } catch {
      if (cartSessionVersionRef.current === cartSessionVersion) {
        toast({ variant: "error", description: tErrors("unexpectedError") });
      }
    }
  };

  useEffect(() => {
    return () => {
      if (keyboardScanResetTimerRef.current !== null) {
        window.clearTimeout(keyboardScanResetTimerRef.current);
      }
      Object.values(lineSyncTimersRef.current).forEach((timer) => window.clearTimeout(timer));
      lineSyncTimersRef.current = {};
    };
  }, []);

  useEffect(() => {
    if (!hasOpenShift || loyaltyOpen || transferOpen || variantChoice || priceConfirmation || cartPriceSync || photoPreview || typeof window === "undefined") {
      return;
    }

    const resetKeyboardScanBuffer = () => {
      keyboardScanBufferRef.current = "";
      if (keyboardScanResetTimerRef.current !== null) {
        window.clearTimeout(keyboardScanResetTimerRef.current);
        keyboardScanResetTimerRef.current = null;
      }
    };

    const scheduleKeyboardScanReset = () => {
      if (keyboardScanResetTimerRef.current !== null) {
        window.clearTimeout(keyboardScanResetTimerRef.current);
      }
      keyboardScanResetTimerRef.current = window.setTimeout(() => {
        keyboardScanBufferRef.current = "";
        keyboardScanResetTimerRef.current = null;
      }, keyboardScanResetMs);
    };

    const handleGlobalScannerInput = (event: KeyboardEvent) => {
      if (cartPriceSyncRef.current) return;
      if (event.defaultPrevented || event.isComposing) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (document.activeElement === lineSearchInputRef.current) {
        return;
      }
      if (document.activeElement?.closest('[role="dialog"]')) {
        resetKeyboardScanBuffer();
        return;
      }
      if (isEditableElement(event.target)) {
        return;
      }

      if (event.key.length === 1) {
        keyboardScanBufferRef.current = `${keyboardScanBufferRef.current}${event.key}`.slice(
          -keyboardScanMaxLength,
        );
        scheduleKeyboardScanReset();
        return;
      }

      if (event.key === "Backspace") {
        keyboardScanBufferRef.current = keyboardScanBufferRef.current.slice(0, -1);
        scheduleKeyboardScanReset();
        return;
      }

      const trigger = shouldSubmitFromKey({
        key: event.key,
        supportsTabSubmit: true,
        tabSubmitMinLength: 1,
        normalizedValue: normalizeScanValue(keyboardScanBufferRef.current),
      });

      if (!trigger) {
        if (event.key === "Escape") {
          resetKeyboardScanBuffer();
        }
        return;
      }

      const rawScanValue = keyboardScanBufferRef.current;
      const normalizedScanValue = normalizeScanValue(rawScanValue);
      if (!normalizedScanValue || keyboardScanSubmittingRef.current) {
        resetKeyboardScanBuffer();
        return;
      }

      event.preventDefault();
      keyboardScanSubmittingRef.current = true;
      setLineSearch(rawScanValue);

      void (async () => {
        try {
          const lookup = await trpcUtils.products.lookupScan.fetch({ q: normalizedScanValue });
          const resolved = resolveScanResult({
            context: "pos",
            trigger,
            query: normalizedScanValue,
            lookup,
          });
          await handleScanResolved(resolved);
        } catch {
          toast({ variant: "error", description: tErrors("unexpectedError") });
        } finally {
          keyboardScanSubmittingRef.current = false;
          resetKeyboardScanBuffer();
        }
      })();
    };

    window.addEventListener("keydown", handleGlobalScannerInput);
    return () => {
      window.removeEventListener("keydown", handleGlobalScannerInput);
      resetKeyboardScanBuffer();
    };
  }, [hasOpenShift, loyaltyOpen, transferOpen, variantChoice, priceConfirmation, cartPriceSync, photoPreview, handleScanResolved, tErrors, toast, trpcUtils.products.lookupScan]);

  const handleUpdateQty = (lineId: string, raw: string) => {
    if (cartPriceSyncRef.current || discountSavingRef.current) return;
    setLineInputDrafts((current) => ({
      ...current,
      [lineId]: { ...current[lineId], qty: raw },
    }));

    const qty = parseQuantity(raw);
    if (qty === null || qty <= 0) {
      return;
    }

    const line = getCurrentCartLines().find(item => item.id === lineId);
    if (line?.product.baseUnit && !isValidQuantity(qty, line.product.baseUnit.quantityPrecision)) return;
    patchOptimisticLine(lineId, { qty });
    scheduleLineSync(lineId, { qty });
  };

  const handleQtyBlur = (line: PosCartLine) => {
    if (cartPriceSyncRef.current) return;
    const raw = lineInputDrafts[line.id]?.qty ?? String(line.qty);
    const qty = parseQuantity(raw);
    if (qty === null || qty <= 0 || !isValidQuantity(qty, line.product.baseUnit?.quantityPrecision ?? 0)) {
      setLineInputDrafts((current) => ({
        ...current,
        [line.id]: { ...current[line.id], qty: String(line.qty) },
      }));
      return;
    }

    setLineInputDrafts((current) => ({
      ...current,
      [line.id]: { ...current[line.id], qty: String(qty) },
    }));
  };

  const formatSaleMoneyDraft = (amountKgs: number) => {
    const amount = displayMoneyFromKgs(amountKgs, currencySource);
    return Number.isFinite(amount) ? Number(amount.toFixed(6)).toString() : "";
  };

  const parseSaleMoneyDraft = (raw: string) => {
    return parseDraftNumber(raw);
  };

  const handleUpdateLinePrice = (lineId: string, raw: string) => {
    if (cartPriceSyncRef.current || discountSavingRef.current) return;
    setLineInputDrafts((current) => ({
      ...current,
      [lineId]: { ...current[lineId], price: raw },
    }));

    const amount = parseSaleMoneyDraft(raw);
    if (amount === null) {
      return;
    }

    const unitPriceKgs = roundMoney(displayMoneyToKgs(amount, currencySource));
    patchOptimisticLine(lineId, { unitPriceKgs });
    setOptimisticSaleLines(current => current?.map(line => line.id === lineId ? { ...line, manualPrice: true } : line) ?? null);
    scheduleLineSync(lineId, { unitPriceKgs });
  };

  const handleLinePriceBlur = (line: PosCartLine) => {
    if (cartPriceSyncRef.current || discountSavingRef.current) return;
    if (lineInputDrafts[line.id]?.price === undefined) return;
    const raw = lineInputDrafts[line.id]?.price ?? formatSaleMoneyDraft(line.unitPriceKgs);
    const amount = parseSaleMoneyDraft(raw);
    if (amount === null) {
      toast({ variant: "error", description: t("sell.invalidAmount") });
      setLineInputDrafts((current) => ({
        ...current,
        [line.id]: { ...current[line.id], price: formatSaleMoneyDraft(line.unitPriceKgs) },
      }));
      return;
    }

    const unitPriceKgs = roundMoney(displayMoneyToKgs(amount, currencySource));
    patchOptimisticLine(line.id, { unitPriceKgs });
    scheduleLineSync(line.id, { unitPriceKgs });
    setLineInputDrafts((current) => ({
      ...current,
      [line.id]: { ...current[line.id], price: formatSaleMoneyDraft(unitPriceKgs) },
    }));
  };

  const handleRemoveLine = async (lineId: string) => {
    if (cartPriceSyncRef.current || discountSavingRef.current) return;
    const currentLines = getCurrentCartLines();
    const lineToRemove = currentLines.find((line) => line.id === lineId);
    if (!lineToRemove) {
      return;
    }

    setOptimisticSaleLines(currentLines.filter((line) => line.id !== lineId));
    setLineInputDrafts((current) => {
      if (!current[lineId]) {
        return current;
      }
      const next = { ...current };
      delete next[lineId];
      return next;
    });

    if (completedSaleEditIdRef.current) {
      return;
    }

    const remoteLineId = resolveRemoteLineId(lineId);
    if (!remoteLineId) {
      removedOptimisticLineIdsRef.current.add(lineId);
      return;
    }

    const cartSessionVersion = cartSessionVersionRef.current;
    const rememberedRemoteLineId = optimisticLineServerIdsRef.current[lineId];
    delete optimisticLineServerIdsRef.current[lineId];
    beginCartSync();
    try {
      await trackCartSyncPromise(removeLineMutation.mutateAsync({ lineId: remoteLineId }));
    } catch {
      if (cartSessionVersionRef.current !== cartSessionVersion) {
        return;
      }
      if (rememberedRemoteLineId) {
        optimisticLineServerIdsRef.current[lineId] = rememberedRemoteLineId;
      }
      setOptimisticSaleLines(currentLines);
      // handled by mutation onError
    } finally {
      endCartSync();
    }
  };

  const discountUpdateInput = (subtotalKgs: number, discountKgs: number, raw = discountDraft, mode = discountMode) => ({
    expectedSubtotalKgs: subtotalKgs,
    ...(mode === "PERCENTAGE"
      ? { discountPercentage: Number(raw.replace(/\s+/g, "").replace(",", ".")) }
      : { discountKgs }),
  });
  const handleUpdateDiscount = async (rawOverride?: string) => {
    if (!getCurrentCartLines().length || cartPriceSyncRef.current || discountSavingRef.current || completeSubmitInFlightRef.current) {
      return false;
    }
    const raw = rawOverride ?? discountDraft;
    const mode = rawOverride === undefined ? discountMode : "AMOUNT";
    const cartSessionVersion = cartSessionVersionRef.current;
    discountSavingRef.current = true;
    setDiscountSaving(true);
    try {
      // The first product is shown optimistically while its receipt is created.
      // Wait for that same receipt before saving the cashier's discount.
      const targetSaleId = saleId ?? await ensureSaleDraftId();
      if (!completedSaleEditIdRef.current) {
        try {
          await flushAllPendingCartSync();
        } catch {
          toast({ variant: "error", description: tErrors("posDraftStale") });
          return false;
        }
      }
      if (cartSessionVersionRef.current !== cartSessionVersion) return false;
      const subtotalKgs = calculateCartSubtotalKgs(getCurrentCartLines());
      const calculation = calculatePosReceiptDiscount({ raw, mode, subtotalKgs, currencySource });
      if (calculation.status !== "ok") {
        toast({ variant: "error", description: t(calculation.status === "invalid" ? "sell.discountInvalid" : mode === "PERCENTAGE" ? "sell.discountPercentageTooLarge" : "sell.discountTooLarge") });
        return false;
      }
      const { discountKgs } = calculation;
      if (
        completedSaleEditIdRef.current ||
        (mode === "AMOUNT" && rawOverride === undefined && Math.abs(discountKgs - (sale?.discountKgs ?? 0)) < 0.009)
      ) {
        setDiscountMode("AMOUNT");
        setDiscountDraft(String(displayMoneyFromKgs(discountKgs, currencySource)));
        return true;
      }
      const updatedDiscount = await updateDiscountMutation.mutateAsync({
        saleId: targetSaleId,
        ...discountUpdateInput(subtotalKgs, discountKgs, raw, mode),
      });
      if (cartSessionVersionRef.current !== cartSessionVersion) return false;
      trpcUtils.pos.sales.get.setData({ saleId: targetSaleId }, (currentSale) =>
        currentSale
          ? {
              ...currentSale,
              subtotalKgs: updatedDiscount.subtotalKgs,
              discountKgs: updatedDiscount.discountKgs,
              totalKgs: updatedDiscount.totalKgs,
            }
          : currentSale,
      );
      setDiscountMode("AMOUNT");
      setDiscountDraft(String(displayMoneyFromKgs(updatedDiscount.discountKgs, currencySource)));
      await trpcUtils.pos.sales.get.invalidate({ saleId: targetSaleId });
      return true;
    } catch {
      // handled by mutation onError
      return false;
    } finally {
      discountSavingRef.current = false;
      setDiscountSaving(false);
    }
  };

  const toggleDesktopDiscountEditor = async () => {
    if (discountSavingRef.current || completeSubmitInFlightRef.current) return;
    if (!discountEditorOpen) {
      setDiscountEditorOpen(true);
      return;
    }
    if (await handleUpdateDiscount()) {
      setDiscountEditorOpen(false);
    }
  };

  const handleRemoveSaleDiscount = async () => {
    if (await handleUpdateDiscount("0")) {
      setDiscountEditorOpen(false);
    }
  };

  const handleSaveMarkingCodes = async (lineId: string) => {
    if (!saleId) {
      return;
    }
    const value = markingInput[lineId] ?? "";
    const codes = value
      .split(/[\n,;]+/g)
      .map((item) => item.trim())
      .filter(Boolean);
    try {
      await upsertMarkingCodesMutation.mutateAsync({
        saleId,
        lineId,
        codes,
      });
      await trpcUtils.pos.sales.get.invalidate({ saleId });
    } catch {
      // handled by mutation onError
    }
  };

  const handleSelectCustomer = async (customer: PosCustomerSelection) => {
    const previousCustomer = selectedCustomer;
    setSelectedCustomer(customer);
    setCustomerSelectorOpen(false);
    setCustomerSearch("");
    setCustomerCreateOpen(false);

    const targetSaleId = saleId ?? activeDraft?.id ?? null;
    if (!targetSaleId || completedSaleEditIdRef.current) {
      return;
    }

    try {
      await updateCustomerMutation.mutateAsync({
        saleId: targetSaleId,
        customerId: customer.id,
      });
    } catch {
      setSelectedCustomer(previousCustomer);
    }
  };

  const handleClearCustomer = async () => {
    const previousCustomer = selectedCustomer;
    setSelectedCustomer(null);
    setCustomerSelectorOpen(false);
    setCustomerSearch("");
    setCustomerCreateOpen(false);
    setCustomerEditOpen(false);

    const targetSaleId = saleId ?? activeDraft?.id ?? null;
    if (!targetSaleId || completedSaleEditIdRef.current) {
      return;
    }

    try {
      await updateCustomerMutation.mutateAsync({
        saleId: targetSaleId,
        customerId: null,
      });
    } catch {
      setSelectedCustomer(previousCustomer);
    }
  };

  const handleCreateCustomer = async () => {
    if (!activeStoreId || createCustomerMutation.isLoading) {
      return;
    }
    const name = newCustomerName.trim().replace(/\s+/g, " ");
    const email = newCustomerEmail.trim().toLowerCase();
    const phone = newCustomerPhone.trim();
    const address = newCustomerAddress.trim();
    const phoneDigits = phone.replace(/\D/g, "");
    if (!name) {
      toast({ variant: "error", description: t("sell.customerNameRequired") });
      return;
    }
    if (!email && !phoneDigits) {
      toast({ variant: "error", description: t("sell.customerContactRequired") });
      return;
    }
    if (!isValidOptionalCustomerPhone(phone)) {
      toast({ variant: "error", description: tErrors("customerPhoneInvalid") });
      return;
    }
    if (!isValidOptionalCustomerAddress(address)) {
      toast({ variant: "error", description: tErrors("customerAddressInvalid") });
      return;
    }

    try {
      const result = await createCustomerMutation.mutateAsync({
        storeId: activeStoreId,
        name,
        phone: phone || null,
        email: email || null,
        address: address || null,
      });
      const customer = result.customer;
      setNewCustomerName("");
      setNewCustomerEmail("");
      setNewCustomerPhone("");
      setNewCustomerAddress("");
      setCustomerCreateOpen(false);
      await trpcUtils.pos.customers.search.invalidate();
      await handleSelectCustomer({
        id: customer.id,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        address: customer.address,
      });
    } catch {
      // handled by mutation onError
    }
  };

  const openCustomerEdit = () => {
    if (!selectedCustomer?.id) {
      toast({ variant: "error", description: t("sell.customerEditUnavailable") });
      return;
    }
    setCustomerEditName(selectedCustomer.name);
    setCustomerEditEmail(selectedCustomer.email ?? "");
    setCustomerEditPhone(selectedCustomer.phone ?? "");
    setCustomerEditAddress(selectedCustomer.address ?? "");
    setCustomerEditOpen(true);
  };

  const handleUpdateSelectedCustomer = async () => {
    if (!selectedCustomer?.id || updateCustomerProfileMutation.isLoading) {
      return;
    }
    const name = customerEditName.trim().replace(/\s+/g, " ");
    const email = customerEditEmail.trim().toLowerCase();
    const phone = customerEditPhone.trim();
    const address = customerEditAddress.trim();
    const phoneDigits = phone.replace(/\D/g, "");
    if (!name) {
      toast({ variant: "error", description: t("sell.customerNameRequired") });
      return;
    }
    if (!email && !phoneDigits) {
      toast({ variant: "error", description: t("sell.customerContactRequired") });
      return;
    }
    if (!isValidOptionalCustomerPhone(phone) && phone !== (selectedCustomer.phone?.trim() ?? "")) {
      toast({ variant: "error", description: tErrors("customerPhoneInvalid") });
      return;
    }
    if (
      !isValidOptionalCustomerAddress(address) &&
      address !== (selectedCustomer.address?.trim() ?? "")
    ) {
      toast({ variant: "error", description: tErrors("customerAddressInvalid") });
      return;
    }

    const previousCustomer = selectedCustomer;
    try {
      const customer = await updateCustomerProfileMutation.mutateAsync({
        customerId: selectedCustomer.id,
        name,
        email: email || null,
        phone: phone || null,
        address: address || null,
      });
      const nextCustomer: PosCustomerSelection = {
        id: customer.id,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        address: customer.address,
      };
      setSelectedCustomer(nextCustomer);

      const targetSaleId = saleId ?? activeDraft?.id ?? null;
      if (targetSaleId && !completedSaleEditIdRef.current) {
        await updateCustomerMutation.mutateAsync({
          saleId: targetSaleId,
          customerId: customer.id,
        });
      }

      setCustomerEditOpen(false);
      await trpcUtils.pos.customers.search.invalidate();
    } catch {
      setSelectedCustomer(previousCustomer);
    }
  };

  const flushPendingLineSyncs = useCallback(async () => {
    const pendingEntries = Object.entries(lineSyncDraftsRef.current);
    if (!pendingEntries.length) {
      return;
    }
    const cartSessionVersion = cartSessionVersionRef.current;

    Object.values(lineSyncTimersRef.current).forEach((timer) => window.clearTimeout(timer));
    lineSyncTimersRef.current = {};

    await Promise.all(
      pendingEntries.map(async ([localLineId, patch]) => {
        const remoteLineId = resolveRemoteLineId(localLineId);
        if (!remoteLineId) {
          releaseUnresolvableLineSync(localLineId);
          return;
        }

        delete lineSyncDraftsRef.current[localLineId];
        try {
          await trackCartSyncPromise(
            updateLineMutation.mutateAsync({ lineId: remoteLineId, ...patch }),
          );
        } catch (error) {
          if (cartSessionVersionRef.current !== cartSessionVersion) {
            return;
          }
          lineSyncDraftsRef.current[localLineId] = {
            ...patch,
            ...lineSyncDraftsRef.current[localLineId],
          };
          throw error;
        } finally {
          if (cartSessionVersionRef.current !== cartSessionVersion) {
            return;
          }
          releaseLineSyncPending(localLineId);
        }
      }),
    );
  }, [
    releaseLineSyncPending,
    releaseUnresolvableLineSync,
    resolveRemoteLineId,
    trackCartSyncPromise,
    updateLineMutation,
  ]);

  const flushAllPendingCartSync = useCallback(async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await waitForCartSync();
      await flushPendingLineSyncs();
      await waitForCartSync();
      if (!Object.keys(lineSyncDraftsRef.current).length) {
        return;
      }
    }

    await waitForCartSync();
    await flushPendingLineSyncs();
    await waitForCartSync();
    if (Object.keys(lineSyncDraftsRef.current).length) {
      throw new Error("posCartSyncPending");
    }
  }, [flushPendingLineSyncs, waitForCartSync]);

  const persistMobileComment = async (targetSaleId: string) => {
    if (isPhoneScreen !== true) {
      return;
    }
    if (completedSaleEditIdRef.current === targetSaleId) {
      return;
    }
    const notes = mobileComment.trim() || null;
    const persistedNotes = sale?.id === targetSaleId ? sale.notes?.trim() || null : null;
    if (notes === persistedNotes) {
      return;
    }
    await updateNotesMutation.mutateAsync({ saleId: targetSaleId, notes });
    mobileCommentHydratedSaleIdRef.current = targetSaleId;
  };

  const handleConfirmedCompletion = async (result: {
    id: string;
    number: string;
    kkmStatus: "NOT_SENT" | "SENT" | "FAILED";
  }) => {
    resetCompletedSaleUi(result);
    clearCartRuntimeSyncState();
    void Promise.all([
      shiftQuery.refetch(),
      activeDraftQuery.refetch(),
      trpcUtils.pos.sales.list.invalidate(),
    ]).catch(() => undefined);
  };

  const reconcileCompletionFailure = async (targetSaleId: string) => {
    let activeDraftId: string | null = null;
    try {
      const activeResult = await activeDraftQuery.refetch();
      activeDraftId = activeResult.data?.id ?? null;
    } catch {
      // Preserve the local cart if the active-draft refresh is unavailable.
    }

    const candidateIds = Array.from(
      new Set([targetSaleId, activeDraftId].filter(Boolean)),
    ) as string[];
    for (const candidateId of candidateIds) {
      try {
        await trpcUtils.pos.sales.get.invalidate({ saleId: candidateId });
        const reconciledSale = await trpcUtils.pos.sales.get.fetch({ saleId: candidateId });
        if (!reconciledSale) {
          continue;
        }
        if (reconciledSale.status === CustomerOrderStatus.COMPLETED) {
          await handleConfirmedCompletion({
            id: reconciledSale.id,
            number: reconciledSale.number,
            kkmStatus: reconciledSale.kkmStatus,
          });
          return true;
        }
        if (reconciledSale.status === CustomerOrderStatus.DRAFT && !reconciledSale.isHeld) {
          setSaleId(reconciledSale.id);
          setOptimisticSaleLines(reconciledSale.lines as PosCartLine[]);
          setMobileComment(reconciledSale.notes ?? mobileComment);
          mobileCommentHydratedSaleIdRef.current = reconciledSale.id;
          return false;
        }
      } catch {
        // Try the server's active draft next; never clear local state on reconciliation failure.
      }
    }
    return false;
  };

  const checkoutDiscount = (subtotalKgs: number, savedDiscountKgs: number) => {
    if (discountMode === "AMOUNT" || !discountDraftActive) {
      return Math.min(subtotalKgs, Math.max(0, draftDiscountKgs ?? savedDiscountKgs));
    }
    const result = calculatePosReceiptDiscount({ raw: discountDraft, mode: discountMode, subtotalKgs, currencySource });
    if (result.status === "ok") return result.discountKgs;
    toast({ variant: "error", description: t(result.status === "invalid" ? "sell.discountInvalid" : discountMode === "PERCENTAGE" ? "sell.discountPercentageTooLarge" : "sell.discountTooLarge") });
    return null;
  };

  const handleComplete = async () => {
    const targetSaleId = saleId;
    if (
      !targetSaleId ||
      cartPriceSyncRef.current ||
      discountSavingRef.current ||
      completeSubmitInFlightRef.current ||
      completeMutation.isLoading ||
      editCompletedSaleMutation.isLoading ||
      isLineBusy
    ) {
      return;
    }

    const linesBeforeFlush = getCurrentCartLines();
    if (!linesBeforeFlush.length) {
      rejectEmptyCartSubmit();
      return;
    }

    completeSubmitInFlightRef.current = true;
    try {
      if (completedSaleEditIdRef.current === targetSaleId) {
        if (!journalSelectedSale || journalSelectedSale.id !== targetSaleId) {
          return;
        }
        const currentLines = getCurrentCartLines();
        if (!currentLines.length) {
          rejectEmptyCartSubmit();
          return;
        }
        if (
          currentLines.some(
            (line) =>
              !Number.isInteger(line.qty) ||
              line.qty <= 0 ||
              !Number.isFinite(line.unitPriceKgs) ||
              line.unitPriceKgs < 0,
          )
        ) {
          toast({ variant: "error", description: t("sell.editReceiptInvalidLine") });
          return;
        }
        const currentSubtotalKgs = calculateCartSubtotalKgs(currentLines);
        const currentDiscountKgs = checkoutDiscount(currentSubtotalKgs, journalSelectedSale.discountKgs);
        if (currentDiscountKgs === null) return;
        const currentCartTotalKgs = roundMoney(
          Math.max(0, currentSubtotalKgs - currentDiscountKgs),
        );
        const currentDisplayTotal = roundMoney(
          displayMoneyFromKgs(currentCartTotalKgs, currencySource),
        );
        const currentDisplayTotalDraft = Number.isFinite(currentDisplayTotal)
          ? String(currentDisplayTotal)
          : "";
        const currentPaymentDrafts = paymentsRef.current.length
          ? paymentsRef.current
          : [createDefaultPosPaymentDraft()];
        const reconciledPayments = reconcilePosPaymentDraftsForSaleTotal({
          currentPayments: currentPaymentDrafts,
          saleId: targetSaleId,
          totalKgs: currentCartTotalKgs,
          displayTotal: currentDisplayTotal,
          previousAutoFill: paymentAutoFillRef.current,
        });
        const paymentPayload = buildPosPaymentSubmitPayload({
          payments: reconciledPayments.payments,
          cartTotalKgs: currentCartTotalKgs,
          currencySource,
          singlePaymentDisplayAmount: currentDisplayTotalDraft,
        });
        paymentAutoFillRef.current = reconciledPayments.autoFill;
        setPayments(paymentPayload.displayPayments);
        if (paymentPayload.status === "paymentRequired") {
          toast({ variant: "error", description: t("sell.paymentRequired") });
          focusPaymentsInput();
          return;
        }
        if (paymentPayload.status === "paymentMismatch") {
          toast({ variant: "error", description: t("sell.paymentMismatch") });
          focusPaymentsInput();
          return;
        }
        const idempotencyKey = completedSaleEditIdempotencyKeyRef.current ?? createIdempotencyKey();
        completedSaleEditIdempotencyKeyRef.current = idempotencyKey;
        const result = await editCompletedSaleMutation.mutateAsync({
          saleId: targetSaleId,
          customerId: selectedCustomer ? selectedCustomer.id || undefined : null,
          customerName: selectedCustomer?.name ?? null,
          customerEmail: selectedCustomer?.email ?? null,
          customerPhone: selectedCustomer?.phone ?? null,
          customerAddress: selectedCustomer?.address ?? null,
          notes: mobileComment.trim() || null,
          reason: t("sell.editReceipt"),
          discountKgs: currentDiscountKgs,
          payments: paymentPayload.payments,
          lines: currentLines.map((line) => ({
            lineId: line.serverLineId ?? null,
            productId: getCartLineProductId(line),
            variantId: line.variantId ?? null,
            qty: line.qty,
            unitPriceKgs: line.unitPriceKgs,
          })),
          idempotencyKey,
        });

        clearCompletedSaleEditUi();
        setJournalDetailSaleId(result.id);
        setReceiptJournalOpen(true);
        await Promise.all([
          activeDraftQuery.refetch(),
          journalSalesQuery.refetch(),
          trpcUtils.products.list.invalidate(),
        ]);
        return;
      }

      try {
        await flushAllPendingCartSync();
      } catch {
        return;
      }

      const currentLines = getCurrentCartLines();
      if (!currentLines.length) {
        rejectEmptyCartSubmit();
        return;
      }

      const currentSubtotalKgs = calculateCartSubtotalKgs(currentLines);
      const currentDiscountKgs = checkoutDiscount(currentSubtotalKgs, sale?.discountKgs ?? 0);
      if (currentDiscountKgs === null) return;
      if (
        draftDiscountKgs !== null &&
        Math.abs(currentDiscountKgs - (sale?.discountKgs ?? 0)) > 0.009
      ) {
        try {
          await updateDiscountMutation.mutateAsync({
            saleId: targetSaleId,
            ...discountUpdateInput(currentSubtotalKgs, currentDiscountKgs),
          });
        } catch {
          return;
        }
      }
      const currentCartTotalKgs = roundMoney(Math.max(0, currentSubtotalKgs - currentDiscountKgs));
      try {
        await persistMobileComment(targetSaleId);
      } catch {
        return;
      }

      const completionAttempt =
        isPhoneScreen === true
          ? resolveMobilePosCompletionAttempt({
              current: completionAttemptRef.current,
              saleId: targetSaleId,
              createIdempotencyKey,
            })
          : { saleId: targetSaleId, idempotencyKey: createIdempotencyKey() };
      if (isPhoneScreen === true) {
        completionAttemptRef.current = completionAttempt;
      }

      if (sellInDebt) {
        const normalizedDebtName = debtFullName.trim().replace(/\s+/g, " ");
        if (normalizedDebtName.length < 2) {
          toast({ variant: "error", description: t("sell.debtNameRequired") });
          return;
        }
        await completeMutation.mutateAsync({
          saleId: targetSaleId,
          saleChannel: saleChannel.get(targetSaleId),
          idempotencyKey: completionAttempt.idempotencyKey,
          debtCustomerName: normalizedDebtName,
          payments: [],
          clientState: {
            visibleCartLineCount: currentLines.length,
            visibleCartTotalKgs: currentCartTotalKgs,
          },
        });
        return;
      }

      const currentDisplayTotal = roundMoney(
        displayMoneyFromKgs(currentCartTotalKgs, currencySource),
      );
      const currentDisplayTotalDraft = Number.isFinite(currentDisplayTotal)
        ? String(currentDisplayTotal)
        : "";
      const currentPaymentDrafts = paymentsRef.current.length
        ? paymentsRef.current
        : [createDefaultPosPaymentDraft()];
      const reconciledPayments = reconcilePosPaymentDraftsForSaleTotal({
        currentPayments: currentPaymentDrafts,
        saleId: targetSaleId,
        totalKgs: currentCartTotalKgs,
        displayTotal: currentDisplayTotal,
        previousAutoFill: paymentAutoFillRef.current,
      });
      const paymentPayload = buildPosPaymentSubmitPayload({
        payments: reconciledPayments.payments,
        cartTotalKgs: currentCartTotalKgs,
        currencySource,
        singlePaymentDisplayAmount: currentDisplayTotalDraft,
      });
      paymentAutoFillRef.current = reconciledPayments.autoFill;
      setPayments(paymentPayload.displayPayments);

      if (paymentPayload.status === "paymentRequired") {
        toast({ variant: "error", description: t("sell.paymentRequired") });
        focusPaymentsInput();
        return;
      }

      if (paymentPayload.status === "paymentMismatch") {
        toast({ variant: "error", description: t("sell.paymentMismatch") });
        focusPaymentsInput();
        return;
      }

      await completeMutation.mutateAsync({
        saleId: targetSaleId,
        saleChannel: saleChannel.get(targetSaleId),
        idempotencyKey: completionAttempt.idempotencyKey,
        debtCustomerName: null,
        payments: paymentPayload.payments,
        clientState: {
          visibleCartLineCount: currentLines.length,
          visibleCartTotalKgs: currentCartTotalKgs,
        },
      });
    } catch (error) {
      if (isPhoneScreen === true) {
        const completedOnServer = await reconcileCompletionFailure(targetSaleId);
        if (!completedOnServer) {
          toast({ variant: "error", description: t("sell.mobile.completionFailedPreserved") });
        }
      } else {
        toast({
          variant: "error",
          description: translateError(tErrors, error as never),
        });
        setOptimisticSaleLines(null);
        clearCartRuntimeSyncState();
        void trpcUtils.pos.sales.get.invalidate({ saleId: targetSaleId }).catch(() => undefined);
        void activeDraftQuery.refetch().catch(() => undefined);
      }
    } finally {
      completeSubmitInFlightRef.current = false;
    }
  };

  const handleHoldReceipt = async () => {
    if (!saleId || cartPriceSyncRef.current || discountSavingRef.current || completedSaleEditIdRef.current || !hasCartLines || holdDraftMutation.isLoading) {
      return;
    }

    try {
      await flushAllPendingCartSync();
    } catch {
      return;
    }

    try {
      await persistMobileComment(saleId);
    } catch {
      return;
    }

    const currentLines = getCurrentCartLines();
    const currentSubtotalKgs = calculateCartSubtotalKgs(currentLines);
    const currentDiscountKgs = checkoutDiscount(currentSubtotalKgs, sale?.discountKgs ?? 0);
    if (currentDiscountKgs === null) return;
    if (
      draftDiscountKgs !== null &&
      Math.abs(currentDiscountKgs - (sale?.discountKgs ?? 0)) > 0.009
    ) {
      try {
        await updateDiscountMutation.mutateAsync({
          saleId,
          ...discountUpdateInput(currentSubtotalKgs, currentDiscountKgs),
        });
      } catch {
        return;
      }
    }

    try {
      await holdDraftMutation.mutateAsync({ saleId, saleChannel: saleChannel.get(saleId) });
    } catch {
      // handled by mutation onError
    }
  };

  const formatSaleMoney = useCallback(
    (amountKgs: number) => formatKgsMoney(amountKgs, locale, currencySource),
    [currencySource, locale],
  );

  const addPaymentRow = () => {
    setPayments((current) =>
      addPosPaymentDraftRow({
        currentPayments: current,
        displayTotalAmount: cartDisplayTotalDraft,
      }),
    );
  };

  const removePaymentRow = (index: number) => {
    setPayments((current) =>
      removePosPaymentDraftRow({
        currentPayments: current,
        index,
        displayTotalAmount: cartDisplayTotalDraft,
      }),
    );
  };

  const paymentMethodLabel = (method: PosPaymentMethod) => {
    switch (method) {
      case PosPaymentMethod.CARD:
        return t("payments.card");
      case PosPaymentMethod.TRANSFER:
        return t("payments.transfer");
      case PosPaymentMethod.OTHER:
        return t("payments.other");
      default:
        return t("payments.cash");
    }
  };

  const saleStatusLabel = (status: CustomerOrderStatus) => {
    switch (status) {
      case CustomerOrderStatus.COMPLETED:
        return t("history.statusCompleted");
      case CustomerOrderStatus.CANCELED:
        return t("history.statusCanceled");
      default:
        return t("history.statusDraft");
    }
  };

  const saleStatusVariant = (
    status: CustomerOrderStatus,
  ): "default" | "success" | "warning" | "danger" => {
    switch (status) {
      case CustomerOrderStatus.COMPLETED:
        return "success";
      case CustomerOrderStatus.CANCELED:
        return "danger";
      default:
        return "warning";
    }
  };

  const returnStateForSale = (saleItem: { totalKgs: number; returnedTotalKgs?: number | null }) => {
    const returnedTotal = roundMoney(saleItem.returnedTotalKgs ?? 0);
    if (returnedTotal <= 0) {
      return "none" as const;
    }
    if (returnedTotal + 0.009 >= saleItem.totalKgs) {
      return "full" as const;
    }
    return "partial" as const;
  };

  const returnStateLabel = (state: "none" | "partial" | "full") => {
    switch (state) {
      case "full":
        return t("sell.returnStateFull");
      case "partial":
        return t("sell.returnStatePartial");
      default:
        return t("sell.returnStateNone");
    }
  };

  const returnStateVariant = (
    state: "none" | "partial" | "full",
  ): "default" | "success" | "warning" | "danger" | "muted" => {
    if (state === "full") {
      return "danger";
    }
    if (state === "partial") {
      return "warning";
    }
    return "muted";
  };

  const salePaymentSummary = (
    saleItem: {
      payments?: Array<{ method: PosPaymentMethod; amountKgs: number; isRefund?: boolean }>;
    },
    saleCurrencySource = currencySource,
  ) => {
    const parts = (saleItem.payments ?? [])
      .filter((payment) => !payment.isRefund && payment.amountKgs > 0)
      .map(
        (payment) =>
          `${paymentMethodLabel(payment.method)} ${formatKgsMoney(
            payment.amountKgs,
            locale,
            saleCurrencySource,
          )}`,
      );
    return parts.join(" · ") || tCommon("notAvailable");
  };

  const journalSelectedSale = journalSaleDetailQuery.data;
  const journalSelectedSaleCurrencySource = currencySourceWithFallback(
    journalSelectedSale,
    journalSelectedSale?.store ?? selectedRegister?.store ?? null,
  );
  const journalAlreadyReturnedByLine = useMemo(() => {
    const returnedByLine: Record<string, number> = {};
    for (const saleReturn of journalSelectedSale?.saleReturns ?? []) {
      if (saleReturn.status !== "COMPLETED") {
        continue;
      }
      for (const line of saleReturn.lines) {
        returnedByLine[line.customerOrderLineId] =
          (returnedByLine[line.customerOrderLineId] ?? 0) + line.qty;
      }
    }
    return returnedByLine;
  }, [journalSelectedSale?.saleReturns]);
  const journalReturnAvailableQtyByLine = useMemo(() => {
    if (!journalSelectedSale?.lines.length) {
      return {} as Record<string, number>;
    }
    return Object.fromEntries(
      journalSelectedSale.lines.map((line) => [
        line.id,
        Math.max(0, line.qty - (journalAlreadyReturnedByLine[line.id] ?? 0)),
      ]),
    );
  }, [journalAlreadyReturnedByLine, journalSelectedSale?.lines]);
  const journalReturnLineStates =
    journalSelectedSale?.lines.map((line) => {
      const availableQty = journalReturnAvailableQtyByLine[line.id] ?? 0;
      const qty = parseQuantity(journalReturnQtyByLine[line.id] ?? "0") ?? 0;
      const selectedQty =
        Number.isFinite(qty) && qty > 0 && availableQty > 0 ? Math.min(qty, availableQty) : 0;
      return { line, availableQty, selectedQty };
    }) ?? [];
  const hasJournalReturnableLines = journalReturnLineStates.some((state) => state.availableQty > 0);
  const hasJournalReturnSelection = journalReturnLineStates.some((state) => state.selectedQty > 0);
  const journalReturnQuote = trpc.pos.returns.preview.useQuery({
    originalSaleId: journalReturnSaleId ?? "",
    lines: journalReturnLineStates.filter((state) => state.selectedQty > 0).map((state) => ({
      customerOrderLineId: state.line.id, qty: state.selectedQty,
    })),
  }, { enabled: Boolean(journalReturnSaleId && hasJournalReturnSelection), staleTime: 0 });
  const journalReturnQuoteReady = hasJournalReturnSelection &&
    journalReturnQuote.isSuccess && !journalReturnQuote.isFetching;
  const journalReturnTotal = journalReturnQuote.data?.totalKgs ?? 0;
  const isJournalReturnBusy =
    createReturnMutation.isLoading ||
    addReturnLineMutation.isLoading ||
    completeReturnMutation.isLoading;

  useEffect(() => {
    if (
      !journalReturnSaleId ||
      !journalSelectedSale ||
      journalSelectedSale.id !== journalReturnSaleId ||
      !journalSelectedSale.lines.length
    ) {
      setJournalReturnQtyByLine({});
      return;
    }
    setJournalReturnQtyByLine((current) =>
      Object.fromEntries(
        journalSelectedSale.lines.map((line) => {
          const availableQty = journalReturnAvailableQtyByLine[line.id] ?? 0;
          const qty = parseQuantity(current[line.id] ?? "0") ?? 0;
          const normalizedQty = Number.isFinite(qty) ? Math.max(0, Math.min(qty, availableQty)) : 0;
          return [line.id, String(normalizedQty)];
        }),
      ),
    );
  }, [
    journalReturnAvailableQtyByLine,
    journalReturnSaleId,
    journalSelectedSale,
    journalSelectedSale?.id,
  ]);

  useEffect(() => {
    if (
      !journalEditSaleId ||
      journalSaleDetailQuery.isLoading ||
      journalSaleDetailQuery.isFetching ||
      !journalSelectedSale ||
      journalSelectedSale.id !== journalEditSaleId ||
      completedSaleEditHydratedRef.current === journalEditSaleId
    ) {
      return;
    }
    if (journalSelectedSale.status !== CustomerOrderStatus.COMPLETED) {
      toast({ variant: "error", description: tErrors("posSaleNotEditable") });
      clearCompletedSaleEditUi();
      return;
    }

    completedSaleEditHydratedRef.current = journalEditSaleId;
    completedSaleEditIdempotencyKeyRef.current ??= createIdempotencyKey();
    clearActiveDraftCache();
    setLastCompletedSale(null);
    setAutoReceiptStatus("idle");
    setMobileCheckoutOpen(true);
    setMobileScreen("sale");
    setMobileSaleTab("document");
    setDiscountEditorOpen(false);
    setSellInDebt(false);
    setDebtFullName("");
    setCustomerSelectorOpen(false);
    setCustomerSearch("");
    setCustomerCreateOpen(false);
    setSelectedCustomer(
      journalSelectedSale.customerName ||
        journalSelectedSale.customerEmail ||
        journalSelectedSale.customerPhone
        ? {
            id: "",
            name:
              journalSelectedSale.customerName ??
              journalSelectedSale.customerEmail ??
              journalSelectedSale.customerPhone ??
              "",
            email: journalSelectedSale.customerEmail,
            phone: journalSelectedSale.customerPhone,
            address: journalSelectedSale.customerAddress,
          }
        : null,
    );
    setOptimisticSaleLines(
      journalSelectedSale.lines.map((line) => ({
        id: line.id,
        serverLineId: line.id,
        productId: line.productId,
        variantId: line.variantId ?? null,
        variantKey: line.variantKey,
        qty: line.qty,
        unitPriceKgs: line.unitPriceKgs,
        lineTotalKgs: line.lineTotalKgs,
        unitCostKgs: line.unitCostKgs,
        lineCostTotalKgs: line.lineCostTotalKgs,
        markingCodes: line.markingCodes,
        product: {
          id: line.product.id,
          sku: line.product.sku,
          name: line.variant?.name
            ? `${line.product.name} · ${line.variant.name}`
            : line.product.name,
          primaryImage: line.product.primaryImage,
          isBundle: line.product.isBundle,
          complianceFlags: line.product.complianceFlags,
        },
      })),
    );
    clearCartRuntimeSyncState();
    setLineInputDrafts({});
    setDiscountMode("AMOUNT");
    setDiscountDraft(
      String(
        displayMoneyFromKgs(journalSelectedSale.discountKgs, journalSelectedSaleCurrencySource),
      ),
    );
    const editPaymentDrafts = journalSelectedSale.payments
      .filter((payment) => !payment.isRefund && payment.amountKgs > 0)
      .map((payment) => ({
        method: payment.method,
        amount: String(displayMoneyFromKgs(payment.amountKgs, journalSelectedSaleCurrencySource)),
        providerRef: payment.providerRef ?? "",
      }))
      .slice(0, 4);
    setPayments(editPaymentDrafts.length ? editPaymentDrafts : [createDefaultPosPaymentDraft()]);
    paymentAutoFillRef.current = { saleId: null, totalKgs: null };
    setMobileComment(journalSelectedSale.notes ?? "");
    mobileCommentHydratedSaleIdRef.current = journalSelectedSale.id;
    setSaleId(journalSelectedSale.id);
    setReceiptJournalOpen(false);
  }, [
    clearActiveDraftCache,
    clearCartRuntimeSyncState,
    clearCompletedSaleEditUi,
    journalEditSaleId,
    journalSaleDetailQuery.isFetching,
    journalSaleDetailQuery.isLoading,
    journalSelectedSale,
    journalSelectedSaleCurrencySource,
    setOptimisticSaleLines,
    setPayments,
    tErrors,
    toast,
  ]);

  useEffect(() => {
    setJournalPage(1);
  }, [
    debouncedJournalSearch,
    journalCashierId,
    journalDateFrom,
    journalDateTo,
    journalHeldStateFilter,
    journalPaymentMethodFilter,
    journalReturnStateFilter,
    journalStatusFilter,
  ]);

  const handleJournalReceiptPdf = async (
    saleIdentifier: { id: string; number: string },
    mode: "download" | "print",
    kind: "precheck" | "fiscal",
  ) => {
    if (journalReceiptAction) {
      return;
    }
    setJournalReceiptAction({ saleId: saleIdentifier.id, mode, kind });
    try {
      const blob = await fetchPdfBlob({
        url: `/api/pos/receipts/${saleIdentifier.id}/pdf?kind=${kind}&action=${
          mode === "print" ? "reprint" : "download"
        }`,
      });
      if (mode === "print") {
        const result = await printPdfBlob(blob);
        if (!result.autoPrintAttempted) {
          toast({ variant: "info", description: t("sell.receiptPrintFallback") });
        }
      } else {
        downloadPdfBlob(blob, `pos-receipt-${saleIdentifier.number}-${kind}.pdf`);
      }
    } catch {
      toast({ variant: "error", description: t("history.receiptPdfFailed") });
    } finally {
      setJournalReceiptAction(null);
    }
  };

  const fillFullJournalReturn = () => {
    if (!journalSelectedSale) {
      return;
    }
    setJournalReturnQtyByLine(
      Object.fromEntries(
        journalReturnLineStates.map((state) => [state.line.id, String(state.availableQty)]),
      ),
    );
  };

  const handleStartJournalReturn = async () => {
    const shift = activeShift;
    const saleForReturn = journalSelectedSale;
    if (!shift || !saleForReturn) {
      toast({ variant: "error", description: t("history.openShiftRequired") });
      return;
    }

    const selectedLines = journalReturnLineStates
      .filter((state) => state.selectedQty > 0 && state.availableQty > 0)
      .map((line) => ({
        lineId: line.line.id,
        qty: line.selectedQty,
      }));

    if (!hasJournalReturnableLines) {
      toast({ variant: "error", description: t("history.returnNotAvailable") });
      return;
    }
    if (!selectedLines.length) {
      toast({ variant: "error", description: t("history.returnQtyRequired") });
      return;
    }

    try {
      const draft = await createReturnMutation.mutateAsync({
        shiftId: shift.id,
        originalSaleId: saleForReturn.id,
        notes: journalReturnNotes.trim() || null,
      });

      for (const selected of selectedLines) {
        await addReturnLineMutation.mutateAsync({
          saleReturnId: draft.id,
          customerOrderLineId: selected.lineId,
          qty: selected.qty,
        });
      }

      const serverReturn = await trpcUtils.pos.returns.get.fetch({saleReturnId:draft.id});
      if (!serverReturn) throw new Error("posReturnNotFound");
      const refundTotal = serverReturn.totalKgs;
      const completion = await completeReturnMutation.mutateAsync({
        saleReturnId: draft.id,
        idempotencyKey: createIdempotencyKey(),
        payments: refundTotal > 0 ? [{method: journalRefundMethod, amountKgs: refundTotal}] : [],
      });

      if (completion.manualRequired) {
        toast({
          variant: "info",
          description: t("history.manualRefundRequired", {
            requestId: completion.refundRequestId ?? "-",
          }),
        });
      } else {
        toast({ variant: "success", description: t("history.returnSuccess") });
      }
      setJournalReturnSaleId(null);
      setJournalReturnNotes("");
      if (completion.status === "COMPLETED") {
        setCompletedReturn({
          saleId: saleForReturn.id,
          returnId: completion.id,
          number: completion.number,
          amount: formatKgsMoney(refundTotal, locale, currencySourceWithFallback(serverReturn, journalSelectedSaleCurrencySource)),
          manualRefundRequired: Boolean(completion.manualRequired),
          refundRequestId: completion.refundRequestId ?? undefined,
        });
      }
      await Promise.all([
        journalSalesQuery.refetch(),
        journalSaleDetailQuery.refetch(),
        trpcUtils.pos.sales.list.invalidate(),
        trpcUtils.products.list.invalidate(),
      ]);
    } catch {
      // handled by mutation onError
    }
  };

  const handleSellInDebtChange = (checked: boolean) => {
    setSellInDebt(checked);
    if (checked) {
      setPayments([createDefaultPosPaymentDraft()]);
      paymentAutoFillRef.current = { saleId: saleIdForPaymentInit ?? null, totalKgs: null };
    }
  };

  const handleDiscardSale = async () => {
    if (!saleId) {
      return;
    }
    if (completedSaleEditIdRef.current === saleId) {
      clearCompletedSaleEditUi();
      return;
    }
    try {
      await cancelDraftMutation.mutateAsync({ saleId });
    } catch {
      // handled by mutation onError
    }
  };

  const handleResumeActiveDraft = () => {
    if (!activeDraft?.id) {
      return;
    }
    setLastCompletedSale(null);
    setAutoReceiptStatus("idle");
    setMobileCheckoutOpen(true);
    setDiscountEditorOpen(false);
    setCustomerSelectorOpen(false);
    setCustomerSearch("");
    setCustomerCreateOpen(false);
    setSelectedCustomer(
      activeDraft.customerName || activeDraft.customerEmail || activeDraft.customerPhone
        ? {
            id: "",
            name:
              activeDraft.customerName ??
              activeDraft.customerEmail ??
              activeDraft.customerPhone ??
              "",
            email: activeDraft.customerEmail,
            phone: activeDraft.customerPhone,
            address: activeDraft.customerAddress,
          }
        : null,
    );
    setOptimisticSaleLines(null);
    clearCartRuntimeSyncState();
    setLineInputDrafts({});
    paymentAutoFillRef.current = { saleId: null, totalKgs: null };
    setSaleId(activeDraft.id);
  };

  const handleStartNewSale = () => {
    if (activeDraft?.id) {
      handleResumeActiveDraft();
      return;
    }
    clearActiveDraftCache();
    setLastCompletedSale(null);
    setAutoReceiptStatus("idle");
    setSelectedCustomer(null);
    setDiscountEditorOpen(false);
    setCustomerSelectorOpen(false);
    setCustomerSearch("");
    setCustomerCreateOpen(false);
    autoPrintedSaleIdRef.current = null;
    setOptimisticSaleLines(null);
    clearCartRuntimeSyncState();
    setLineInputDrafts({});
    setMobileCheckoutOpen(false);
    focusLineSearchInput();
  };

  const handleDiscardActiveDraft = async () => {
    if (!activeDraft?.id) {
      return;
    }
    try {
      await cancelDraftMutation.mutateAsync({ saleId: activeDraft.id });
    } catch {
      // handled by mutation onError
    }
  };

  const printReceiptWithConfiguredProvider = useCallback(
    async (
      kind: "precheck" | "fiscal",
      action: "auto_print" | "reprint",
      options: { allowManualFallback: boolean },
    ) => {
      if (!lastCompletedSale || !activeStoreId) {
        throw new Error("receiptPrintNotReady");
      }
      const provider = receiptPrintSettings?.receiptPrintProvider ?? "DISABLED";
      if (
        provider !== "QZ_TRAY" &&
        provider !== "KIOSK_SILENT_PRINT" &&
        !(
          options.allowManualFallback &&
          receiptPrintSettings?.receiptFallbackMode === "MANUAL_BROWSER_PRINT"
        )
      ) {
        throw new Error("receiptAutoPrintSetupRequired");
      }
      const blob = await fetchPdfBlob({
        url: `/api/pos/receipts/${lastCompletedSale.id}/pdf?kind=${kind}&action=${action}`,
      });

      if (provider === "QZ_TRAY") {
        const binding = getQzTrayBinding(activeStoreId);
        const result = await printPdfBlobViaQzTray({
          blob,
          printerName: binding.receiptPrinterName,
          usePdfPageSize: true,
        });
        return result.trustStatus === "trusted" ? ("qz" as const) : ("qz_untrusted" as const);
      }

      if (provider === "KIOSK_SILENT_PRINT") {
        const result = await printPdfBlob(blob);
        return result.autoPrintAttempted ? ("kiosk" as const) : ("blocked" as const);
      }

      if (
        options.allowManualFallback &&
        receiptPrintSettings?.receiptFallbackMode === "MANUAL_BROWSER_PRINT"
      ) {
        const result = await printPdfBlob(blob);
        return result.autoPrintAttempted ? ("manual" as const) : ("blocked" as const);
      }

      throw new Error("receiptAutoPrintSetupRequired");
    },
    [activeStoreId, lastCompletedSale, receiptPrintSettings],
  );

  const handleReceiptPdf = async (mode: "download" | "print", kind: "precheck" | "fiscal") => {
    if (!lastCompletedSale || receiptAction) {
      return;
    }
    setReceiptAction({ mode, kind });
    try {
      if (mode === "print") {
        const result = await printReceiptWithConfiguredProvider(kind, "reprint", {
          allowManualFallback: true,
        });
        if (result === "blocked" || result === "manual") {
          toast({ variant: "info", description: t("sell.receiptPrintFallback") });
        } else if (result === "qz_untrusted") {
          toast({ variant: "info", description: t("sell.qzTrustMissing") });
        }
      } else {
        const blob = await fetchPdfBlob({
          url: `/api/pos/receipts/${lastCompletedSale.id}/pdf?kind=${kind}&action=download`,
        });
        downloadPdfBlob(blob, `pos-receipt-${lastCompletedSale.number}-${kind}.pdf`);
      }
    } catch (error) {
      if (error instanceof Error && error.message === "receiptAutoPrintSetupRequired") {
        toast({
          variant: "info",
          description: t("sell.receiptAutoSetupRequired"),
          actionLabel: t("sell.configurePrinting"),
          actionHref: "/settings/printing",
        });
        return;
      }
      const key = qzTrayErrorMessageKey(error);
      toast({
        variant: "error",
        description: key === "qzPrintFailed" ? t("sell.receiptPdfFailed") : t(`sell.${key}`),
      });
    } finally {
      setReceiptAction(null);
    }
  };

  useEffect(() => {
    if (!lastCompletedSale || autoPrintedSaleIdRef.current === lastCompletedSale.id) {
      return;
    }
    if (receiptPrintSettingsQuery.isLoading) {
      return;
    }

    let active = true;
    autoPrintedSaleIdRef.current = lastCompletedSale.id;

    if (!receiptPrintSettings?.receiptAutoPrintEnabled) {
      setAutoReceiptStatus("idle");
      return;
    }

    void (async () => {
      setAutoReceiptStatus("printing");
      try {
        const result = await printReceiptWithConfiguredProvider("precheck", "auto_print", {
          allowManualFallback: false,
        });
        if (!active) {
          return;
        }
        setAutoReceiptStatus(result === "blocked" ? "blocked" : "ready");
        if (result === "qz_untrusted") {
          toast({ variant: "info", description: t("sell.qzTrustMissing") });
        }
      } catch (error) {
        if (active) {
          const message = error instanceof Error ? error.message : "";
          if (message === "receiptAutoPrintSetupRequired") {
            setAutoReceiptStatus("blocked");
            toast({
              variant: "info",
              description: t("sell.receiptAutoSetupRequired"),
              actionLabel: t("sell.configurePrinting"),
              actionHref: "/settings/printing",
            });
            return;
          }
          setAutoReceiptStatus("failed");
          const key = qzTrayErrorMessageKey(error);
          toast({
            variant: "error",
            description: key === "qzPrintFailed" ? t("sell.receiptAutoFailed") : t(`sell.${key}`),
          });
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [
    lastCompletedSale,
    printReceiptWithConfiguredProvider,
    receiptPrintSettings?.receiptAutoPrintEnabled,
    receiptPrintSettingsQuery.isLoading,
    t,
    toast,
  ]);

  const lineDiscountById = new Map<string, number>();
  if (saleLines.length && cartDiscountKgs > 0 && cartSubtotalKgs > 0) {
    let remainingDiscount = roundMoney(cartDiscountKgs);
    saleLines.forEach((line, index) => {
      const isLastLine = index === saleLines.length - 1;
      const lineDiscount = isLastLine
        ? remainingDiscount
        : Math.min(
            line.lineTotalKgs,
            roundMoney((cartDiscountKgs * line.lineTotalKgs) / cartSubtotalKgs),
          );
      lineDiscountById.set(line.id, lineDiscount);
      remainingDiscount = roundMoney(remainingDiscount - lineDiscount);
    });
  }
  const selectedRegisterLabel = selectedRegister
    ? `${selectedRegister.store.name} / ${selectedRegister.name}`
    : t("entry.selectRegister");
  const currentCashierName = session?.user?.name || session?.user?.email || tCommon("notAvailable");
  const currentCashierLabel = t("sell.currentCashier", { name: currentCashierName });
  const shiftOpenedLabel = activeShift?.openedAt
    ? new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(activeShift.openedAt))
    : null;
  const shiftOpenedContextLabel =
    shiftOpenedLabel && activeShift?.openedBy?.name
      ? t("sell.shiftOpenedByContext", {
          name: activeShift.openedBy.name,
          time: shiftOpenedLabel,
        })
      : null;
  const paymentTotalLabel = formatKgsMoney(totalPaymentKgs, locale, currencySource);
  const paymentDeltaKgs = hasCartLines ? roundMoney(totalPaymentKgs - cartTotalKgs) : 0;
  const showPaymentTotalSummary = Boolean(
    hasCartLines && !sellInDebt && (payments.length > 1 || Math.abs(paymentDeltaKgs) > 0.004),
  );
  const discountCurrencyCode = resolveCurrency(currencySource).currencyCode;
  const showDiscountEditor = discountEditorOpen || cartDiscountKgs > 0;
  const changeDiscountMode = (mode: PosReceiptDiscountMode) => {
    if (mode === discountMode || discountSavingRef.current) return;
    setDiscountMode(mode);
    const value = mode === "PERCENTAGE"
      ? (cartSubtotalKgs > 0 ? roundMoney((cartDiscountKgs / cartSubtotalKgs) * 100) : 0)
      : roundMoney(displayMoneyFromKgs(cartDiscountKgs, currencySource));
    setDiscountDraft(String(value));
  };
  const renderDiscountMode = (className: string) => (
    <div data-pos-discount-mode className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-muted p-0.5">
      <Button
        type="button"
        variant={discountMode === "AMOUNT" ? "primary" : "ghost"}
        className={className}
        aria-label={t("sell.discountAmountMode")}
        aria-pressed={discountMode === "AMOUNT"}
        disabled={isLineBusy || completeMutation.isLoading}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => changeDiscountMode("AMOUNT")}
      >
        {discountCurrencyCode}
      </Button>
      <Button
        type="button"
        variant={discountMode === "PERCENTAGE" ? "primary" : "ghost"}
        className={className}
        aria-label={t("sell.discountPercentageMode")}
        aria-pressed={discountMode === "PERCENTAGE"}
        disabled={isLineBusy || completeMutation.isLoading}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => changeDiscountMode("PERCENTAGE")}
      >
        %
      </Button>
    </div>
  );

  const currentCustomer = selectedCustomer;
  const currentCustomerDetails = currentCustomer
    ? [currentCustomer.phone, currentCustomer.email].filter(Boolean).join(" · ")
    : "";
  const currentCustomerLabel = currentCustomer?.name || t("sell.retailCustomer");
  const cartItemCount = saleLines.reduce((sum, line) => sum + line.qty, 0);
  const cartQtyByProductId = new Map<string, number>();
  saleLines.forEach((line) => {
    const productId = getCartLineProductId(line);
    cartQtyByProductId.set(productId, (cartQtyByProductId.get(productId) ?? 0) + line.qty);
  });
  const showCompletedSale = Boolean(lastCompletedSale && !saleId);
  const isCompletedSaleEdit = Boolean(journalEditSaleId && saleId === journalEditSaleId);
  const saleChannelControl = !isCompletedSaleEdit ? <SaleChannelControl
    value={saleChannel.channel} onChange={saleChannel.set}
    disabled={completeMutation.isLoading || holdDraftMutation.isLoading || activeDraftQuery.isInitialLoading || (Boolean(saleId) && saleQuery.isInitialLoading)}
  /> : null;
  const checkoutPanelTitle = showCompletedSale
    ? t("sell.saleCompletedTitle")
    : isCompletedSaleEdit
      ? t("sell.editingReceipt", {
          number: journalSelectedSale?.number ?? journalEditSaleId ?? "",
        })
      : sale?.number
        ? `${t("sell.saleTitle")} · ${sale.number}`
        : t("sell.saleTitle");
  const receiptStatusLabel =
    autoReceiptStatus === "printing"
      ? t("sell.receiptAutoPrinting")
      : autoReceiptStatus === "ready"
        ? t("sell.receiptAutoReady")
        : autoReceiptStatus === "blocked"
          ? t("sell.receiptAutoBlocked")
          : autoReceiptStatus === "failed"
            ? t("sell.receiptAutoFailed")
            : t("sell.receiptManualFallback");
  const checkoutSheetSummary = showCompletedSale
    ? t("sell.saleCompletedTitle")
    : hasCartLines
      ? t("sell.cartSummary", {
          count: cartItemCount,
          total: formatSaleMoney(cartTotalKgs),
        })
      : t("sell.emptyCartTitle");
  const completeDisabled =
    !saleId ||
    completeMutation.isLoading ||
    editCompletedSaleMutation.isLoading ||
    isLineBusy ||
    !hasCartLines;
  const isDemoCategory = (category: string) =>
    ["test", "tests", "demo", "sample", "samples"].includes(category.trim().toLowerCase());
  const categoryLabel = (category: string) => {
    const normalized = category.trim().toLowerCase();
    if (["beverages", "drinks"].includes(normalized)) return t("sell.categoryBeverages");
    if (normalized === "household") return t("sell.categoryHousehold");
    if (normalized === "snacks") return t("sell.categorySnacks");
    if (normalized === "test") return t("sell.categoryTest");
    return category;
  };
  const visibleProductCategories = productCategories.filter(
    (category) => !isDemoCategory(category),
  );
  const stockMeta = useCallback(
    (stockQty: number | null, unit?: PosQuantityUnit | null): ProductStockMeta => ({
      label: stockQty === null
        ? tCommon("notAvailable")
        : `${formatNumber(stockQty, locale)} ${unit ? (locale === "kg" ? unit.labelKg : unit.labelRu) || unit.code : t("sell.stockUnitShort")}`,
      className: stockQty !== null && stockQty <= 0
        ? "text-danger"
        : "text-muted-foreground",
    }),
    [locale, t, tCommon],
  );
  const handleProductClick = useCallback(
    (product: PosCatalogProduct) => {
      void trackCartSyncPromise(handleAddLine(product.id, product, { refocusSearch: true }));
    },
    [handleAddLine, trackCartSyncPromise],
  );
  const handleChooseProductVariant = useCallback(
    (product: PosCatalogProduct) => {
      void trackCartSyncPromise(handleAddLine(product.id, product, { refocusSearch: true, forceVariantChoice: true }));
    },
    [handleAddLine, trackCartSyncPromise],
  );
  const decrementCartLine = (line: PosCartLine) => {
    const nextQty = roundQuantity(line.qty - cartQuantityStep(line));
    if (nextQty <= 0) void trackCartSyncPromise(handleRemoveLine(line.id));
    else handleUpdateQty(line.id, String(nextQty));
    focusLineSearchInput();
  };
  const handleProductDecrement = (product: PosCatalogProduct) => {
    if (cartPriceSyncRef.current || discountSavingRef.current) return;
    const lines = getCurrentCartLines().filter((line) => getCartLineProductId(line) === product.id);
    if (lines.length === 1) {
      decrementCartLine(lines[0]);
    } else if (lines.length > 1) {
      setVariantChoice({
        product,
        decrement: true,
        variants: lines.flatMap((line) => {
          const key = posCartVariantKey(line);
          return key === "BASE" ? [] : [{ id: key, name: line.variant?.name ?? null, sku: null }];
        }),
      });
    }
  };

  const loyaltyStatus = trpc.loyalty.posStatus.useQuery({ storeId: activeStoreId }, {
    enabled: Boolean(activeStoreId),
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  const openLoyalty = async () => {
    if (!saleId || cartPriceSyncRef.current || isLineBusy || completeMutation.isLoading || isCompletedSaleEdit) return;
    cartPriceSyncRef.current = true;
    setCartPriceSync({ saleId: null, error: null });
    try {
      // Finish manual edits before loyalty snapshots the receipt prices.
      await flushAllPendingCartSync();
      setCustomerEditOpen(false);
      setLoyaltyOpen(true);
    } catch (error) {
      toast({ variant: "error", description: translateError(tErrors, error as never) });
    } finally {
      cartPriceSyncRef.current = false;
      setCartPriceSync(null);
    }
  };

  const showSaleLoyalty = Boolean(loyaltyStatus.data?.enabled && hasCartLines);
  const saleOptions = !isCompletedSaleEdit && (isPosSaleChannelEnabled() || showSaleLoyalty) ? (
    <div className="flex items-center justify-between gap-2" data-testid="pos-sale-options">
      {saleChannelControl}
      {showSaleLoyalty ? <LoyaltyButton
        disabled={!saleId || isLineBusy || Boolean(cartPriceSync) || completeMutation.isLoading || saleQuery.isFetching}
        onOpen={() => void openLoyalty()} /> : null}
    </div>
  ) : null;
  const completedLoyalty = lastCompletedSale ? <CompletedLoyaltySummary saleId={lastCompletedSale.id} /> : null;
  const loyaltyDialog = <LoyaltyDialog key={saleId ?? "empty"} open={loyaltyOpen} onOpenChange={setLoyaltyOpen}
    saleId={saleId} storeId={activeStoreId} signupId={loyaltyStatus.data?.signupId} summary={sale?.loyalty}
    currencySource={currencySource} customerContact={selectedCustomer?.email ?? selectedCustomer?.phone}
    onApplied={() => { if (saleId) void refreshCartPrices(saleId); }} />;

  const CustomerEditModal = () => (
    <Modal
      open={customerEditOpen}
      onOpenChange={setCustomerEditOpen}
      title={t("sell.editCustomer")}
      subtitle={selectedCustomer?.name ?? t("sell.customer")}
      mobileSheet
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm font-medium text-foreground">
            <span>{t("sell.customerNamePlaceholder")}</span>
            <Input
              value={customerEditName}
              onChange={(event) => setCustomerEditName(event.target.value)}
              autoComplete="name"
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium text-foreground">
            <span>{t("sell.customerEmailPlaceholder")}</span>
            <Input
              value={customerEditEmail}
              onChange={(event) => setCustomerEditEmail(event.target.value)}
              autoComplete="email"
              inputMode="email"
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium text-foreground">
            <span>{t("sell.customerPhonePlaceholder")}</span>
            <Input
              value={customerEditPhone}
              onChange={(event) => setCustomerEditPhone(event.target.value)}
              autoComplete="tel"
            />
          </label>
          <label className="space-y-1.5 text-sm font-medium text-foreground sm:col-span-2">
            <span>{t("sell.customerAddressPlaceholder")}</span>
            <Textarea
              value={customerEditAddress}
              onChange={(event) => setCustomerEditAddress(event.target.value)}
              autoComplete="street-address"
            />
          </label>
        </div>
        <ModalFooter>

          <Button
            type="button"
            variant="secondary"
            onClick={() => setCustomerEditOpen(false)}
            disabled={updateCustomerProfileMutation.isLoading || updateCustomerMutation.isLoading}
          >
            {tCommon("cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => void handleUpdateSelectedCustomer()}
            disabled={updateCustomerProfileMutation.isLoading || updateCustomerMutation.isLoading}
          >
            {updateCustomerProfileMutation.isLoading || updateCustomerMutation.isLoading ? (
              <Spinner className="h-4 w-4" />
            ) : (
              <EditIcon className="h-4 w-4" aria-hidden />
            )}
            {tCommon("save")}
          </Button>
        </ModalFooter>
      </div>
    </Modal>
  );

  const ReceiptJournalModal = () => {
    const journalItems = journalSalesQuery.data?.items ?? [];
    const journalTotal = journalSalesQuery.data?.total ?? 0;
    const pageSize = journalSalesQuery.data?.pageSize ?? 25;
    const hasNextPage = journalPage * pageSize < journalTotal;

    const renderJournalActions = (saleItem: (typeof journalItems)[number]) => {
      const returnState = returnStateForSale(saleItem);
      const actionBusy = journalReceiptAction?.saleId === saleItem.id;
      const isHeldReceipt = Boolean(saleItem.isHeld);
      const isDraftReceipt = saleItem.status === CustomerOrderStatus.DRAFT;
      const isCompletedReceipt = saleItem.status === CustomerOrderStatus.COMPLETED;
      return (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-8 px-2"
            data-testid="pos-receipt-journal-details-button"
            onClick={() => {
              setJournalReturnSaleId(null);
              setJournalDetailSaleId(saleItem.id);
            }}
          >
            <ViewIcon className="h-3.5 w-3.5" aria-hidden />
            {t("history.openDetails")}
          </Button>
          {isHeldReceipt ? (
            <Button
              type="button"
              variant="default"
              size="sm"
              className="h-8 px-2"
              data-testid="pos-receipt-journal-edit-button"
              onClick={() =>
                void resumeHeldDraftMutation
                  .mutateAsync({
                    saleId: saleItem.id,
                    registerId,
                  })
                  .catch(() => undefined)
              }
              disabled={!registerId || resumeHeldDraftMutation.isLoading}
            >
              {resumeHeldDraftMutation.isLoading ? <Spinner className="h-3.5 w-3.5" /> : null}
              {isPhoneScreen === true ? t("sell.resumeHeldReceipt") : t("sell.editReceipt")}
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 px-2"
              data-testid="pos-receipt-journal-edit-button"
              onClick={() => {
                if (saleId && saleId !== saleItem.id && hasCartLines) {
                  toast({ variant: "error", description: tErrors("posActiveDraftExists") });
                  return;
                }
                if (isCompletedReceipt) {
                  void trpcUtils.pos.sales.get.invalidate({ saleId: saleItem.id });
                  clearActiveDraftCache();
                  setLastCompletedSale(null);
                  setAutoReceiptStatus("idle");
                  setOptimisticSaleLines(null);
                  clearCartRuntimeSyncState();
                  setLineInputDrafts({});
                  setPayments([createDefaultPosPaymentDraft()]);
                  setDiscountMode("AMOUNT");
                  setDiscountDraft("");
                  setSelectedCustomer(null);
                  setMobileComment("");
                  paymentAutoFillRef.current = { saleId: null, totalKgs: null };
                  completedSaleEditHydratedRef.current = null;
                  completedSaleEditIdempotencyKeyRef.current = createIdempotencyKey();
                  if (!canRefundPaidSale) return;
                  setJournalDetailSaleId(null);
                  setJournalReturnSaleId(null);
                  setJournalEditSaleId(saleItem.id);
                  setSaleId(saleItem.id);
                  setReceiptJournalOpen(false);
                  return;
                }
                if (!isDraftReceipt) {
                  return;
                }
                clearActiveDraftCache();
                setLastCompletedSale(null);
                setAutoReceiptStatus("idle");
                setOptimisticSaleLines(null);
                clearCartRuntimeSyncState();
                setLineInputDrafts({});
                paymentAutoFillRef.current = { saleId: null, totalKgs: null };
                setSelectedCustomer(
                  saleItem.customerName || saleItem.customerPhone
                    ? {
                        id: "",
                        name: saleItem.customerName ?? saleItem.customerPhone ?? "",
                        email: null,
                        phone: saleItem.customerPhone,
                      }
                    : null,
                );
                setSaleId(saleItem.id);
                setReceiptJournalOpen(false);
              }}
              disabled={!isDraftReceipt && !isCompletedReceipt}
            >
              <EditIcon className="h-3.5 w-3.5" aria-hidden />
              {t("sell.editReceipt")}
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-8 px-2"
            onClick={() =>
              void handleJournalReceiptPdf(
                { id: saleItem.id, number: saleItem.number },
                "print",
                "precheck",
              )
            }
            disabled={Boolean(journalReceiptAction)}
          >
            {actionBusy && journalReceiptAction?.mode === "print" ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <PrintIcon className="h-3.5 w-3.5" aria-hidden />
            )}
            {t("history.printReceipt")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-8 px-2"
            onClick={() => {
              setJournalDetailSaleId(null);
              setJournalReturnSaleId(saleItem.id);
              setJournalReturnNotes("");
            }}
            disabled={
              !canRefundPaidSale ||
              saleItem.status !== CustomerOrderStatus.COMPLETED ||
              isHeldReceipt ||
              returnState === "full"
            }
          >
            {t("history.return")}
          </Button>
        </div>
      );
    };

    return (
      <Modal
        open={receiptJournalOpen}
        onOpenChange={(open) => {
          setReceiptJournalOpen(open);
          if (!open) {
            setJournalDetailSaleId(null);
            setJournalReturnSaleId(null);
          }
        }}
        title={t("sell.receiptJournal")}
        subtitle={selectedRegisterLabel}
        className="h-[100dvh] max-h-[100dvh] max-w-none overflow-y-auto rounded-none border-0 sm:h-[calc(100dvh-2rem)] sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100vw-2rem)] sm:max-w-[1440px] sm:rounded-lg sm:border"
        bodyClassName="overflow-visible p-3 sm:p-5"
        mobileSheet
      >
        <div className="flex min-h-full flex-col gap-4">
          <div className="bazaar-admin-toolbar grid gap-2 md:grid-cols-4">
            <SearchInput
              value={journalSearch}
              onValueChange={setJournalSearch}
              placeholder={t("sell.receiptSearchPlaceholder")}
              data-testid="pos-receipt-journal-search"
            />
            <Select
              value={journalStatusFilter}
              onValueChange={(value) =>
                setJournalStatusFilter(value as CustomerOrderStatus | "ALL")
              }
            >
              <SelectTrigger aria-label={t("history.saleStatus")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">{t("history.statusAll")}</SelectItem>
                <SelectItem value={CustomerOrderStatus.COMPLETED}>
                  {t("history.statusCompleted")}
                </SelectItem>
                <SelectItem value={CustomerOrderStatus.DRAFT}>
                  {t("history.statusDraft")}
                </SelectItem>
                <SelectItem value={CustomerOrderStatus.CANCELED}>
                  {t("history.statusCanceled")}
                </SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={journalPaymentMethodFilter}
              onValueChange={(value) =>
                setJournalPaymentMethodFilter(value as PosPaymentMethod | "ALL")
              }
            >
              <SelectTrigger aria-label={t("history.paymentMethod")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">{t("history.paymentMethodAll")}</SelectItem>
                <SelectItem value={PosPaymentMethod.CASH}>{t("payments.cash")}</SelectItem>
                <SelectItem value={PosPaymentMethod.CARD}>{t("payments.card")}</SelectItem>
                <SelectItem value={PosPaymentMethod.TRANSFER}>{t("payments.transfer")}</SelectItem>
                <SelectItem value={PosPaymentMethod.OTHER}>{t("payments.other")}</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={journalReturnStateFilter}
              onValueChange={(value) =>
                setJournalReturnStateFilter(value as "ALL" | "NONE" | "RETURNED")
              }
            >
              <SelectTrigger aria-label={t("sell.returnStatus")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">{t("sell.returnStatusAll")}</SelectItem>
                <SelectItem value="NONE">{t("sell.returnStateNone")}</SelectItem>
                <SelectItem value="RETURNED">{t("sell.returnStatusReturned")}</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={journalHeldStateFilter}
              onValueChange={(value) =>
                setJournalHeldStateFilter(value as "ALL" | "HELD" | "ACTIVE")
              }
            >
              <SelectTrigger aria-label={t("sell.heldStatus")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">{t("sell.heldStatusAll")}</SelectItem>
                <SelectItem value="HELD">{t("sell.heldStatusHeld")}</SelectItem>
                <SelectItem value="ACTIVE">{t("sell.heldStatusActive")}</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={journalCashierId || "ALL"}
              onValueChange={(value) => setJournalCashierId(value === "ALL" ? "" : value)}
            >
              <SelectTrigger aria-label={t("sell.cashier")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">{t("sell.cashierAll")}</SelectItem>
                {(journalCashiersQuery.data ?? []).map((cashier) => (
                  <SelectItem key={cashier.id} value={cashier.id}>
                    {cashier.name || cashier.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              type="date"
              value={journalDateFrom}
              onChange={(event) => setJournalDateFrom(event.target.value)}
              aria-label={t("history.dateFrom")}
            />
            <Input
              type="date"
              value={journalDateTo}
              onChange={(event) => setJournalDateTo(event.target.value)}
              aria-label={t("history.dateTo")}
            />
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                className="h-10 flex-1"
                onClick={() => {
                  const today = businessDateKey(new Date());
                  setJournalDateFrom(today);
                  setJournalDateTo(today);
                }}
              >
                {t("history.today")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                className="h-10 flex-1"
                onClick={() => {
                  setJournalSearch("");
                  setJournalDateFrom("");
                  setJournalDateTo("");
                  setJournalStatusFilter("ALL");
                  setJournalPaymentMethodFilter("ALL");
                  setJournalReturnStateFilter("ALL");
                  setJournalHeldStateFilter("ALL");
                  setJournalCashierId("");
                }}
              >
                {t("history.clearFilters")}
              </Button>
            </div>
          </div>

          {journalSalesQuery.isLoading ? (
            <div className="bazaar-admin-empty min-h-40 gap-2">
              <Spinner className="h-4 w-4" />
              {tCommon("loading")}
            </div>
          ) : journalSalesQuery.error ? (
            <div className="bazaar-admin-error">
              {translateError(tErrors, journalSalesQuery.error)}
            </div>
          ) : journalItems.length ? (
            <>
              <TableContainer className="bazaar-admin-table-shell hidden md:block">
                <Table className="min-w-[1040px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("sell.receiptNumber")}</TableHead>
                      <TableHead>{t("history.dateTime")}</TableHead>
                      <TableHead>{t("history.customer")}</TableHead>
                      <TableHead>{t("history.store")}</TableHead>
                      <TableHead>{t("sell.cashier")}</TableHead>
                      <TableHead>{t("history.paymentMethod")}</TableHead>
                      <TableHead>{t("sell.cartTotal")}</TableHead>
                      <TableHead>{t("history.saleStatus")}</TableHead>
                      <TableHead>{t("sell.returnStatus")}</TableHead>
                      <TableHead sortable={false} className="text-right">
                        {tCommon("actions")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {journalItems.map((saleItem) => {
                      const saleCurrencySource = currencySourceWithFallback(
                        saleItem,
                        saleItem.store,
                      );
                      const returnState = returnStateForSale(saleItem);
                      return (
                        <TableRow
                          key={saleItem.id}
                          className={saleItem.isHeld ? "bg-warning/10" : undefined}
                        >
                          <TableCell className="font-medium">
                            <div className="flex flex-col gap-1">
                              <span>{saleItem.number}</span>
                              {saleItem.isHeld ? (
                                <Badge variant="warning" className="w-fit">
                                  {t("sell.heldReceipt")}
                                </Badge>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell>{formatDateTime(saleItem.createdAt, locale)}</TableCell>
                          <TableCell>
                            {saleItem.customerName ||
                              saleItem.customerPhone ||
                              t("history.walkInCustomer")}
                          </TableCell>
                          <TableCell>{saleItem.store.name}</TableCell>
                          <TableCell>
                            {saleItem.cashier?.name ||
                              saleItem.cashier?.email ||
                              tCommon("notAvailable")}
                          </TableCell>
                          <TableCell>{salePaymentSummary(saleItem, saleCurrencySource)}</TableCell>
                          <TableCell className="font-semibold">
                            {formatKgsMoney(saleItem.totalKgs, locale, saleCurrencySource)}
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col gap-1">
                              <Badge variant={saleStatusVariant(saleItem.status)}>
                                {saleStatusLabel(saleItem.status)}
                              </Badge>
                              {saleItem.isHeld && saleItem.heldAt ? (
                                <span className="text-xs text-muted-foreground">
                                  {formatDateTime(saleItem.heldAt, locale)}
                                </span>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant={returnStateVariant(returnState)}>
                              {returnStateLabel(returnState)}
                            </Badge>
                          </TableCell>
                          <TableCell>{renderJournalActions(saleItem)}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </TableContainer>

              <div className="grid gap-3 md:hidden">
                {journalItems.map((saleItem) => {
                  const saleCurrencySource = currencySourceWithFallback(saleItem, saleItem.store);
                  const returnState = returnStateForSale(saleItem);
                  return (
                    <article
                      key={saleItem.id}
                      className={`rounded-lg border p-3 shadow-none ${
                        saleItem.isHeld
                          ? "border-warning/40 bg-warning/10"
                          : "border-border bg-card"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-semibold text-foreground">{saleItem.number}</p>
                          <p className="text-xs text-muted-foreground">
                            {formatDateTime(saleItem.createdAt, locale)}
                          </p>
                        </div>
                        <p className="shrink-0 text-sm font-semibold">
                          {formatKgsMoney(saleItem.totalKgs, locale, saleCurrencySource)}
                        </p>
                      </div>
                      <dl className="mt-3 grid gap-2 text-sm">
                        <div className="flex justify-between gap-3">
                          <dt className="text-muted-foreground">{t("history.customer")}</dt>
                          <dd className="text-right">
                            {saleItem.customerName ||
                              saleItem.customerPhone ||
                              t("history.walkInCustomer")}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-muted-foreground">{t("sell.cashier")}</dt>
                          <dd className="text-right">
                            {saleItem.cashier?.name ||
                              saleItem.cashier?.email ||
                              tCommon("notAvailable")}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-muted-foreground">{t("history.paymentMethod")}</dt>
                          <dd className="text-right">
                            {salePaymentSummary(saleItem, saleCurrencySource)}
                          </dd>
                        </div>
                      </dl>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Badge variant={saleStatusVariant(saleItem.status)}>
                          {saleStatusLabel(saleItem.status)}
                        </Badge>
                        {saleItem.isHeld ? (
                          <Badge variant="warning">{t("sell.heldReceipt")}</Badge>
                        ) : null}
                        <Badge variant={returnStateVariant(returnState)}>
                          {returnStateLabel(returnState)}
                        </Badge>
                      </div>
                      <div className="mt-3">{renderJournalActions(saleItem)}</div>
                    </article>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="bazaar-admin-empty min-h-40">{t("history.empty")}</div>
          )}

          <div className="flex flex-col gap-2 border-t border-border pt-4 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
            <span>{t("sell.receiptJournalCount", { count: journalTotal })}</span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                className="h-9"
                onClick={() => setJournalPage((current) => Math.max(1, current - 1))}
                disabled={journalPage <= 1 || journalSalesQuery.isFetching}
              >
                {tCommon("back")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                className="h-9"
                onClick={() => setJournalPage((current) => current + 1)}
                disabled={!hasNextPage || journalSalesQuery.isFetching}
              >
                {t("sell.nextPage")}
              </Button>
            </div>
          </div>
        </div>
      </Modal>
    );
  };

  const JournalSaleDetailModal = () => (
    <Modal
      open={Boolean(journalDetailSaleId && !journalReturnSaleId && !journalEditSaleId)}
      onOpenChange={(open) => {
        if (!open) {
          setJournalDetailSaleId(null);
        }
      }}
      title={t("history.detailsTitle")}
      subtitle={journalSelectedSale?.number ?? ""}
      className="max-w-3xl"
      mobileSheet
    >
      {journalSaleDetailQuery.isLoading ? (
        <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner className="h-4 w-4" />
          {tCommon("loading")}
        </div>
      ) : journalSaleDetailQuery.error ? (
        <div className="bazaar-admin-error">
          {translateError(tErrors, journalSaleDetailQuery.error)}
        </div>
      ) : journalSelectedSale ? (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="bazaar-admin-modal-card">
              <p className="text-xs uppercase text-muted-foreground">{t("history.customer")}</p>
              <p className="mt-1 font-medium">
                {journalSelectedSale.customerName ||
                  journalSelectedSale.customerPhone ||
                  t("history.walkInCustomer")}
              </p>
              <p className="text-sm text-muted-foreground">
                {[journalSelectedSale.customerPhone, journalSelectedSale.customerEmail]
                  .filter(Boolean)
                  .join(" · ") || tCommon("notAvailable")}
              </p>
            </div>
            <div className="bazaar-admin-modal-card">
              <p className="text-xs uppercase text-muted-foreground">{t("history.store")}</p>
              <p className="mt-1 font-medium">{journalSelectedSale.store.name}</p>
              <p className="text-sm text-muted-foreground">
                {formatDateTime(journalSelectedSale.createdAt, locale)}
              </p>
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-foreground">{t("history.itemsTitle")}</h3>
            <div className="bazaar-admin-table-shell mt-2 divide-y divide-border">
              {journalSelectedSale.lines.map((line) => (
                <div key={line.id} className="grid gap-2 p-3 sm:grid-cols-[1fr_auto]">
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">{line.product.name}</p>
                    <p className="text-sm text-muted-foreground">
                      {line.qty} x{" "}
                      {formatKgsMoney(line.unitPriceKgs, locale, journalSelectedSaleCurrencySource)}
                    </p>
                  </div>
                  <p className="font-semibold">
                    {formatKgsMoney(line.lineTotalKgs, locale, journalSelectedSaleCurrencySource)}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="bazaar-admin-modal-card">
              <p className="text-sm font-semibold text-foreground">{t("history.paymentsTitle")}</p>
              <p className="mt-2 text-sm text-muted-foreground">
                {salePaymentSummary(journalSelectedSale, journalSelectedSaleCurrencySource)}
              </p>
            </div>
            <div className="bazaar-admin-modal-card">
              <p className="text-sm font-semibold text-foreground">{t("history.totalsTitle")}</p>
              <div className="mt-2 space-y-1 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">{t("sell.subtotal")}</span>
                  <span>
                    {formatKgsMoney(
                      journalSelectedSale.subtotalKgs,
                      locale,
                      journalSelectedSaleCurrencySource,
                    )}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">{t("sell.discount")}</span>
                  <span>
                    {formatKgsMoney(
                      journalSelectedSale.discountKgs,
                      locale,
                      journalSelectedSaleCurrencySource,
                    )}
                  </span>
                </div>
                <div className="flex justify-between gap-3 font-semibold">
                  <span>{t("sell.cartTotal")}</span>
                  <span>
                    {formatKgsMoney(
                      journalSelectedSale.totalKgs,
                      locale,
                      journalSelectedSaleCurrencySource,
                    )}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {journalSelectedSale.saleReturns.some((item) => item.status === "COMPLETED") ? (
            <div className="space-y-2 bazaar-admin-modal-card">
              <p className="text-sm font-semibold text-foreground">{t("history.returnsTitle")}</p>
              {journalSelectedSale.saleReturns.filter((item) => item.status === "COMPLETED").map((item) => (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium">{item.number}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatKgsMoney(item.totalKgs, locale, currencySourceWithFallback(item, journalSelectedSaleCurrencySource))}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <ReturnReceiptActions saleId={journalSelectedSale.id} returnId={item.id} number={item.number} />
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <ModalFooter>
            {isFromMovements ? (
              <Button asChild type="button" variant="secondary">
                <Link href={movementReturnHref}>
                  <BackIcon className="h-4 w-4" aria-hidden />
                  {tMovementJournal("backToMovements")}
                </Link>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                void handleJournalReceiptPdf(
                  { id: journalSelectedSale.id, number: journalSelectedSale.number },
                  "download",
                  "precheck",
                )
              }
              disabled={Boolean(journalReceiptAction)}
            >
              <DownloadIcon className="h-4 w-4" aria-hidden />
              {t("history.downloadReceipt")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                void handleJournalReceiptPdf(
                  { id: journalSelectedSale.id, number: journalSelectedSale.number },
                  "print",
                  "precheck",
                )
              }
              disabled={Boolean(journalReceiptAction)}
            >
              <PrintIcon className="h-4 w-4" aria-hidden />
              {t("history.printReceipt")}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setJournalDetailSaleId(null);
                setJournalReturnSaleId(journalSelectedSale.id);
                setJournalReturnNotes("");
              }}
              disabled={
                !canRefundPaidSale ||
                journalSelectedSale.status !== CustomerOrderStatus.COMPLETED ||
                returnStateForSale({
                  totalKgs: journalSelectedSale.totalKgs,
                  returnedTotalKgs: journalSelectedSale.saleReturns.reduce(
                    (sum, saleReturn) => sum + saleReturn.totalKgs,
                    0,
                  ),
                }) === "full"
              }
            >
              {t("history.return")}
            </Button>
          </ModalFooter>
        </div>
      ) : null}
    </Modal>
  );

  const JournalReturnModal = () => (
    <Modal
      open={Boolean(journalReturnSaleId)}
      onOpenChange={(open) => {
        if (!open) {
          setJournalReturnSaleId(null);
          setJournalReturnNotes("");
        }
      }}
      title={t("history.returnDialogTitle")}
      subtitle={
        journalSelectedSale
          ? t("history.returnDialogDescription", { number: journalSelectedSale.number })
          : ""
      }
      className="max-w-2xl"
      mobileSheet
    >
      {journalSaleDetailQuery.isLoading || journalSelectedSale?.id !== journalReturnSaleId ? (
        <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner className="h-4 w-4" />
          {tCommon("loading")}
        </div>
      ) : journalSaleDetailQuery.error ? (
        <div className="bazaar-admin-error">
          {translateError(tErrors, journalSaleDetailQuery.error)}
        </div>
      ) : journalSelectedSale ? (
        <div className="space-y-4">
          <Button
            type="button"
            variant="secondary"
            className="h-10"
            onClick={fillFullJournalReturn}
            disabled={isJournalReturnBusy || !hasJournalReturnableLines}
          >
            {t("sell.fullReturn")}
          </Button>

          {journalSelectedSale.lines.length === 0 ? (
            <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-warning-foreground">
              {t("history.returnLinesMissing")}
            </div>
          ) : !hasJournalReturnableLines ? (
            <div className="rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
              {t("history.returnNotAvailable")}
            </div>
          ) : (
            <div className="space-y-3">
              {journalReturnLineStates.map(({ line, availableQty, selectedQty }) => (
                <div key={line.id} className="bazaar-admin-mobile-card p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {line.product.name}{line.variant?.name ? ` · ${line.variant.name}` : ""}{line.manualPrice ? <span className="ml-1 text-xs text-muted-foreground" title={t("tools.manualPrice")} aria-label={t("tools.manualPrice")}>*</span> : null}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {line.qty} x{" "}
                        {formatKgsMoney(
                          line.unitPriceKgs,
                          locale,
                          journalSelectedSaleCurrencySource,
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t("history.availableQty")}: {availableQty}
                      </p>
                    </div>
                    {selectedQty > 0 ? (
                      <Badge variant="success" className="shrink-0">
                        {selectedQty}
                      </Badge>
                    ) : null}
                  </div>
                  <PosReturnQuantityInput
                    value={journalReturnQtyByLine[line.id] ?? "0"}
                    aria-label={`${line.product.name}: ${t("history.availableQty")} ${availableQty}`}
                    availableQuantity={availableQty}
                    onChange={(draft) => {
                      setJournalReturnQtyByLine((current) => ({
                        ...current,
                        [line.id]: draft,
                      }));
                    }}
                    className="mt-2"
                    disabled={availableQty <= 0 || isJournalReturnBusy}
                  />
                </div>
              ))}
            </div>
          )}

          <label className="space-y-1.5 text-sm font-medium text-foreground">
            <span>{t("sell.returnReason")}</span>
            <Textarea
              value={journalReturnNotes}
              onChange={(event) => setJournalReturnNotes(event.target.value)}
              placeholder={t("sell.returnReasonPlaceholder")}
              disabled={isJournalReturnBusy}
            />
          </label>

          <div className="space-y-2">
            <p className="text-sm font-medium text-foreground">{t("history.refundMethod")}</p>
            <Select
              value={journalRefundMethod}
              onValueChange={(value) => setJournalRefundMethod(value as PosPaymentMethod)}
              disabled={isJournalReturnBusy}
            >
              <SelectTrigger aria-label={t("history.refundMethod")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={PosPaymentMethod.CASH}>{t("payments.cash")}</SelectItem>
                <SelectItem value={PosPaymentMethod.CARD}>{t("payments.card")}</SelectItem>
                <SelectItem value={PosPaymentMethod.TRANSFER}>{t("payments.transfer")}</SelectItem>
                <SelectItem value={PosPaymentMethod.OTHER}>{t("payments.other")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {hasJournalReturnSelection && journalReturnQuote.error ? (
            <QueryErrorState error={journalReturnQuote.error} onRetry={() => void journalReturnQuote.refetch()} />
          ) : null}
          <p className="text-sm font-semibold text-foreground" aria-live="polite">
            {t("history.returnTotal")}:{" "}
            {journalReturnQuote.error && hasJournalReturnSelection
              ? tCommon("notAvailable")
              : hasJournalReturnSelection && !journalReturnQuoteReady
              ? tCommon("loading")
              : formatKgsMoney(journalReturnTotal, locale, journalSelectedSaleCurrencySource)}
          </p>

          <ModalFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setJournalReturnSaleId(null);
                setJournalReturnNotes("");
              }}
              disabled={isJournalReturnBusy}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => void handleStartJournalReturn()}
              disabled={
                isJournalReturnBusy || !hasJournalReturnableLines || !journalReturnQuoteReady
              }
            >
              {isJournalReturnBusy ? <Spinner className="h-4 w-4" /> : null}
              {t("history.completeReturn")}
            </Button>
          </ModalFooter>
        </div>
      ) : null}
    </Modal>
  );

  const finishCartPriceSync = () => {
    cartPriceSyncRef.current = false;
    setCartPriceSync(null);
  };

  const refreshCartPrices = async (targetSaleId: string) => {
    if (cartPriceRefreshInFlightRef.current) return;
    cartPriceRefreshInFlightRef.current = true;
    cartPriceSyncRef.current = true;
    setCartPriceSync({ saleId: targetSaleId, error: null });
    try {
      const previousLoyalty = trpcUtils.pos.sales.get.getData({ saleId: targetSaleId })?.loyalty;
      await flushAllPendingCartSync();
      // A GET started before the price mutation must not hydrate the new cart.
      // Fetch the explicit ID: the sale query can still refer to a previous draft.
      await trpcUtils.pos.sales.get.cancel({ saleId: targetSaleId });
      const fresh = await trpcUtils.pos.sales.get.fetch(
        { saleId: targetSaleId },
        { staleTime: 0, retry: false },
      );
      if (!fresh || fresh.id !== targetSaleId || (fresh.priceMode !== "RETAIL" && fresh.priceMode !== "WHOLESALE")) {
        throw new Error("unexpectedError");
      }
      setOptimisticSaleLines(fresh.lines as PosCartLine[]);
      setLineInputDrafts({});
      setDiscountDraft(fresh.discountKgs > 0 ? String(displayMoneyFromKgs(fresh.discountKgs, currencySource)) : "");
      setPriceMode(fresh.priceMode);
      finishCartPriceSync();
      if (previousLoyalty?.status === "APPLIED" && fresh.loyalty?.status === "RELEASED") {
        toast({ description: tLoyalty("posReleased") });
      }
      void activeDraftQuery.refetch();
    } catch (error) {
      // Keep the visible cart and scanner lock until a fresh server read succeeds.
      setCartPriceSync({
        saleId: targetSaleId,
        error: error instanceof Error && tErrors.has(error.message)
          ? tErrors(error.message)
          : tErrors("genericMessage"),
      });
    } finally {
      cartPriceRefreshInFlightRef.current = false;
    }
  };


  reconcileLoyaltyCartRef.current = () => {
    // A cart mutation restores every loyalty-adjusted line on the server. Reload
    // all prices after queued edits settle, and keep checkout locked until then.
    if (saleId && sale?.loyalty?.status === "APPLIED" && !isCompletedSaleEdit) {
      void refreshCartPrices(saleId);
    }
  };

  const changePriceMode = async (mode: "RETAIL" | "WHOLESALE", approval?: typeof priceConfirmation) => {
    if (cartPriceSyncRef.current || isLineBusy || completeSubmitInFlightRef.current) return;
    cartPriceSyncRef.current = true;
    setCartPriceSync({ saleId: null, error: null });
    let targetSaleId: string | null = null;
    try {
      await flushAllPendingCartSync();
      if (!saleId && !activeDraft?.id) {
        setPriceMode(mode);
        finishCartPriceSync();
        return;
      }
      targetSaleId = await ensureSaleDraftId();
      const result = await trackCartSyncPromise(changePriceMutation.mutateAsync({saleId:targetSaleId,mode,confirmation:approval?.fingerprint,expectedTotal:approval?.totalKgs}));
      if (result.needsConfirmation) {
        setPriceConfirmation({mode,...result});
        finishCartPriceSync();
        return;
      }
      setPriceConfirmation(null);
      await refreshCartPrices(targetSaleId);
    } catch (error) {
      toast({variant:"error",description:error instanceof Error && tErrors.has(error.message) ? tErrors(error.message) : tErrors("unexpectedError")});
      setPriceConfirmation(null);
      // A lost mutation response can still mean the price changed on the server.
      if (targetSaleId) await refreshCartPrices(targetSaleId);
      else finishCartPriceSync();
    }
  };
  const renderPriceTypeControl = (className: string) => (
    <select
      aria-label={t("tools.priceType")}
      value={priceMode}
      onChange={(event) => void changePriceMode(event.target.value === "WHOLESALE" ? "WHOLESALE" : "RETAIL")}
      disabled={isCompletedSaleEdit || isLineBusy || completeMutation.isLoading || Boolean(cartPriceSync) || !hasOpenShift}
      className={cn("h-11 rounded-md border border-border bg-background", className)}
    >
      <option value="RETAIL">{t("tools.retail")}</option>
      <option value="WHOLESALE">{t("tools.wholesale")}</option>
    </select>
  );
  const PosHeaderTools = () => posToolsQuery.data?.priceTypesEnabled || posToolsQuery.data?.canTransfer ? (
    <div className="flex shrink-0 items-center gap-1">
      {posToolsQuery.data.priceTypesEnabled ? renderPriceTypeControl("w-[76px] px-1 text-xs min-[360px]:w-[88px] sm:w-[96px] sm:text-sm") : null}
      {posToolsQuery.data.canTransfer ? <Button variant="secondary" className="h-11 min-w-11 shrink-0 px-2" aria-label={t("tools.transferTitle")} title={t("tools.transferTitle")} disabled={!hasOpenShift || Boolean(cartPriceSync)} onClick={()=>setTransferOpen(true)}><TransferIcon className="h-5 w-5" aria-hidden /></Button> : null}
    </div>
  ) : null;
  const photoSearch = activeStoreId && activeShift && session?.user ? (
    <ProductPhotoSearchButton
      identityKey={`${session.user.organizationId}:${session.user.id}:${activeShift.id}`}
      storeId={activeStoreId}
      stores={[{ id: activeStoreId, name: activeShift.store.name }]}
      disabled={!hasOpenShift || isLineBusy || completeMutation.isLoading || Boolean(cartPriceSync)}
      onSelectProduct={(productId) => void handlePhotoProductSelect(productId)}
      iconOnly
    />
  ) : null;
  const PosToolsDialogs = () => <>
    <Modal open={Boolean(variantChoice)} onOpenChange={open => { if (!open) { setVariantChoice(null); focusLineSearchInput(); } }} title={t("tools.chooseVariant")}>
      <div className="grid min-w-0 grid-cols-1 gap-2">
        {variantChoice ? [{ id: null, name: t("tools.baseVariant"), sku: null }, ...variantChoice.variants]
          .filter(variant => !variantChoice.decrement || findCartLineForProduct(getCurrentCartLines(), variantChoice.product.id, variant.id ?? "BASE"))
          .map((variant) => {
            const baseName = t("tools.baseVariant");
            const variantName = variant.name?.trim() || variant.sku?.trim();
            const label = variant.id === null
              ? baseName
              : variantName && variantName !== baseName
                ? variantName
                : t("tools.variantOption", { number: variantChoice.variants.findIndex(item => item.id === variant.id) + 1 });
            const stock = variantChoice.product.inventorySnapshots?.find(snapshot => snapshot.variantId === variant.id)?.onHand;
            return (
              <Button
                key={variant.id ?? "BASE"}
                variant="secondary"
                className="h-auto min-h-11 min-w-0 w-full justify-between whitespace-normal py-2 text-left"
                onClick={async () => {
                  const product = variantChoice.product;
                  const decrement = variantChoice.decrement;
                  setVariantChoice(null);
                  if (decrement) {
                    const line = findCartLineForProduct(getCurrentCartLines(), product.id, variant.id ?? "BASE");
                    if (line) decrementCartLine(line);
                    else focusLineSearchInput();
                    return;
                  }
                  await handleAddLine(product.id, product, { variantId: variant.id, variantName: variant.name, refocusSearch: true });
                }}
              >
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
                {!variantChoice.decrement && stock != null ? (
                  <span className={cn("shrink-0 text-xs tabular-nums", stockMeta(stock, variantChoice.product.baseUnit).className)}>
                    {stockMeta(stock, variantChoice.product.baseUnit).label}
                  </span>
                ) : null}
              </Button>
            );
          }) : null}
      </div>
    </Modal>
    {activeStoreId && posToolsQuery.data?.canTransfer ? <PosTransferDialog open={transferOpen} onOpenChange={open=>{setTransferOpen(open);if(!open)focusLineSearchInput();}} storeId={activeStoreId} registerId={registerId} stores={posToolsQuery.data.stores} onSuccess={()=>{void catalogProductsQuery.refetch();void trpcUtils.inventory.invalidate();}}/> : null}
    <Modal open={Boolean(priceConfirmation)} onOpenChange={open=>{if(!open && !cartPriceSyncRef.current)setPriceConfirmation(null);}} title={t("tools.repriceTitle")}>
      <p className="text-sm">{t("tools.repriceDescription",{amount:formatKgsMoney(priceConfirmation?.totalKgs ?? 0,locale,currencySource)})}</p>
      {priceConfirmation?.pointsReleased ? <p className="mt-2 text-sm">{t("tools.pointsReapproval")}</p> : null}
      <ModalFooter><Button variant="ghost" disabled={Boolean(cartPriceSync)} onClick={()=>setPriceConfirmation(null)}>{tCommon("cancel")}</Button><Button disabled={Boolean(cartPriceSync)} onClick={()=>priceConfirmation&&void changePriceMode(priceConfirmation.mode,priceConfirmation)}>{t("tools.repriceConfirm")}</Button></ModalFooter>
    </Modal>
  </>;

  const CartPriceSyncDialog = () => (
    <Modal open={Boolean(cartPriceSync)} onOpenChange={() => {}} title={cartPriceSync?.error ? tErrors("genericTitle") : tCommon("loading")}>
      {cartPriceSync?.error ? <div className="space-y-4">
        <p role="alert" className="text-sm">{cartPriceSync.error}</p>
        <Button onClick={() => { if (cartPriceSync.saleId) void refreshCartPrices(cartPriceSync.saleId); }}>{tCommon("tryAgain")}</Button>
      </div> : <Spinner className="h-5 w-5" />}
    </Modal>
  );

  const DesktopRegisterContext = () => (
    <footer className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border bg-card px-4 py-2 text-xs text-muted-foreground">
      <div className="flex min-w-0 max-w-full items-center gap-1">
        <span className="shrink-0">{t("entry.register")}:</span>
        <Select value={registerId} onValueChange={handleRegisterChange}>
          <SelectTrigger
            aria-label={t("entry.changeRegister")}
            title={selectedRegisterLabel}
            className="h-8 min-w-0 max-w-[280px] border-0 bg-transparent px-1 text-left text-xs font-semibold shadow-none focus:ring-0"
          >
            <SelectValue placeholder={selectedRegisterLabel} />
          </SelectTrigger>
          <SelectContent>
            {(registersQuery.data ?? []).map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.store.name} · {item.name} ({item.code})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="min-w-0 flex-1 basis-48">
        {currentCashierLabel}
        {shiftOpenedContextLabel ? ` · ${shiftOpenedContextLabel}` : ""}
      </p>
      <Button
        type="button"
        variant="ghost"
        className="ml-auto h-8 shrink-0 gap-1.5 px-2 text-xs"
        onClick={() => setReceiptJournalOpen(true)}
        disabled={!journalStoreId}
        data-testid="pos-receipt-journal-open"
      >
        <SalesOrdersIcon className="h-4 w-4" aria-hidden />
        {t("sell.receiptJournal")}
      </Button>
    </footer>
  );

  const renderPaymentRows = (mobile = false) => (
    <div className="space-y-2">
      {payments.map((payment, index) => (
        <div
          key={index}
          data-testid="pos-payment-row"
          className={cn(
            "grid items-center gap-1.5",
            mobile
              ? "grid-cols-[minmax(0,1fr)_44px]"
              : "grid-cols-[minmax(196px,1.15fr)_minmax(96px,1fr)_24px]",
          )}
        >
          <div className={mobile ? "col-span-2" : undefined}>
            <PosPaymentMethodControl
              compact={!mobile}
              value={payment.method}
              onChange={(method) =>
                setPayments((current) =>
                  current.map((item, itemIndex) =>
                    itemIndex === index ? { ...item, method } : item,
                  ),
                )
              }
              disabled={isLineBusy || completeMutation.isLoading}
            />
          </div>
          <Input
            ref={index === 0 ? firstPaymentAmountRef : undefined}
            value={payments.length === 1 ? cartDisplayTotalDraft : payment.amount}
            onChange={(event) => {
              if (payments.length === 1) return;
              const amount = event.target.value;
              setPayments((current) =>
                current.map((item, itemIndex) => (itemIndex === index ? { ...item, amount } : item)),
              );
            }}
            aria-label={t("sell.paymentAmount")}
            placeholder={t("sell.paymentAmount")}
            inputMode="decimal"
            readOnly={payments.length === 1}
            disabled={isLineBusy || completeMutation.isLoading}
            className={cn("px-2", mobile ? "h-11 text-sm" : "h-6 py-0 text-xs")}
          />
          <Button
            type="button"
            variant="secondary"
            size="icon"
            className={mobile ? "h-11 w-11" : "h-6 w-6"}
            onClick={() => (payments.length === 1 ? addPaymentRow() : removePaymentRow(index))}
            disabled={isLineBusy || completeMutation.isLoading}
            aria-label={payments.length === 1 ? t("sell.addPayment") : tCommon("delete")}
          >
            {payments.length === 1 ? (
              <AddIcon className="h-4 w-4" aria-hidden />
            ) : (
              <DeleteIcon className="h-4 w-4" aria-hidden />
            )}
          </Button>
        </div>
      ))}
      {payments.length > 1 ? (
        <div className="flex items-center justify-between gap-3">
          <Button
            variant="ghost"
            className={cn("px-2 text-xs", mobile ? "h-11" : "h-6")}
            onClick={addPaymentRow}
            disabled={isLineBusy || completeMutation.isLoading}
          >
            <AddIcon className="h-4 w-4" aria-hidden />
            {t("sell.addPayment")}
          </Button>
          {showPaymentTotalSummary ? (
            <p className="text-xs text-muted-foreground">
              {t("sell.paymentTotal")}: {paymentTotalLabel}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const DesktopPosSaleView = () => (
    <div className="min-h-screen bg-muted/40 text-foreground">
      <header className="sticky top-0 z-30 flex min-h-16 flex-wrap border-b border-border bg-background shadow-none lg:h-16 lg:flex-nowrap">
        <Button
          asChild
          className="h-16 shrink-0 rounded-md bg-primary px-5 text-base font-semibold text-primary-foreground hover:bg-primary/90"
        >
          <Link href={posReturnHref}>
            <BackIcon className="h-5 w-5 shrink-0" aria-hidden />
            {fromShiftClose ? t("shifts.returnToClose") : tCommon("back")}
          </Link>
        </Button>

        <div className="flex min-h-16 min-w-0 flex-1 items-center gap-3 bg-card px-4">
          <SearchIcon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          <ScanInput
            ref={lineSearchInputRef}
            context="pos"
            showClearButton
            selectOnInteraction
            value={lineSearch}
            onValueChange={setLineSearch}
            placeholder={t("sell.searchProduct")}
            ariaLabel={t("sell.searchProduct")}
            onResolved={handleScanResolved}
            supportsTabSubmit
            autoFocus={hasOpenShift}
            showDropdown={false}
            disabled={!hasOpenShift}
            className="min-w-0 flex-1"
            inputClassName="h-12 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0"
          />
          {photoSearch}
          {PosHeaderTools()}
        </div>

        <div className="grid min-h-12 w-full gap-0 border-t border-border bg-muted/30 lg:w-[480px] lg:border-l lg:border-t-0 2xl:w-[520px]">
          <div className="flex min-w-0 items-center gap-2 px-3 py-2">
            {!hasOpenShift ? <Badge
              variant="warning"
              className="h-8 shrink-0 px-3 text-xs font-semibold"
            >
              {shiftStatePending
                ? tCommon("loading")
                : shiftStateError
                  ? tCommon("notAvailable")
                  : t("entry.shiftClosed")}
            </Badge> : null}
            <Popover open={customerSelectorOpen} onOpenChange={setCustomerSelectorOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 min-w-0 flex-1 justify-between gap-2 px-2 text-sm font-medium"
                  disabled={!hasOpenShift || !activeStoreId}
                  aria-expanded={customerSelectorOpen}
                >
                  <span className="truncate">
                    {currentCustomer
                      ? currentCustomerDetails
                        ? `${currentCustomerLabel} · ${currentCustomerDetails}`
                        : currentCustomerLabel
                      : t("sell.retailCustomer")}
                  </span>
                  <ChevronDownIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                </Button>
              </PopoverTrigger>
              {currentCustomer ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  onClick={openCustomerEdit}
                  disabled={!currentCustomer.id || updateCustomerProfileMutation.isLoading}
                  aria-label={t("sell.editCustomer")}
                  title={t("sell.editCustomer")}
                >
                  {updateCustomerProfileMutation.isLoading ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <EditIcon className="h-3.5 w-3.5" aria-hidden />
                  )}
                </Button>
              ) : null}
              {currentCustomer ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  onClick={() => void handleClearCustomer()}
                  disabled={updateCustomerMutation.isLoading}
                  aria-label={t("sell.clearCustomer")}
                  title={t("sell.clearCustomer")}
                >
                  {updateCustomerMutation.isLoading ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <CloseIcon className="h-3.5 w-3.5" aria-hidden />
                  )}
                </Button>
              ) : null}
              {customerSelectorOpen ? (
                <PopoverContent
                  align="start"
                  sideOffset={8}
                  className="max-h-[70vh] w-[var(--radix-popover-trigger-width)] overflow-y-auto p-0"
                >
                  <div className="space-y-3 p-3">
                    <div className="flex gap-2">
                      <SearchInput
                        value={customerSearch}
                        onValueChange={setCustomerSearch}
                        placeholder={t("sell.customerSearchPlaceholder")}
                        autoFocus
                      />
                      <Button
                        type="button"
                        variant={customerCreateOpen ? "default" : "secondary"}
                        size="icon"
                        className="h-10 w-10 shrink-0"
                        onClick={() => setCustomerCreateOpen((current) => !current)}
                        aria-label={t("sell.createCustomer")}
                        title={t("sell.createCustomer")}
                      >
                        <AddIcon className="h-4 w-4" aria-hidden />
                      </Button>
                    </div>
                    <Button
                      type="button"
                      variant={currentCustomer ? "secondary" : "default"}
                      className="h-10 w-full justify-start"
                      onClick={() => void handleClearCustomer()}
                      disabled={updateCustomerMutation.isLoading}
                    >
                      {t("sell.selectRetailCustomer")}
                    </Button>
                  </div>

                  {customerCreateOpen ? (
                    <CustomerCreatePanel
                      name={newCustomerName}
                      email={newCustomerEmail}
                      phone={newCustomerPhone}
                      address={newCustomerAddress}
                      namePlaceholder={t("sell.customerNamePlaceholder")}
                      emailPlaceholder={t("sell.customerEmailPlaceholder")}
                      phonePlaceholder={t("sell.customerPhonePlaceholder")}
                      addressPlaceholder={t("sell.customerAddressPlaceholder")}
                      submitLabel={t("sell.createCustomer")}
                      isLoading={createCustomerMutation.isLoading}
                      disabled={createCustomerMutation.isLoading || !activeStoreId}
                      onNameChange={setNewCustomerName}
                      onEmailChange={setNewCustomerEmail}
                      onPhoneChange={setNewCustomerPhone}
                      onAddressChange={setNewCustomerAddress}
                      onSubmit={() => void handleCreateCustomer()}
                    />
                  ) : null}

                  {customerSearchQuery.isLoading || customerSearchQuery.isFetching ? (
                    <div className="flex items-center justify-center gap-2 border-t border-border py-5 text-sm text-muted-foreground">
                      <Spinner className="h-4 w-4" />
                      {tCommon("loading")}
                    </div>
                  ) : null}

                  {customerSearchQuery.error ? (
                    <div className="bazaar-admin-error m-3">
                      {translateError(tErrors, customerSearchQuery.error)}
                    </div>
                  ) : null}

                  {!customerSearchQuery.isLoading &&
                  !customerSearchQuery.error &&
                  !(customerSearchQuery.data?.items.length ?? 0) ? (
                    <div className="border-t border-border px-4 py-5 text-center text-sm text-muted-foreground">
                      {t("sell.customerNotFound")}
                    </div>
                  ) : null}

                  {customerSearchQuery.data?.items.length ? (
                    <div className="divide-y divide-border border-t border-border">
                      {customerSearchQuery.data.items.map((customer) => (
                        <button
                          key={customer.id}
                          type="button"
                          className="flex w-full flex-col gap-1 px-4 py-3 text-left transition hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => {
                            void handleSelectCustomer({
                              id: customer.id,
                              name: customer.name,
                              email: customer.email,
                              phone: customer.phone,
                              address: customer.address,
                            });
                          }}
                          disabled={updateCustomerMutation.isLoading}
                        >
                          <span className="font-medium text-foreground">{customer.name}</span>
                          <span className="text-sm text-muted-foreground">
                            {[customer.phone, customer.email].filter(Boolean).join(" · ") ||
                              t("sell.customerNoContact")}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </PopoverContent>
              ) : null}
            </Popover>
          </div>
        </div>
      </header>

      {shiftStatePending ? (
        <section className="grid min-h-[calc(100vh-4rem)] place-items-center p-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Spinner className="h-4 w-4" />
            {tCommon("loading")}
          </div>
        </section>
      ) : shiftStateError ? (
        <section className="grid min-h-[calc(100vh-4rem)] place-items-center p-4">
          <section className="bazaar-admin-error w-full max-w-xl">
            <p>{translateError(tErrors, entryError)}</p>
            <Button className="mt-3" variant="secondary" onClick={() => void retryEntry()}>
              {tCommon("tryAgain")}
            </Button>
          </section>
        </section>
      ) : !hasOpenShift ? (
        <section className="grid min-h-[calc(100vh-4rem)] place-items-center p-4">
          <section className="bazaar-admin-surface w-full max-w-xl p-6">
            {DesktopRegisterContext()}
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="text-lg font-semibold text-foreground">{t("entry.shiftClosed")}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t("sell.openShiftFirst")}</p>
              </div>
              {registerId ? (
                <Button asChild>
                  <Link href={`/pos?registerId=${registerId}`}>{t("sell.openShiftFirst")}</Link>
                </Button>
              ) : null}
            </div>
          </section>
        </section>
      ) : (
        <section className="grid min-h-[calc(100dvh-4rem)] pb-20 lg:h-[calc(100dvh-4rem)] lg:grid-cols-[minmax(0,1fr)_480px] lg:pb-0 2xl:grid-cols-[minmax(0,1fr)_520px]">
          <section className="flex min-h-0 flex-col bg-muted/40">
            <div className="min-h-14 overflow-x-auto border-b border-border bg-card px-4 py-3 shadow-none">
              <div className="flex w-max min-w-full items-center justify-center gap-2">
                <Button
                  type="button"
                  variant={selectedCategory ? "secondary" : "default"}
                  className="h-10 shrink-0 rounded-md"
                  onClick={() => {
                    setSelectedCategory("");
                    setLineSearch("");
                  }}
                >
                  <TagIcon className="h-4 w-4" aria-hidden />
                  {t("sell.allProducts")}
                </Button>
                {visibleProductCategories.map((category) => (
                  <Button
                    key={category}
                    type="button"
                    variant={selectedCategory === category ? "default" : "secondary"}
                    className="h-10 shrink-0 rounded-md"
                    onClick={() => setSelectedCategory(category)}
                  >
                    {categoryLabel(category)}
                  </Button>
                ))}
              </div>
            </div>

            {activeDraft && !saleId ? (
              <div className="bazaar-admin-status-tile-warning mx-4 mt-4">
                <p className="font-semibold text-foreground">{t("sell.draftDetectedTitle")}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("sell.draftDetectedHint", { number: activeDraft?.number ?? "" })}
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Button
                    type="button"
                    className="w-full sm:w-auto"
                    onClick={handleResumeActiveDraft}
                    disabled={isLineBusy || completeMutation.isLoading}
                  >
                    {t("sell.resumeDraft")}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full sm:w-auto"
                    onClick={() => void handleDiscardActiveDraft()}
                    disabled={isLineBusy || completeMutation.isLoading}
                  >
                    {cancelDraftMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
                    {t("sell.discardSale")}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
              {catalogProductsQuery.error ? (
                <QueryErrorState
                  className="mb-4"
                  error={catalogProductsQuery.error}
                  onRetry={() => void catalogProductsQuery.refetch()}
                />
              ) : null}

              {productGridLoading ? (
                <div className="flex min-h-[180px] items-center justify-center gap-2 text-sm text-muted-foreground">
                  <Spinner className="h-4 w-4" />
                  {tCommon("loading")}
                </div>
              ) : null}

              {!catalogProductsQuery.error && !productGridLoading && !visibleProducts.length ? (
                <div className="bazaar-admin-empty min-h-[260px]">
                  <div>
                    <SearchIcon className="mx-auto h-7 w-7 text-muted-foreground" aria-hidden />
                    <p className="mt-3">
                      {hasSearchTerm || selectedCategory
                        ? t("sell.noSearchResults")
                        : t("sell.catalogEmpty")}
                    </p>
                  </div>
                </div>
              ) : null}

              {visibleProducts.length ? (
                <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
                  {visibleProducts.map((product) => (
                    <PosProductButton
                      key={product.id}
                      product={product}
                      variant="desktop"
                      disabled={cancelDraftMutation.isLoading || completeMutation.isLoading}
                      cartQty={cartQtyByProductId.get(product.id) ?? 0}
                      addProductLabel={t("sell.addProduct")}
                      decreaseQtyLabel={t("sell.decreaseQty")}
                      increaseQtyLabel={t("sell.increaseQty")}
                      priceMissingLabel={t("sell.priceMissing")}
                      formatSaleMoney={formatSaleMoney}
                      stockMeta={stockMeta}
                      onProductClick={handleProductClick}
                      onChooseVariant={handleChooseProductVariant}
                      chooseVariantLabel={t("tools.chooseVariant")}
                      onProductDecrement={handleProductDecrement}
                      onPhotoPreview={setPhotoPreview}
                    />
                  ))}
                </div>
              ) : null}
              {renderCatalogPagination()}
            </div>

            {DesktopRegisterContext()}
          </section>

          <aside
            data-baam-obstacle
            className={`fixed inset-x-0 bottom-0 z-40 flex max-h-[88vh] min-h-[76px] flex-col rounded-t-lg border border-border bg-card shadow-lg transition-transform duration-200 lg:static lg:z-auto lg:max-h-none lg:min-h-0 lg:translate-y-0 lg:rounded-none lg:border-y-0 lg:border-l lg:border-r-0 lg:shadow-none lg:ring-0 ${
              mobileCheckoutOpen ? "translate-y-0" : "translate-y-[calc(100%-76px)]"
            }`}
          >
            <button
              type="button"
              className="flex h-[76px] shrink-0 items-center justify-between gap-3 border-b border-border px-4 text-left lg:hidden"
              onClick={() => setMobileCheckoutOpen((current) => !current)}
              aria-expanded={mobileCheckoutOpen}
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">{checkoutPanelTitle}</p>
                <p className="truncate text-xs text-muted-foreground">{checkoutSheetSummary}</p>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-base font-bold text-foreground">
                  {hasCartLines
                    ? formatSaleMoney(cartTotalKgs)
                    : showCompletedSale
                      ? t("sell.done")
                      : formatSaleMoney(0)}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {mobileCheckoutOpen ? t("sell.hideCart") : t("sell.openCart")}
                </p>
              </div>
            </button>

            {showCompletedSale && lastCompletedSale ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="border-b border-border px-5 py-5">
                  <Badge variant={autoReceiptStatus === "failed" ? "danger" : "success"}>
                    {t("sell.saleCompletedTitle")}
                  </Badge>
                  <h2 className="mt-4 text-xl font-semibold text-foreground">
                    {t("sell.completeSuccess", { number: lastCompletedSale.number })}
                  </h2>
                  <p
                    className={`mt-2 text-sm ${
                      autoReceiptStatus === "failed" ? "text-danger" : "text-muted-foreground"
                    }`}
                  >
                    {receiptStatusLabel}
                  </p>
                </div>
                <div className="flex min-h-0 flex-1 flex-col justify-between gap-5 overflow-y-auto p-5">
                  <div className="space-y-3">
                    {completedLoyalty}
                    <SalesDocumentActions orderId={lastCompletedSale.id} number={lastCompletedSale.number} className="w-full" />
                    <Button type="button" className="h-12 w-full" onClick={handleStartNewSale}>
                      {t("sell.newSale")}
                    </Button>
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        variant="secondary"
                        onClick={() => {
                          void handleReceiptPdf("print", "precheck");
                        }}
                        disabled={Boolean(receiptAction)}
                      >
                        {receiptAction?.mode === "print" && receiptAction.kind === "precheck" ? (
                          <Spinner className="h-4 w-4" />
                        ) : (
                          <PrintIcon className="h-4 w-4" aria-hidden />
                        )}
                        {t("sell.printPrecheck")}
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          void handleReceiptPdf("download", "precheck");
                        }}
                        disabled={Boolean(receiptAction)}
                      >
                        {receiptAction?.mode === "download" && receiptAction.kind === "precheck" ? (
                          <Spinner className="h-4 w-4" />
                        ) : (
                          <DownloadIcon className="h-4 w-4" aria-hidden />
                        )}
                        {t("sell.downloadPrecheck")}
                      </Button>
                    </div>
                    {lastCompletedSale.kkmStatus === "SENT" ? (
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          variant="secondary"
                          onClick={() => {
                            void handleReceiptPdf("print", "fiscal");
                          }}
                          disabled={Boolean(receiptAction)}
                        >
                          {receiptAction?.mode === "print" && receiptAction.kind === "fiscal" ? (
                            <Spinner className="h-4 w-4" />
                          ) : (
                            <PrintIcon className="h-4 w-4" aria-hidden />
                          )}
                          {t("sell.printFiscalReceipt")}
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => {
                            void handleReceiptPdf("download", "fiscal");
                          }}
                          disabled={Boolean(receiptAction)}
                        >
                          {receiptAction?.mode === "download" && receiptAction.kind === "fiscal" ? (
                            <Spinner className="h-4 w-4" />
                          ) : (
                            <DownloadIcon className="h-4 w-4" aria-hidden />
                          )}
                          {t("sell.downloadFiscalReceipt")}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <p className="text-center text-xs text-muted-foreground">
                    {t("sell.receiptActionsHint")}
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="flex min-h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-3 py-1">
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <p className="truncate text-sm font-semibold text-foreground">
                        {checkoutPanelTitle}
                      </p>

                    </div>
                  </div>
                  {saleId ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-7 shrink-0 px-3 text-xs"
                      onClick={handleDiscardSale}
                      disabled={isLineBusy || completeMutation.isLoading}
                    >
                      {cancelDraftMutation.isLoading || editCompletedSaleMutation.isLoading ? (
                        <Spinner className="h-3.5 w-3.5" />
                      ) : null}
                      {isCompletedSaleEdit ? tCommon("cancel") : t("sell.discardSale")}
                    </Button>
                  ) : null}
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
                  {saleId && saleQuery.error ? (
                    <div className="bazaar-admin-error m-4">
                      {translateError(tErrors, saleQuery.error)}
                    </div>
                  ) : null}

                  {saleId && saleQuery.isLoading && !hasCartLines ? (
                    <div className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
                      <Spinner className="h-4 w-4" />
                      {tCommon("loading")}
                    </div>
                  ) : null}

                  {!hasCartLines && !saleQuery.isLoading && !saleQuery.error ? (
                    <div className="grid min-h-[300px] place-items-center p-6 text-center">
                      <div>
                        <div className="mx-auto grid h-12 w-12 place-items-center rounded-lg border border-dashed border-border bg-muted/30 text-muted-foreground">
                          <EmptyIcon className="h-5 w-5" aria-hidden />
                        </div>
                        <p className="mt-4 text-sm font-medium text-foreground">
                          {t("sell.emptyCartTitle")}
                        </p>
                        <p className="mt-1 max-w-xs text-sm text-muted-foreground">
                          {t("sell.emptyCartHint")}
                        </p>
                      </div>
                    </div>
                  ) : null}

                  {hasCartLines ? (
                    <div className="divide-y divide-border">
                      {saleLines.map((line) => {
                        const lineDiscountKgs = lineDiscountById.get(line.id) ?? 0;
                        const lineNetTotalKgs = roundMoney(
                          Math.max(0, line.lineTotalKgs - lineDiscountKgs),
                        );

                        return (
                          <div
                            key={line.id}
                            className="px-3 py-1"
                            data-testid="pos-cart-line"
                            data-product-id={getCartLineProductId(line)}
                          >
                            <div className="flex gap-2">
                              {line.product.primaryImage ? (
                                <PosProductPhotoButton photo={{ name: line.product.name, url: line.product.primaryImage }}
                                  onPreview={setPhotoPreview} className="h-8 w-8 shrink-0 rounded-md border border-border"
                                  imageClassName="h-full w-full object-cover" />
                              ) : (
                                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-dashed border-border bg-muted/40 text-muted-foreground">
                                  <EmptyIcon className="h-4 w-4" aria-hidden />
                                </span>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <p className="break-words text-[13px] font-medium leading-4 text-foreground">
                                      {line.product.name}{line.variant?.name ? ` · ${line.variant.name}` : ""}{line.manualPrice ? <span className="ml-1 text-xs text-muted-foreground" title={t("tools.manualPrice")} aria-label={t("tools.manualPrice")}>*</span> : null}
                                      {line.product.isBundle ? ` · ${t("sell.bundle")}` : ""}
                                    </p>

                                  </div>

                                  <p
                                    className="shrink-0 whitespace-nowrap text-right text-[13px] font-semibold leading-4 text-foreground"
                                    data-testid="pos-line-total"
                                  >
                                    {formatSaleMoney(lineNetTotalKgs)}
                                  </p>
                                </div>
                                <div className="mt-0.5 grid grid-cols-[minmax(0,1fr)_24px] items-center gap-2">
                                  <div className="flex min-w-0 items-center gap-2">
                                    <div
                                      className="order-2 flex min-w-0 flex-1 items-center gap-1.5"
                                      data-pos-control="price"
                                    >
                                      <Input
                                        data-testid="pos-line-price"
                                        value={
                                          lineInputDrafts[line.id]?.price ??
                                          formatSaleMoneyDraft(line.unitPriceKgs)
                                        }
                                        aria-label={t("sell.unitPrice")}
                                        title={t("sell.unitPrice")}
                                        inputMode="decimal"
                                        className="h-6 w-20 rounded-md px-1.5 py-0 text-xs font-medium text-foreground shadow-none focus-visible:ring-1"
                                        onFocus={(event) => event.currentTarget.select()}
                                        onChange={(event) =>
                                          handleUpdateLinePrice(line.id, event.currentTarget.value)
                                        }
                                        onBlur={() => handleLinePriceBlur(line)}
                                        onKeyDown={(event) => {
                                          if (event.key === "Enter") {
                                            event.preventDefault();
                                            event.currentTarget.blur();
                                          }
                                          if (event.key === "Escape") {
                                            setLineInputDrafts((current) => ({
                                              ...current,
                                              [line.id]: {
                                                ...current[line.id],
                                                price: formatSaleMoneyDraft(line.unitPriceKgs),
                                              },
                                            }));
                                            event.currentTarget.blur();
                                          }
                                        }}
                                        disabled={
                                          cancelDraftMutation.isLoading ||
                                          completeMutation.isLoading
                                        }
                                      />
                                      {lineDiscountKgs > 0 ? (
                                        <span className="truncate text-[11px] leading-4 text-muted-foreground">
                                          {t("sell.discount")} {formatSaleMoney(lineDiscountKgs)}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div
                                      className="order-1 inline-flex min-w-[88px] shrink-0 items-center overflow-hidden rounded-md border border-border bg-background"
                                      data-pos-control="quantity"
                                    >
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-7 rounded-md text-base font-semibold leading-none text-foreground"
                                        onClick={() =>
                                          handleUpdateQty(
                                            line.id,
                                            String(roundQuantity(Math.max(minimumCartQuantity(line), line.qty - cartQuantityStep(line)))),
                                          )
                                        }
                                        disabled={
                                          line.qty <= minimumCartQuantity(line) ||
                                          cancelDraftMutation.isLoading ||
                                          completeMutation.isLoading
                                        }
                                        aria-label={t("sell.decreaseQty")}
                                      >
                                        −
                                      </Button>
                                      <Input
                                        data-testid="pos-line-qty"
                                        value={lineInputDrafts[line.id]?.qty ?? String(line.qty)}
                                        onChange={(event) =>
                                          handleUpdateQty(line.id, event.currentTarget.value)
                                        }
                                        onFocus={(event) => event.currentTarget.select()}
                                        onBlur={() => handleQtyBlur(line)}
                                        className="h-6 w-12 rounded-md border-y-0 px-1 py-0 text-center text-xs shadow-none focus-visible:ring-0"
                                        inputMode="decimal"
                                        aria-label={t("sell.cartQty")}
                                        disabled={
                                          cancelDraftMutation.isLoading ||
                                          completeMutation.isLoading
                                        }
                                      />
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-7 rounded-md text-base font-semibold leading-none text-foreground"
                                        onClick={() =>
                                          handleUpdateQty(line.id, String(roundQuantity(line.qty + cartQuantityStep(line))))
                                        }
                                        disabled={
                                          cancelDraftMutation.isLoading ||
                                          completeMutation.isLoading
                                        }
                                        aria-label={t("sell.increaseQty")}
                                      >
                                        +
                                      </Button>
                                    </div>
                                  </div>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
                                    onClick={() => handleRemoveLine(line.id)}
                                    disabled={isLineBusy || completeMutation.isLoading}
                                    aria-label={tCommon("delete")}
                                  >
                                    <DeleteIcon className="h-4 w-4" aria-hidden />
                                  </Button>
                                </div>
                              </div>
                            </div>
                            {saleMarkingEnabled && line.product.complianceFlags?.requiresMarking ? (
                              <div className="mt-2 space-y-1.5 rounded-md border border-border bg-muted/20 p-2">
                                <p className="text-[11px] text-muted-foreground">
                                  {t("sell.markingLabel")}
                                  {saleMarkingMode === "REQUIRED_ON_SALE"
                                    ? ` · ${t("sell.markingRequired")}`
                                    : ""}
                                </p>
                                <Input
                                  value={markingInput[line.id] ?? ""}
                                  onChange={(event) =>
                                    setMarkingInput((current) => ({
                                      ...current,
                                      [line.id]: event.target.value,
                                    }))
                                  }
                                  placeholder={t("sell.markingPlaceholder")}
                                  className="h-6 px-2 py-0 text-xs"
                                />
                                <div className="flex items-center justify-between gap-2">
                                  <p className="text-[11px] text-muted-foreground">
                                    {t("sell.markingCapturedCount", {
                                      count: line.markingCodes.length,
                                    })}
                                  </p>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    className="h-6 px-3 text-xs"
                                    onClick={() => handleSaveMarkingCodes(line.id)}
                                    disabled={isLineBusy || completeMutation.isLoading}
                                  >
                                    {t("sell.markingSave")}
                                  </Button>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                {hasCartLines ? (
                  <div
                    ref={paymentsSectionRef}
                    data-baam-obstacle="action"
                    data-testid="pos-checkout-footer"
                    className="flex max-h-[min(55dvh,420px)] shrink-0 flex-col border-t border-border bg-card"
                  >
                    <div className="min-h-0 space-y-2 overflow-y-auto px-3 py-2">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-6 shrink-0 px-2 text-xs"
                            aria-expanded={discountEditorOpen}
                            data-pos-discount-editor-toggle
                            onClick={() => void toggleDesktopDiscountEditor()}
                            disabled={isLineBusy || completeMutation.isLoading}
                          >
                            {cartDiscountKgs > 0
                              ? `${t("sell.discount")} ${formatSaleMoney(cartDiscountKgs)}`
                              : `+ ${t("sell.addDiscount")}`}
                          </Button>
                          {cartDiscountKgs > 0 ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-danger hover:text-danger"
                              aria-label={t("sell.removeDiscount")}
                              disabled={isLineBusy || completeMutation.isLoading}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => void handleRemoveSaleDiscount()}
                            >
                              <CloseIcon className="h-3.5 w-3.5" aria-hidden />
                            </Button>
                          ) : null}
                          {cartDiscountKgs > 0 ? (
                            <span className="text-[11px] text-muted-foreground">
                              {t("sell.subtotal")} {formatSaleMoney(cartSubtotalKgs)}
                            </span>
                          ) : null}
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-[11px] text-muted-foreground">{t("sell.amountDue")}</p>
                          <p
                            className="whitespace-nowrap text-xl font-bold leading-6"
                            data-testid="pos-cart-total"
                          >
                            {formatSaleMoney(cartTotalKgs)}
                          </p>
                        </div>
                      </div>
                      {discountEditorOpen ? (
                        <div className="rounded-md border border-border/60 bg-muted/5 p-2">
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-xs font-medium text-foreground">{t("sell.saleDiscount")}</p>
                            {renderDiscountMode("h-6 px-2 text-xs")}
                          </div>
                          <div className="mt-1.5 grid gap-1.5 sm:grid-cols-[minmax(0,1fr)_auto]">
                            <Input
                              value={discountDraft}
                              onChange={(event) => setDiscountDraft(event.target.value)}
                              onBlur={(event) => {
                                if (discountMode === "AMOUNT" && !(event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest("[data-pos-discount-mode], [data-pos-discount-editor-toggle]"))) void handleUpdateDiscount();
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  if (discountMode === "PERCENTAGE") void handleUpdateDiscount();
                                  else event.currentTarget.blur();
                                }
                              }}
                              aria-label={t("sell.saleDiscount")}
                              placeholder={t("sell.discountPlaceholder")}
                              inputMode="decimal"
                              disabled={isLineBusy || completeMutation.isLoading}
                              className="h-6 px-2 py-0 text-xs"
                            />
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              className="h-6 px-2.5 text-xs"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => void handleUpdateDiscount()}
                              disabled={isLineBusy || completeMutation.isLoading}
                            >
                              {updateDiscountMutation.isLoading ? <Spinner className="h-3.5 w-3.5" /> : null}
                              {t("sell.applyDiscount")}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                      <div className="flex flex-wrap items-center justify-between gap-x-3">
                        <div className="[&_[data-testid=pos-sale-options]]:min-h-6 [&_label]:min-h-6 [&_label]:text-xs [&_button]:h-6">
                          {saleOptions}
                        </div>
                        <label className="ml-auto flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
                          <span>{t("sell.sellInDebt")}</span>
                          <Switch
                            checked={sellInDebt}
                            onCheckedChange={handleSellInDebtChange}
                            disabled={isCompletedSaleEdit}
                          />
                        </label>
                      </div>
                      {sellInDebt ? (
                        <div className="space-y-1.5 rounded-md border border-warning/25 bg-warning/10 p-2">
                          <p className="text-xs text-muted-foreground">{t("sell.sellInDebtHint")}</p>
                          <label className="block text-xs font-medium">
                            {t("sell.debtFullName")}
                            <Input
                              value={debtFullName}
                              onChange={(event) => setDebtFullName(event.target.value)}
                              placeholder={t("sell.debtFullNamePlaceholder")}
                              disabled={isLineBusy || completeMutation.isLoading}
                              className="mt-1 h-6 px-2 py-0 text-xs"
                            />
                          </label>
                        </div>
                      ) : (
                        renderPaymentRows()
                      )}
                    </div>
                    <div
                      className={cn(
                        "grid shrink-0 gap-2 px-3 pb-3 pt-1",
                        !isCompletedSaleEdit && "grid-cols-2",
                      )}
                    >
                      {!isCompletedSaleEdit ? (
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-7 min-w-0 rounded-md px-2 text-xs font-semibold"
                          data-baam-obstacle="action"
                          onClick={() => void handleHoldReceipt()}
                          disabled={!saleId || !hasCartLines || isLineBusy || completeMutation.isLoading}
                        >
                          {holdDraftMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
                          {t("sell.holdReceipt")}
                        </Button>
                      ) : null}
                      <Button
                        className="h-7 min-w-0 rounded-md bg-success px-2 text-xs font-semibold text-success-foreground hover:bg-success/90 disabled:bg-success/40 disabled:text-success-foreground/70"
                        data-baam-obstacle="action"
                        onClick={handleComplete}
                        disabled={completeDisabled}
                      >
                        {completeMutation.isLoading || editCompletedSaleMutation.isLoading ? (
                          <Spinner className="h-4 w-4" />
                        ) : null}
                        {isCompletedSaleEdit
                          ? t("sell.saveReceiptCorrection")
                          : sellInDebt
                            ? t("sell.completeDebtSale")
                            : t("sell.completeSale")}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </aside>
        </section>
      )}
      {PosToolsDialogs()}
    </div>
  );

  const MobileCustomerSheet = () => {
    if (!customerSelectorOpen) {
      return null;
    }

    return (
      <div className="fixed inset-0 z-[70] md:hidden">
        <button
          type="button"
          className="absolute inset-0 bg-black/35"
          onClick={() => setCustomerSelectorOpen(false)}
          aria-label={tCommon("close")}
        />
        <section
          role="dialog"
          aria-modal="true"
          aria-label={t("sell.customerSelectorTitle")}
          className="absolute inset-x-0 bottom-0 max-h-[86dvh] overflow-y-auto rounded-t-lg border border-border bg-background p-4 shadow-lg"
          style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-foreground">
                {t("sell.customerSelectorTitle")}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {t("sell.customerSelectorSubtitle")}
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              className="h-11 w-11 shrink-0"
              onClick={() => setCustomerSelectorOpen(false)}
              aria-label={tCommon("close")}
            >
              <CloseIcon className="h-4 w-4" aria-hidden />
            </Button>
          </div>

          <div className="mt-4 space-y-3">
            <div className="flex gap-2">
              <SearchInput
                value={customerSearch}
                onValueChange={setCustomerSearch}
                placeholder={t("sell.customerSearchPlaceholder")}
                autoFocus
                className="h-12"
              />
              <Button
                type="button"
                variant={customerCreateOpen ? "default" : "secondary"}
                size="icon"
                className="h-12 w-12 shrink-0"
                onClick={() => setCustomerCreateOpen((current) => !current)}
                aria-label={t("sell.createCustomer")}
                title={t("sell.createCustomer")}
              >
                <AddIcon className="h-4 w-4" aria-hidden />
              </Button>
            </div>
            <Button
              type="button"
              variant={currentCustomer ? "secondary" : "default"}
              className="h-12 w-full justify-start"
              onClick={() => void handleClearCustomer()}
              disabled={updateCustomerMutation.isLoading}
            >
              {t("sell.selectRetailCustomer")}
            </Button>
          </div>

          {customerCreateOpen ? (
            <CustomerCreatePanel
              name={newCustomerName}
              email={newCustomerEmail}
              phone={newCustomerPhone}
              address={newCustomerAddress}
              namePlaceholder={t("sell.customerNamePlaceholder")}
              emailPlaceholder={t("sell.customerEmailPlaceholder")}
              phonePlaceholder={t("sell.customerPhonePlaceholder")}
              addressPlaceholder={t("sell.customerAddressPlaceholder")}
              submitLabel={t("sell.createCustomer")}
              isLoading={createCustomerMutation.isLoading}
              disabled={createCustomerMutation.isLoading || !activeStoreId}
              onNameChange={setNewCustomerName}
              onEmailChange={setNewCustomerEmail}
              onPhoneChange={setNewCustomerPhone}
              onAddressChange={setNewCustomerAddress}
              onSubmit={() => void handleCreateCustomer()}
            />
          ) : null}

          {customerSearchQuery.isLoading || customerSearchQuery.isFetching ? (
            <div className="bazaar-admin-empty mt-4 min-h-[8rem] gap-2 py-5">
              <Spinner className="h-4 w-4" />
              {tCommon("loading")}
            </div>
          ) : null}

          {customerSearchQuery.error ? (
            <div className="bazaar-admin-error mt-4">
              {translateError(tErrors, customerSearchQuery.error)}
            </div>
          ) : null}

          {!customerSearchQuery.isLoading &&
          !customerSearchQuery.error &&
          !(customerSearchQuery.data?.items.length ?? 0) ? (
            <div className="bazaar-admin-empty mt-4 min-h-[8rem] px-4 py-5">
              {t("sell.customerNotFound")}
            </div>
          ) : null}

          {customerSearchQuery.data?.items.length ? (
            <div className="bazaar-admin-table-shell mt-4 divide-y divide-border">
              {customerSearchQuery.data.items.map((customer) => (
                <button
                  key={customer.id}
                  type="button"
                  className="flex min-h-14 w-full flex-col gap-1 px-4 py-3 text-left transition hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    void handleSelectCustomer({
                      id: customer.id,
                      name: customer.name,
                      email: customer.email,
                      phone: customer.phone,
                      address: customer.address,
                    });
                  }}
                  disabled={updateCustomerMutation.isLoading}
                >
                  <span className="font-medium text-foreground">{customer.name}</span>
                  <span className="text-sm text-muted-foreground">
                    {[customer.phone, customer.email].filter(Boolean).join(" · ") ||
                      t("sell.customerNoContact")}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </section>
      </div>
    );
  };

  const MobilePosView = () => {
    const mobileRedesignActive = isPhoneScreen === true;

    if (mobileRedesignActive) {
      const showMobileRegisterPanel = !registerId || !selectedRegister || !hasOpenShift;
      const activeLine = mobileActiveLineId
        ? (saleLines.find((line) => line.id === mobileActiveLineId) ??
          saleLines.find((line) => line.serverLineId === mobileActiveLineId) ??
          saleLines.find((line) => {
            const remoteLineId = optimisticLineServerIdsRef.current[mobileActiveLineId];
            return Boolean(
              remoteLineId && (line.id === remoteLineId || line.serverLineId === remoteLineId),
            );
          }) ??
          null)
        : null;
      const saleDocument = isCompletedSaleEdit ? journalSelectedSale : sale;
      const documentDateLabel = saleDocument?.createdAt
        ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" }).format(new Date(saleDocument.createdAt))
        : tCommon("notAvailable");
      const mobileStoreName = saleDocument?.store.name ?? activeShift?.store.name ?? selectedRegister?.store.name ?? tCommon("notAvailable");
      const orderStatusLabel = saleDocument
        ? saleStatusLabel(saleDocument.status)
        : saleId ? tCommon(saleQuery.isInitialLoading ? "loading" : "notAvailable") : t("sell.mobile.newStatus");
      const loyalty = saleDocument?.loyalty;
      const canEditDocumentDiscount = isCompletedSaleEdit
        ? Boolean(saleDocument && (!loyalty || loyalty.status === "RELEASED"))
        : hasOpenShift && saleDocument?.status === CustomerOrderStatus.DRAFT && !saleDocument.isHeld;
      const canEditDiscount = Boolean(saleId && hasCartLines && canEditDocumentDiscount);

      const handleMobileDone = () => {
        if (mobileScreen !== "sale") {
          setMobileScreen("sale");
          return;
        }
        if (!hasCartLines) {
          return;
        }
        if (mobileSaleTab !== "payment") {
          setMobileSaleTab("payment");
          return;
        }
        void handleComplete();
      };

      const openMobileLineSheet = (lineId: string, mode: "price" | "qty" = "qty") => {
        setMobileActiveLineId(lineId);
        setMobileLineInputMode(mode);
        setMobileKeypadReplaceNext(true);
      };

      const closeMobileLineSheet = () => {
        if (activeLine) {
          handleQtyBlur(activeLine);
          handleLinePriceBlur(activeLine);
        }
        setMobileActiveLineId(null);
        setMobilePendingProductId(null);
        setMobilePendingLineInputMode("qty");
        setMobileKeypadReplaceNext(true);
        setMobileScreen("sale");
        setMobileSaleTab("document");
      };

      const confirmMobileLineSheet = () => {
        closeMobileLineSheet();
        setMobileScreen("sale");
        setMobileSaleTab("document");
      };

      const handleMobileProductSelect = (product: PosCatalogProduct) => {
        if (product.variantCount && !canDirectlyAddPosBaseProduct(product)) {
          void handleAddLine(product.id, product);
          return;
        }
        const now = Date.now();
        if (
          pendingAddProductIdsRef.current.has(product.id) ||
          mobilePendingProductId === product.id ||
          (mobileProductSelectLocksRef.current[product.id] ?? 0) > now
        ) {
          return;
        }
        mobileProductSelectLocksRef.current[product.id] = now + 700;
        window.setTimeout(() => {
          if ((mobileProductSelectLocksRef.current[product.id] ?? 0) <= Date.now()) {
            delete mobileProductSelectLocksRef.current[product.id];
          }
        }, 700);

        const existingLine = findCartLineForProduct(getCurrentCartLines(), product.id);
        const startsWithPrice = (product.effectivePriceKgs ?? product.basePriceKgs) === null;
        setMobileLineInputMode(startsWithPrice ? "price" : "qty");
        setMobilePendingLineInputMode(startsWithPrice ? "price" : "qty");
        setMobileKeypadReplaceNext(true);

        if (existingLine) {
          setMobileActiveLineId(existingLine.id);
          return;
        }

        setMobilePendingProductId(product.id);
        void trackCartSyncPromise(
          handleAddLine(product.id, product, { refocusSearch: false, incrementExisting: false }),
        );
      };

      const handleMobileRemoveActiveLine = () => {
        if (!activeLine) {
          return;
        }
        const lineId = activeLine.id;
        setMobileActiveLineId(null);
        setMobilePendingProductId(null);
        setMobilePendingLineInputMode("qty");
        setMobileKeypadReplaceNext(true);
        setMobileScreen("sale");
        setMobileSaleTab("document");
        void trackCartSyncPromise(handleRemoveLine(lineId));
      };

      const openMobileDiscountEditor = () => {
        if (!saleId || !hasCartLines || isLineBusy || completeMutation.isLoading) {
          return;
        }
        setDiscountMode("AMOUNT");
        setDiscountDraft(String(displayMoneyFromKgs(cartDiscountKgs, currencySource)));
        setDiscountEditorOpen(true);
      };

      const closeMobileDiscountEditor = () => {
        if (discountSavingRef.current) return;
        setDiscountEditorOpen(false);
        setDiscountMode("AMOUNT");
        setDiscountDraft(
          String(
            displayMoneyFromKgs(
              journalEditSaleId
                ? (journalSelectedSale?.discountKgs ?? 0)
                : (sale?.discountKgs ?? 0),
              currencySource,
            ),
          ),
        );
      };

      const handleMobileApplyDiscount = async () => {
        const applied = await handleUpdateDiscount();
        if (applied) {
          setDiscountEditorOpen(false);
        }
      };

      const handleMobileRemoveDiscount = handleRemoveSaleDiscount;

      const activeLineInputValue = () => {
        if (!activeLine) {
          return "";
        }
        if (mobileLineInputMode === "price") {
          return (
            lineInputDrafts[activeLine.id]?.price ?? formatSaleMoneyDraft(activeLine.unitPriceKgs)
          );
        }
        return lineInputDrafts[activeLine.id]?.qty ?? String(activeLine.qty);
      };

      const updateActiveLineInput = (nextValue: string) => {
        if (!activeLine) {
          return;
        }
        if (mobileLineInputMode === "price") {
          handleUpdateLinePrice(activeLine.id, nextValue);
        } else {
          if (!/^\d*(?:[.,]\d{0,3})?$/.test(nextValue)) return;
          handleUpdateQty(activeLine.id, nextValue);
        }
      };

      const handleMobileKeypadPress = (key: string) => {
        if (!activeLine) {
          return;
        }

        if (key === "enter" || key === "=") {
          confirmMobileLineSheet();
          return;
        }

        if (key === "+" || key === "-") {
          if (mobileLineInputMode === "price") {
            const current = parseSaleMoneyDraft(activeLineInputValue()) ?? 0;
            const next = Math.max(0, roundMoney(current + (key === "+" ? 1 : -1)));
            updateActiveLineInput(String(next));
          } else {
            const current = parseQuantity(activeLineInputValue() || String(activeLine.qty)) ?? 0;
            const next = roundQuantity(Math.max(
              minimumCartQuantity(activeLine),
              current + (key === "+" ? 1 : -1) * cartQuantityStep(activeLine),
            ));
            updateActiveLineInput(String(next));
          }
          setMobileKeypadReplaceNext(true);
          return;
        }

        if (key === "clear") {
          updateActiveLineInput(mobileLineInputMode === "price" ? "0" : "1");
          setMobileKeypadReplaceNext(true);
          return;
        }

        if (key === "," && mobileLineInputMode !== "price" && activeLine.product.baseUnit?.quantityPrecision !== 3) {
          return;
        }

        const currentValue = activeLineInputValue();
        const baseValue = mobileKeypadReplaceNext ? "" : currentValue;
        if (key === ",") {
          if (baseValue.includes(",") || baseValue.includes(".")) {
            return;
          }
          updateActiveLineInput(baseValue ? `${baseValue},` : "0,");
          setMobileKeypadReplaceNext(false);
          return;
        }

        const nextValue =
          baseValue === "0" ||
          (mobileLineInputMode === "qty" && baseValue === "1" && mobileKeypadReplaceNext)
            ? key
            : `${baseValue}${key}`;
        updateActiveLineInput(nextValue);
        setMobileKeypadReplaceNext(false);
      };

      const renderMobileHeader = () => (
        <header data-pos-mobile-header className="sticky top-0 z-40 border-b border-border bg-card text-foreground md:hidden">
          <div
            className="grid min-h-[68px] grid-cols-[40px_minmax(0,1fr)_40px_58px] items-center gap-2 px-3 pb-3"
            style={{ paddingTop: "calc(0.55rem + var(--pos-header-inset, env(safe-area-inset-top)))" }}
          >
            <button
              type="button"
              className="grid h-10 w-10 place-items-center text-foreground no-underline hover:no-underline"
              onClick={requestMobileExit}
              aria-label={fromShiftClose ? t("shifts.returnToClose") : tCommon("back")}
            >
              <BackIcon className="h-6 w-6" aria-hidden />
            </button>
            <h1 className="truncate text-[19px] font-semibold leading-none tracking-normal">
              {t("entry.sell")}
            </h1>
            <ContextualHelpButton className="h-10 w-10" />
            <button
              type="button"
              className="h-10 justify-self-end text-[14px] font-semibold leading-none text-primary disabled:opacity-50"
              onClick={handleMobileDone}
              disabled={completeMutation.isLoading || isLineBusy}
            >
              {t("sell.done")}
            </button>
          </div>
          <div className="grid h-10 grid-cols-2 bg-muted text-[15px] font-semibold">
            <button
              type="button"
              className={cn(
                "relative text-center text-muted-foreground",
                mobileSaleTab === "document" && "text-foreground",
              )}
              onClick={() => setMobileSaleTab("document")}
            >
              {t("sell.mobile.document")}
              {mobileSaleTab === "document" ? (
                <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />
              ) : null}
            </button>
            <button
              type="button"
              className={cn(
                "relative text-center text-muted-foreground",
                mobileSaleTab === "payment" && "text-foreground",
              )}
              onClick={() => setMobileSaleTab("payment")}
            >
              {t("sell.mobile.payment")}
              {mobileSaleTab === "payment" ? (
                <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />
              ) : null}
            </button>
          </div>
          <div className="border-t border-border bg-card px-3 py-2 text-[11px] leading-4 text-muted-foreground">
            <p className="break-words">
              {t("entry.register")}: {selectedRegisterLabel} · {currentCashierLabel}
            </p>
            {shiftOpenedContextLabel ? (
              <p className="break-words">{shiftOpenedContextLabel}</p>
            ) : null}
          </div>
        </header>
      );

      const renderRegisterPanel = () =>
        showMobileRegisterPanel ? (
          <section className="bg-card px-3 py-3">
            <label className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              {t("entry.register")}
            </label>
            <Select value={registerId} onValueChange={handleRegisterChange}>
              <SelectTrigger
                aria-label={t("entry.changeRegister")}
                className="mt-2 h-12 border-border bg-card text-base text-foreground"
              >
                <SelectValue placeholder={t("entry.selectRegister")} />
              </SelectTrigger>
              <SelectContent>
                {(registersQuery.data ?? []).map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.store.name} · {item.name} ({item.code})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {registerSelectionIssue ? (
              <p role="alert" className="mt-2 text-sm text-warning">
                {t("entry.registerUnavailable")}
              </p>
            ) : null}
            {!hasOpenShift && registerId ? (
              <Button asChild className="mt-3 h-11 w-full">
                <Link href={`/pos?registerId=${registerId}`}>{t("sell.openShiftFirst")}</Link>
              </Button>
            ) : null}
          </section>
        ) : null;

      const renderDraftNotice = () =>
        activeDraft && !saleId ? (
          <section className="bg-warning/10 px-3 py-3 text-sm text-foreground">
            <p className="font-semibold text-foreground">{t("sell.draftDetectedTitle")}</p>
            <p className="mt-1">{t("sell.draftDetectedHint", { number: activeDraft.number })}</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button type="button" className="h-11" onClick={handleResumeActiveDraft}>
                {t("sell.resumeDraft")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                className="h-11"
                onClick={() => void handleDiscardActiveDraft()}
              >
                {t("sell.discardSale")}
              </Button>
            </div>
          </section>
        ) : null;

      const renderOrderSection = () =>
        hasCartLines ? (
          <section className="bg-card px-3 py-3">
            <div className="mb-2">
              <h2 className="text-[15px] font-semibold leading-none text-primary">
                {isCompletedSaleEdit ? checkoutPanelTitle : t("sell.mobile.order")}
              </h2>
              <p className="mt-1.5 text-[13px] leading-none text-muted-foreground">
                {orderStatusLabel}
              </p>
            </div>
            <div>
              <MobileSaleProperty icon={<Coins className="h-5 w-5" aria-hidden />} label={t("sell.mobile.amount")} value={formatSaleMoney(cartTotalKgs)} />
              <MobileSaleProperty icon={<CalendarBlank className="h-5 w-5" aria-hidden />} label={t("sell.mobile.date")} value={documentDateLabel} />
            </div>
            {saleId ? (
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  className="min-h-10 rounded-[9px] bg-danger/10 px-4 text-[14px] font-semibold text-danger"
                  onClick={() => void handleDiscardSale()}
                  disabled={cancelDraftMutation.isLoading || completeMutation.isLoading}
                >
                  {cancelDraftMutation.isLoading || editCompletedSaleMutation.isLoading
                    ? tCommon("loading")
                    : isCompletedSaleEdit
                      ? tCommon("cancel")
                      : tCommon("delete")}
                </button>
              </div>
            ) : null}
          </section>
        ) : null;

      const renderPropertiesSection = () => (
        <section className="bg-card">
          {saleOptions ? <div className="px-3">{saleOptions}</div> : null}
          <button
            type="button"
            className="flex min-h-[48px] w-full items-center justify-between px-3 text-left"
            onClick={() => setMobilePropertiesExpanded((expanded) => !expanded)}
            aria-expanded={mobilePropertiesExpanded}
          >
            <span className="text-[15px] font-semibold leading-none text-primary">
              {t("sell.mobile.properties")}
            </span>
            {mobilePropertiesExpanded ? (
              <ChevronDownIcon className="h-5 w-5 rotate-180 text-muted-foreground" aria-hidden />
            ) : (
              <ChevronDownIcon className="h-5 w-5 text-muted-foreground" aria-hidden />
            )}
          </button>
          {mobilePropertiesExpanded ? (
            <div className="border-t border-border">
              <MobileSaleProperty
                icon={<Hash className="h-5 w-5" aria-hidden />}
                label={t("sell.mobile.documentNumber")}
                value={saleDocument?.number ?? tCommon("notAvailable")}
              />
              <MobileSaleProperty icon={<CalendarBlank className="h-5 w-5" aria-hidden />} label={t("sell.mobile.date")} value={documentDateLabel} />
              <MobileSaleProperty icon={<ClipboardText className="h-5 w-5" aria-hidden />} label={t("sell.mobile.orderStatus")} value={orderStatusLabel} />
              {posToolsQuery.data?.priceTypesEnabled ? (
                <MobileSaleProperty
                  icon={<TagIcon className="h-5 w-5" aria-hidden />}
                  label={t("tools.priceType")}
                  value={isCompletedSaleEdit
                    ? t(saleDocument?.priceMode === "WHOLESALE" ? "tools.wholesale" : "tools.retail")
                    : renderPriceTypeControl("max-w-full px-2 text-base")}
                />
              ) : null}
              <MobileSaleProperty
                icon={<TagIcon className="h-5 w-5" aria-hidden />}
                label={t("sell.discount")}
                value={formatSaleMoney(cartDiscountKgs)}
                onEdit={canEditDiscount ? openMobileDiscountEditor : undefined}
                disabled={isLineBusy || completeMutation.isLoading || Boolean(cartPriceSync)}
              />
            </div>
          ) : null}
        </section>
      );

      const renderCounterpartiesSection = () => (
        <section className="bg-card px-3 py-3">
          <h2 className="mb-2 text-[15px] font-semibold leading-none text-primary">
            {t("sell.mobile.counterparties")}
          </h2>
          <div>
            <MobileSaleProperty icon={<Storefront className="h-5 w-5" aria-hidden />} label={t("sell.mobile.store")} value={mobileStoreName} />
            <MobileSaleProperty
              icon={<UserGlyph className="h-5 w-5" aria-hidden />}
              label={t("sell.mobile.client")}
              value={currentCustomerLabel}
              onEdit={activeStoreId || isCompletedSaleEdit ? () => setCustomerSelectorOpen(true) : undefined}
              disabled={updateCustomerMutation.isLoading || completeMutation.isLoading || editCompletedSaleMutation.isLoading}
            />
          </div>
        </section>
      );

      const renderAddProductsBar = () => (
        <section className="bg-card px-3 py-3">
          <div className="grid grid-cols-[minmax(0,1fr)_50px] gap-2.5">
            <button
              type="button"
              className="min-h-[48px] rounded-[11px] bg-primary/15 px-3 text-[15px] font-semibold text-primary"
              onClick={() => setMobileScreen("catalog")}
              disabled={!hasOpenShift}
            >
              {t("sell.mobile.addProducts")}
            </button>
            <button
              type="button"
              className="grid min-h-[48px] place-items-center rounded-[11px] bg-primary/15 text-primary disabled:opacity-50"
              onClick={() => setMobileScreen("scanner")}
              disabled={!hasOpenShift}
              aria-label={t("sell.mobile.scanner")}
            >
              <BarcodeIcon className="h-6 w-6" aria-hidden />
            </button>
          </div>
        </section>
      );

      const renderMobileLines = () =>
        hasCartLines ? (
          <section className="bg-card px-3 py-3">
            <h2 className="mb-2 text-[15px] font-semibold text-primary">
              {t("sell.mobile.products")}
            </h2>
            <div className="divide-y divide-border">
              {saleLines.map((line) => {
                const lineDiscountKgs = lineDiscountById.get(line.id) ?? 0;
                const lineNetTotalKgs = roundMoney(
                  Math.max(0, line.lineTotalKgs - lineDiscountKgs),
                );
                return (
                  <div
                    key={line.id}
                    role="button"
                    tabIndex={0}
                    className="flex min-h-[62px] w-full items-center gap-2.5 py-2 text-left"
                    data-testid="pos-cart-line"
                    data-product-id={getCartLineProductId(line)}
                    onClick={() => openMobileLineSheet(line.id, "qty")}
                    onKeyDown={(event) => {
                      if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                        event.preventDefault(); openMobileLineSheet(line.id, "qty");
                      }
                    }}
                  >
                    {line.product.primaryImage ? (
                      <PosProductPhotoButton photo={{ name: line.product.name, url: line.product.primaryImage }}
                        onPreview={setPhotoPreview}
                        className="grid h-10 w-10 shrink-0 place-items-center rounded-[9px] bg-secondary text-secondary-foreground"
                        imageClassName="h-full w-full object-cover" />
                    ) : <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[9px] bg-secondary text-secondary-foreground"><EmptyIcon className="h-5 w-5" aria-hidden /></span>}
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-[14px] font-semibold leading-tight text-foreground">
                        {line.product.name}{line.variant?.name ? ` · ${line.variant.name}` : ""}{line.manualPrice ? <span className="ml-1 text-xs text-muted-foreground" title={t("tools.manualPrice")} aria-label={t("tools.manualPrice")}>*</span> : null}
                      </span>
                      <span className="mt-0.5 block text-[12px] text-muted-foreground">
                        {formatNumber(line.qty, locale)} {line.product.baseUnit ? (locale === "kg" ? line.product.baseUnit.labelKg : line.product.baseUnit.labelRu) : ""} × {formatSaleMoney(line.unitPriceKgs)}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-[14px] font-semibold text-foreground">
                      {formatSaleMoney(lineNetTotalKgs)}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null;

      const renderCommentBar = () => (
        <section className="bg-card px-3 py-2">
          <label className="flex min-h-[44px] items-center gap-2.5 text-muted-foreground">
            <ChatCircle className="h-6 w-6 shrink-0" aria-hidden />
            <input
              value={mobileComment}
              onChange={(event) => setMobileComment(event.target.value)}
              onBlur={() => {
                if (saleId) {
                  void persistMobileComment(saleId).catch(() => undefined);
                }
              }}
              aria-label={t("sell.mobile.commentPlaceholder")}
              maxLength={2000}
              disabled={
                (!hasOpenShift && !isCompletedSaleEdit) || createDraftMutation.isLoading ||
                updateNotesMutation.isLoading || completeMutation.isLoading || editCompletedSaleMutation.isLoading
              }
              placeholder={t("sell.mobile.commentPlaceholder")}
              className="min-w-0 flex-1 rounded-md border-0 bg-transparent px-2 py-1 text-base text-foreground shadow-none placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            />
          </label>
        </section>
      );

      const renderDocumentTab = () => (
        <section className="divide-y divide-border pb-[calc(5.5rem_+_env(safe-area-inset-bottom))]">
          {renderRegisterPanel()}
          {renderDraftNotice()}
          {saleId && saleQuery.error ? (
            <div role="alert" className="bg-danger/10 px-3 py-3 text-sm text-danger">
              {translateError(tErrors, saleQuery.error)}
            </div>
          ) : null}
          {renderAddProductsBar()}
          {renderMobileLines()}
          {renderOrderSection()}
          {renderPropertiesSection()}
          {renderCounterpartiesSection()}
          {renderCommentBar()}
          {hasCartLines ? (
            <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background px-4 pb-[calc(1.25rem_+_env(safe-area-inset-bottom))] pt-3 md:hidden">
              <button
                type="button"
                className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-lg bg-primary px-3 text-[15px] font-semibold text-primary-foreground shadow-none"
                onClick={() => setMobileSaleTab("payment")}
              >
                <span className="min-w-0 text-left">{t("sell.mobile.goToPayment")}</span>
                <span className="shrink-0 tabular-nums">{formatSaleMoney(cartTotalKgs)}</span>
              </button>
            </div>
          ) : null}
        </section>
      );

      const renderPaymentTab = () => (
        <section className="min-h-[calc(100dvh-176px)] pb-[calc(5.5rem_+_env(safe-area-inset-bottom))]">
          {lastCompletedSale ? (
            <div className="grid min-h-[calc(100dvh-224px)] place-items-start px-4 pt-9">
              <section className="w-full border border-success/30 bg-success/10 p-4 text-center">
                <h2 className="text-lg font-semibold text-foreground">
                  {t("sell.saleCompletedTitle")}
                </h2>
                <p className="mt-2 text-sm text-secondary-foreground">
                  {t("sell.completeSuccess", { number: lastCompletedSale.number })}
                </p>
                <div className="mt-4 grid gap-2">
                  {completedLoyalty}
                  <SalesDocumentActions orderId={lastCompletedSale.id} number={lastCompletedSale.number} className="w-full" />
                  <Button
                    type="button"
                    className="h-12"
                    onClick={() => {
                      setLastCompletedSale(null);
                      setMobileSaleTab("document");
                    }}
                  >
                    {t("sell.newSale")}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-12"
                    onClick={() => setReceiptJournalOpen(true)}
                  >
                    {t("sell.receiptJournal")}
                  </Button>
                </div>
              </section>
            </div>
          ) : !hasCartLines ? (
            <>
              <div className="grid min-h-[calc(100dvh-224px)] place-items-start justify-center pt-9">
                <p className="text-[14px] leading-none text-muted-foreground">
                  {t("sell.mobile.paymentEmpty")}
                </p>
              </div>
              <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background px-4 pb-[calc(1.25rem_+_env(safe-area-inset-bottom))] pt-3 md:hidden">
                <button
                  type="button"
                  className="min-h-[50px] w-full rounded-lg bg-primary text-[15px] font-semibold text-primary-foreground"
                  onClick={() => setMobileSaleTab("document")}
                >
                  {t("sell.newSale")}
                </button>
              </div>
            </>
          ) : (
            <div className="divide-y divide-border">
              <section className="bg-card px-3 py-3">
                <h2 className="text-[15px] font-semibold leading-none text-primary">
                  {t("sell.mobile.paymentSummary")}
                </h2>
                <div className="mt-3 space-y-2 text-[14px]">
                  <div className="flex justify-between gap-3 text-muted-foreground">
                    <span>{t("sell.subtotal")}</span>
                    <span className="text-foreground">{formatSaleMoney(cartSubtotalKgs)}</span>
                  </div>
                  <div className="flex justify-between gap-3 text-muted-foreground">
                    <span>{t("sell.discount")}</span>
                    <button
                      type="button"
                      className="rounded px-1 text-right font-semibold text-primary disabled:text-foreground disabled:opacity-60"
                      onClick={openMobileDiscountEditor}
                      disabled={
                        !saleId || !hasCartLines || isLineBusy || completeMutation.isLoading
                      }
                    >
                      {cartDiscountKgs > 0
                        ? formatSaleMoney(cartDiscountKgs)
                        : `+ ${t("sell.addDiscount")}`}
                    </button>
                  </div>
                  <div className="flex items-end justify-between gap-3 border-t border-border pt-2.5">
                    <span className="text-[15px] font-semibold text-foreground">
                      {t("sell.amountDue")}
                    </span>
                    <span
                      className="text-[19px] font-bold text-foreground"
                      data-testid="pos-cart-total"
                    >
                      {formatSaleMoney(cartTotalKgs)}
                    </span>
                  </div>
                </div>
              </section>

              <section
                ref={paymentsSectionRef}
                data-baam-obstacle="action"
                className="bg-card px-3 py-3"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-[15px] font-semibold leading-none text-primary">
                    {t("sell.paymentsTitle")}
                  </h2>
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <span>{t("sell.sellInDebt")}</span>
                    <Switch
                      checked={sellInDebt}
                      onCheckedChange={handleSellInDebtChange}
                      disabled={isCompletedSaleEdit}
                    />
                  </label>
                </div>

                {sellInDebt ? (
                  <div className="mt-4 space-y-3">
                    <p className="text-sm text-muted-foreground">{t("sell.sellInDebtHint")}</p>
                    <Input
                      value={debtFullName}
                      onChange={(event) => setDebtFullName(event.target.value)}
                      placeholder={t("sell.debtFullNamePlaceholder")}
                      className="h-12 border-border bg-card text-foreground"
                    />
                  </div>
                ) : (
                  <>
                    <div className="mt-3">{renderPaymentRows(true)}</div>
                  </>
                )}
              </section>

              {saleOptions ? <div className="bg-card px-3">{saleOptions}</div> : null}
              {renderOrderSection()}

              <div className={cn("fixed inset-x-0 bottom-0 z-30 grid gap-2 border-t border-border bg-background px-4 pb-[calc(1.25rem_+_env(safe-area-inset-bottom))] pt-3 md:hidden", !isCompletedSaleEdit && "grid-cols-2")}>
                {!isCompletedSaleEdit ? (
                  <button
                    type="button"
                    className="min-h-[50px] min-w-0 rounded-[11px] bg-secondary px-2 text-[13px] font-semibold text-secondary-foreground disabled:opacity-50"
                    data-baam-obstacle="action"
                    onClick={() => void handleHoldReceipt()}
                    disabled={!saleId || !hasCartLines || isLineBusy || completeMutation.isLoading}
                  >
                    {holdDraftMutation.isLoading ? tCommon("loading") : t("sell.holdReceipt")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="min-h-[50px] min-w-0 rounded-lg bg-primary px-2 text-[13px] font-semibold text-primary-foreground disabled:opacity-50"
                  data-baam-obstacle="action"
                  onClick={handleComplete}
                  disabled={completeDisabled}
                >
                  {completeMutation.isLoading || editCompletedSaleMutation.isLoading
                    ? tCommon("loading")
                    : isCompletedSaleEdit
                      ? t("sell.saveReceiptCorrection")
                      : sellInDebt
                        ? t("sell.completeDebtSale")
                        : t("sell.completeSale")}
                </button>
              </div>
            </div>
          )}
        </section>
      );

      const renderSaleScreen = () => (
        <div className="min-h-[100dvh] bg-background text-foreground md:hidden">
          {renderMobileHeader()}
          {mobileSaleTab === "document" ? renderDocumentTab() : renderPaymentTab()}
        </div>
      );

      const renderCatalogScreen = () => (
        <div className="min-h-[100dvh] bg-background text-foreground md:hidden">
          <header data-pos-mobile-header className="sticky top-0 z-40 border-b border-border bg-card">
            <div
              className="grid min-h-[68px] grid-cols-[40px_minmax(0,1fr)] items-center gap-2 px-3 pb-3"
              style={{ paddingTop: "calc(0.55rem + var(--pos-header-inset, env(safe-area-inset-top)))" }}
            >
              <button
                type="button"
                className="grid h-10 w-10 place-items-center text-foreground"
                onClick={() => setMobileScreen("sale")}
                aria-label={tCommon("back")}
              >
                <BackIcon className="h-6 w-6" aria-hidden />
              </button>
              <div className="min-w-0">
                <h1 className="truncate text-[19px] font-semibold leading-none tracking-normal">
                  {t("sell.mobile.catalog")}
                </h1>
                <p className="mt-1 text-[12px] leading-none text-muted-foreground">
                  {t("sell.mobile.itemCount", { count: visibleProducts.length })}
                </p>
              </div>
            </div>
          </header>

          <section className="pb-[calc(2rem_+_env(safe-area-inset-bottom))]">
            <div className="flex min-h-[50px] items-center gap-2.5 border-b border-border bg-muted px-3">
              <SearchIcon className="h-6 w-6 shrink-0 text-muted-foreground" aria-hidden />
              <ScanInput
                ref={lineSearchInputRef}
                context="pos"
                showClearButton
                selectOnInteraction
                value={lineSearch}
                onValueChange={setLineSearch}
                placeholder={t("sell.mobile.search")}
                ariaLabel={t("sell.mobile.search")}
                onResolved={handleScanResolved}
                supportsTabSubmit
                showDropdown={false}
                disabled={!hasOpenShift}
                className="min-w-0 flex-1"
                inputClassName="h-10 border-0 bg-transparent px-0 text-[15px] text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
              />
              {photoSearch}
              {PosHeaderTools()}
            </div>

            <div className="flex min-h-[46px] w-full items-center gap-2.5 border-b border-border bg-muted px-3 text-left">
              <StoresIcon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-muted-foreground">
                {mobileStoreName}
              </span>
            </div>

            {visibleProductCategories.length ? (
              <div className="scrollbar-none overflow-x-auto border-b border-border bg-card px-3 py-2">
                <div className="flex w-max min-w-full gap-2">
                  <button
                    type="button"
                    className={cn(
                      "min-h-9 shrink-0 rounded-[9px] border px-3 text-[13px] font-semibold",
                      selectedCategory
                        ? "border-border bg-muted text-secondary-foreground"
                        : "border-primary bg-primary text-primary-foreground",
                    )}
                    onClick={() => {
                      setSelectedCategory("");
                      setLineSearch("");
                    }}
                  >
                    {t("sell.allProducts")}
                  </button>
                  {visibleProductCategories.map((category) => (
                    <button
                      key={category}
                      type="button"
                      className={cn(
                        "min-h-9 shrink-0 rounded-[9px] border px-3 text-[13px] font-semibold",
                        selectedCategory === category
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-muted text-secondary-foreground",
                      )}
                      onClick={() => setSelectedCategory(category)}
                    >
                      {categoryLabel(category)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {catalogProductsQuery.error ? (
              <QueryErrorState
                className="m-4"
                error={catalogProductsQuery.error}
                onRetry={() => void catalogProductsQuery.refetch()}
              />
            ) : null}

            {productGridLoading ? (
              <div className="grid min-h-40 place-items-center text-muted-foreground">
                <Spinner className="h-5 w-5" />
              </div>
            ) : null}

            {!catalogProductsQuery.error && !productGridLoading && !visibleProducts.length ? (
              <div className="grid min-h-56 place-items-center text-center text-muted-foreground">
                <div>
                  <EmptyIcon className="mx-auto h-8 w-8" aria-hidden />
                  <p className="mt-3 text-base">
                    {hasSearchTerm || selectedCategory
                      ? t("sell.noSearchResults")
                      : t("sell.catalogEmpty")}
                  </p>
                </div>
              </div>
            ) : null}

            {visibleProducts.length ? (
              <div className="divide-y divide-border">
                {visibleProducts.map((product) => {
                  const priceKgs = product.effectivePriceKgs ?? product.basePriceKgs ?? null;
                  const primaryImage = product.images?.[0]?.url ?? product.primaryImage ?? product.photoUrl;
                  const stock = stockMeta(product.onHandQty ?? null, product.baseUnit);
                  const isPendingProduct = mobilePendingProductId === product.id;
                  const disabled = !hasOpenShift || isPendingProduct || cancelDraftMutation.isLoading || completeMutation.isLoading;
                  return (
                    <div
                      key={product.id}
                      role="button"
                      tabIndex={disabled ? -1 : 0}
                      aria-disabled={disabled}
                      data-testid="pos-product-button"
                      data-product-id={product.id}
                      className="grid min-h-[72px] w-full grid-cols-[56px_minmax(0,1fr)_112px] items-center gap-2.5 px-3 py-2 text-left"
                      onClick={() => { if (!disabled) handleMobileProductSelect(product); }}
                      onKeyDown={(event) => {
                        if (!disabled && event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                          event.preventDefault(); handleMobileProductSelect(product);
                        }
                      }}
                    >
                      {primaryImage ? (
                        <PosProductPhotoButton photo={{ name: product.name, url: primaryImage }}
                          onPreview={setPhotoPreview} disabled={disabled}
                          className="grid h-14 w-14 place-items-center rounded-[10px] bg-secondary text-secondary-foreground"
                          imageClassName="absolute inset-0 h-full w-full bg-card object-contain" />
                      ) : <span data-pos-product-image className="grid h-14 w-14 place-items-center rounded-[10px] bg-secondary text-secondary-foreground"><EmptyIcon className="h-5 w-5" aria-hidden /></span>}
                      <div className="flex min-w-0 items-center gap-1">
                        <span data-pos-product-name className="min-w-0 flex-1 break-words text-[14px] font-medium leading-5 text-foreground [overflow-wrap:anywhere]">
                          {product.name}
                        </span>
                        {canDirectlyAddPosBaseProduct(product) ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-9 w-9"
                            aria-label={t("tools.chooseVariant")}
                            disabled={disabled}
                            onClick={(event) => {
                              event.stopPropagation();
                              handleChooseProductVariant(product);
                            }}
                          >
                            <ChevronDownIcon className="h-4 w-4" aria-hidden />
                          </Button>
                        ) : null}
                      </div>
                      <span className="flex min-w-0 flex-col items-end gap-1 text-right tabular-nums">
                        <span data-pos-product-stock className={`text-xs ${stock.className}`}>
                          {stock.label}
                        </span>
                        <span data-pos-product-price className="text-[12px] font-semibold text-foreground">
                          {priceKgs === null
                            ? t("sell.priceMissing")
                            : formatSaleMoney(priceKgs)}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : null}
            <div className="px-3 pb-3">{renderCatalogPagination()}</div>
          </section>
        </div>
      );

      const renderScannerScreen = () => (
        <div data-pos-mobile-scanner className="flex flex-1 flex-col bg-background text-foreground md:hidden">
          <header data-pos-mobile-header className="sticky top-0 z-40 shrink-0 bg-card">
            <div
              className="grid min-h-[68px] grid-cols-[40px_minmax(0,1fr)] items-center gap-2 px-3 pb-3"
              style={{ paddingTop: "calc(0.55rem + var(--pos-header-inset, env(safe-area-inset-top)))" }}
            >
              <button
                type="button"
                className="grid h-10 w-10 place-items-center text-foreground"
                onClick={() => setMobileScreen("sale")}
                aria-label={tCommon("back")}
              >
                <BackIcon className="h-6 w-6" aria-hidden />
              </button>
              <h1 className="truncate text-[19px] font-semibold leading-none tracking-normal">
                {t("sell.mobile.scanner")}
              </h1>
            </div>
          </header>
          <section className="grid flex-1 place-items-center px-5 pb-[calc(1rem+var(--mobile-bottom-safe-area))] pt-4">
            <section className="w-full max-w-sm text-center">
              <div className="mx-auto grid h-20 w-20 place-items-center rounded-full border border-border bg-card">
                <BarcodeIcon className="h-9 w-9 text-primary" aria-hidden />
              </div>
              <p className="mt-4 text-[13px] leading-5 text-muted-foreground">
                {t("sell.mobile.cameraScannerHint")}
              </p>
              <div className="mt-5 rounded-lg border border-border bg-card px-2 py-1">
                <ScanInput
                  context="pos"
                  showClearButton
                  selectOnInteraction
                  value={lineSearch}
                  onValueChange={setLineSearch}
                  placeholder={t("sell.mobile.hardwareScannerPlaceholder")}
                  ariaLabel={t("sell.mobile.hardwareScannerPlaceholder")}
                  onResolved={async (result) => {
                    const handled = await handleScanResolved(result);
                    if (handled) {
                      setMobileScreen("sale");
                      setMobileSaleTab("document");
                    }
                    return handled;
                  }}
                  supportsTabSubmit
                  showDropdown={false}
                  disabled={!hasOpenShift}
                  className="w-full"
                  inputClassName="h-[52px] border-0 bg-transparent pl-2 text-base text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
                />
              </div>
            </section>
          </section>
        </div>
      );

      const renderMobileDiscountSheet = () => {
        if (!discountEditorOpen) {
          return null;
        }
        const canRemoveDiscount = cartDiscountKgs > 0 || (sale?.discountKgs ?? 0) > 0;
        return (
          <div className="fixed inset-0 z-[85] md:hidden">
            <button
              type="button"
              className="absolute inset-0 bg-black/70"
              onClick={closeMobileDiscountEditor}
              aria-label={tCommon("close")}
            />
            <section
              role="dialog"
              aria-modal="true"
              aria-label={t("sell.saleDiscount")}
              className="absolute inset-x-0 bottom-0 rounded-t-lg bg-card px-3 pb-[calc(0.75rem_+_env(safe-area-inset-bottom))] pt-3 text-foreground shadow-lg"
              data-testid="pos-mobile-discount-sheet"
            >
              <div className="mx-auto h-1 w-12 rounded-full bg-muted-foreground/50" />
              <form
                className="mt-4 space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleMobileApplyDiscount();
                }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-[17px] font-semibold leading-none">
                      {t("sell.saleDiscount")}
                    </h2>
                    <p className="mt-1.5 text-[13px] text-muted-foreground">
                      {t("sell.subtotal")}: {formatSaleMoney(cartSubtotalKgs)}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-secondary text-secondary-foreground"
                    onClick={closeMobileDiscountEditor}
                    aria-label={tCommon("close")}
                  >
                    <CloseIcon className="h-4 w-4" aria-hidden />
                  </button>
                </div>

                <div className="block space-y-2">
                  <span className="flex items-center justify-between gap-2 text-[13px] font-semibold text-secondary-foreground">
                    {t("sell.discount")}
                    {renderDiscountMode("h-9 px-2.5 text-xs")}
                  </span>
                  <div className="grid grid-cols-[minmax(0,1fr)_72px] gap-2">
                    <Input
                      value={discountDraft}
                      onChange={(event) => setDiscountDraft(event.target.value)}
                      aria-label={t("sell.saleDiscount")}
                      placeholder={t("sell.discountPlaceholder")}
                      inputMode="decimal"
                      disabled={isLineBusy || completeMutation.isLoading}
                      className="h-12 border-border bg-card text-right text-[18px] font-semibold text-foreground"
                      data-testid="pos-mobile-discount-input"
                      autoFocus
                    />
                    <span className="flex h-12 items-center justify-center rounded-md border border-border bg-muted px-2 text-xs font-semibold text-secondary-foreground">
                      {discountMode === "PERCENTAGE" ? "%" : discountCurrencyCode}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-muted/70 p-3">
                  <div className="flex justify-between gap-3 text-[13px] text-muted-foreground">
                    <span>{t("sell.discount")}</span>
                    <span className="text-foreground">{formatSaleMoney(cartDiscountKgs)}</span>
                  </div>
                  <div className="mt-2 flex items-end justify-between gap-3 border-t border-border pt-2">
                    <span className="text-[14px] font-semibold text-foreground">
                      {t("sell.amountDue")}
                    </span>
                    <span className="text-[19px] font-bold text-foreground">
                      {formatSaleMoney(cartTotalKgs)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {canRemoveDiscount ? (
                    <button
                      type="button"
                      className="min-h-11 rounded-[11px] bg-danger/10 px-3 text-[14px] font-semibold text-danger disabled:opacity-50"
                      onClick={() => void handleMobileRemoveDiscount()}
                      disabled={isLineBusy || completeMutation.isLoading}
                      data-testid="pos-mobile-discount-remove"
                    >
                      {t("sell.removeDiscount")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="min-h-11 rounded-[11px] bg-secondary px-3 text-[14px] font-semibold text-secondary-foreground"
                      onClick={closeMobileDiscountEditor}
                    >
                      {tCommon("cancel")}
                    </button>
                  )}
                  <button
                    type="submit"
                    className="min-h-11 rounded-[11px] bg-primary px-3 text-[14px] font-semibold text-primary-foreground disabled:opacity-50"
                    disabled={!saleId || isLineBusy || completeMutation.isLoading}
                    data-testid="pos-mobile-discount-apply"
                  >
                    {updateDiscountMutation.isLoading
                      ? tCommon("loading")
                      : t("sell.applyDiscount")}
                  </button>
                </div>
              </form>
            </section>
          </div>
        );
      };

      const renderLineItemSheet = () =>
        activeLine ? (
          <div className="fixed inset-0 z-[80] md:hidden">
            <button
              type="button"
              className="absolute inset-0 bg-black/70"
              onClick={closeMobileLineSheet}
              aria-label={tCommon("close")}
            />
            <section
              role="dialog"
              aria-modal="true"
              aria-label={activeLine.product.name}
              className="absolute inset-x-0 bottom-0 rounded-t-lg bg-card px-3 pb-[calc(0.65rem_+_env(safe-area-inset-bottom))] pt-3 text-foreground shadow-lg"
            >
              <div className="mx-auto h-1 w-12 rounded-full bg-muted-foreground/50" />
              <div className="mt-4">
                <h2 className="line-clamp-2 text-[15px] font-semibold leading-tight">
                  {activeLine.product.name}
                </h2>
                <p className="mt-1 truncate text-[13px] text-muted-foreground">
                  {activeLine.product.name}
                </p>
              </div>

              <div
                className="mt-3 grid grid-cols-[minmax(132px,0.95fr)_minmax(0,1.05fr)] gap-2.5"
                data-testid="pos-mobile-line-controls"
              >
                <div
                  className={cn(
                    "inline-flex min-w-[132px] items-stretch overflow-hidden rounded-[11px] border bg-background",
                    mobileLineInputMode === "qty" ? "border-primary" : "border-border",
                  )}
                  data-pos-control="quantity"
                >
                  <button
                    type="button"
                    className="grid min-h-[50px] w-11 shrink-0 place-items-center text-lg font-semibold disabled:opacity-40"
                    onClick={() =>
                      handleUpdateQty(activeLine.id, String(roundQuantity(Math.max(minimumCartQuantity(activeLine), activeLine.qty - cartQuantityStep(activeLine)))))
                    }
                    disabled={
                      activeLine.qty <= minimumCartQuantity(activeLine) ||
                      cancelDraftMutation.isLoading ||
                      completeMutation.isLoading
                    }
                    aria-label={t("sell.decreaseQty")}
                  >
                    -
                  </button>
                  <button
                    type="button"
                    className="min-h-[50px] min-w-0 flex-1 border-x border-border px-1 text-[19px] font-semibold"
                    onClick={() => {
                      setMobileLineInputMode("qty");
                      setMobileKeypadReplaceNext(true);
                    }}
                    aria-label={t("sell.mobile.quantity")}
                  >
                    <span className="block truncate" data-testid="pos-line-qty">
                      {lineInputDrafts[activeLine.id]?.qty ?? String(activeLine.qty)}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="grid min-h-[50px] w-11 shrink-0 place-items-center text-lg font-semibold disabled:opacity-40"
                    onClick={() => handleUpdateQty(activeLine.id, String(roundQuantity(activeLine.qty + cartQuantityStep(activeLine))))}
                    disabled={cancelDraftMutation.isLoading || completeMutation.isLoading}
                    aria-label={t("sell.increaseQty")}
                  >
                    +
                  </button>
                </div>
                <button
                  type="button"
                  className={cn(
                    "flex min-h-[50px] min-w-0 items-center justify-between gap-2 rounded-[11px] border px-3 text-left",
                    mobileLineInputMode === "price" ? "border-primary" : "border-border",
                  )}
                  data-pos-control="price"
                  onClick={() => {
                    setMobileLineInputMode("price");
                    setMobileKeypadReplaceNext(true);
                  }}
                >
                  <span className="min-w-0 truncate text-[13px] font-semibold text-secondary-foreground">
                    {t("sell.mobile.salePrice")}
                  </span>
                  <span className="shrink-0 text-[17px] font-semibold" data-testid="pos-line-price">
                    {lineInputDrafts[activeLine.id]?.price ??
                      formatSaleMoneyDraft(activeLine.unitPriceKgs)}
                  </span>
                </button>
              </div>

              <button
                type="button"
                className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-[10px] border border-danger/40 bg-danger/10 px-3 text-[14px] font-semibold text-danger disabled:opacity-50"
                data-testid="pos-line-remove"
                onClick={handleMobileRemoveActiveLine}
                disabled={isLineBusy || completeMutation.isLoading}
              >
                <DeleteIcon className="h-4 w-4" aria-hidden />
                {t("sell.mobile.removeProduct")}
              </button>

              <div className="mt-3 grid grid-cols-4 gap-2.5">
                {["1", "2", "3", "+", "4", "5", "6", "-", "7", "8", "9", "=", ",", "0"].map(
                  (key) => (
                    <button
                      key={key}
                      type="button"
                      className="h-11 rounded-[7px] bg-secondary text-[19px] font-semibold text-foreground"
                      onClick={() => handleMobileKeypadPress(key)}
                    >
                      {key}
                    </button>
                  ),
                )}
                <button
                  type="button"
                  className="col-span-2 h-11 rounded-[7px] bg-primary text-[19px] font-semibold text-primary-foreground"
                  onClick={() => handleMobileKeypadPress("enter")}
                >
                  ↵
                </button>
              </div>
            </section>
          </div>
        ) : null;

      return (
        <>
          {mobileScreen === "catalog"
            ? renderCatalogScreen()
            : mobileScreen === "scanner"
              ? renderScannerScreen()
              : renderSaleScreen()}
          {renderMobileDiscountSheet()}
          {renderLineItemSheet()}
          <Modal
            open={mobileExitConfirmationOpen}
            onOpenChange={setMobileExitConfirmationOpen}
            title={t("sell.mobile.exitTitle")}
            subtitle={t("sell.mobile.exitDescription")}
            mobileSheet
          >
            <ModalFooter>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setMobileExitConfirmationOpen(false)}
              >
                {t("sell.mobile.exitStay")}
              </Button>
              <Button type="button" variant="danger" onClick={confirmMobileExit}>
                {t("sell.mobile.exitLeave")}
              </Button>
            </ModalFooter>
          </Modal>
          {PosToolsDialogs()}
          {MobileCustomerSheet()}
        </>
      );
    }

    const cartSheetOpen = mobileCheckoutOpen || showCompletedSale;
    const showMobileRegisterPanel =
      shiftStatePending ||
      shiftStateError ||
      !hasOpenShift ||
      (registersQuery.data?.length ?? 0) > 1;

    return (
      <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
        <header className="sticky top-0 z-30 border-b border-border bg-background px-3 py-3 shadow-none md:hidden">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {selectedRegister?.store.name ?? t("entry.register")}
              </p>
              <div className="mt-1 flex min-w-0 items-center gap-2">
                <h1 className="truncate text-lg font-semibold text-foreground">
                  {t("sell.title")}
                </h1>
                {!hasOpenShift ? <Badge variant="warning" className="shrink-0">
                  {shiftStatePending
                    ? tCommon("loading")
                    : shiftStateError
                      ? tCommon("notAvailable")
                      : t("entry.shiftClosed")}
                </Badge> : null}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <ContextualHelpButton className="h-11 w-11" />
              <Button
                asChild
                type="button"
                variant="secondary"
                size="icon"
                className="h-11 w-11 shrink-0"
                aria-label={tCommon("back")}
              >
                <Link href={posReturnHref}>
                  <BackIcon className="h-4 w-4" aria-hidden />
                </Link>
              </Button>
            </div>
          </div>

          <div className="mt-2 text-xs leading-5 text-muted-foreground">
            <p className="break-words">
              {t("entry.register")}: {selectedRegisterLabel} · {currentCashierLabel}
            </p>
            {shiftOpenedContextLabel ? (
              <p className="break-words">{shiftOpenedContextLabel}</p>
            ) : null}
          </div>

          <div className="mt-3 flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              className="h-11 w-11 shrink-0"
              aria-label={t("sell.receiptJournal")}
              title={t("sell.receiptJournal")}
              onClick={() => setReceiptJournalOpen(true)}
              disabled={!journalStoreId}
              data-testid="pos-receipt-journal-open"
            >
              <SalesOrdersIcon className="h-4 w-4" aria-hidden />
            </Button>
          </div>

          <div className="mt-3 flex min-h-12 items-center gap-2 border border-input bg-card px-3">
            <SearchIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <ScanInput
              ref={lineSearchInputRef}
              context="pos"
              showClearButton
              selectOnInteraction
              value={lineSearch}
              onValueChange={setLineSearch}
              placeholder={t("sell.searchProduct")}
              ariaLabel={t("sell.searchProduct")}
              onResolved={handleScanResolved}
              supportsTabSubmit
              showDropdown={false}
              disabled={!hasOpenShift}
              className="min-w-0 flex-1"
              inputClassName="h-11 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0"
            />
            {photoSearch}
          </div>
        </header>

        <section className="mx-auto w-full max-w-md space-y-4 px-3 pb-[calc(11rem+env(safe-area-inset-bottom))] pt-4 md:hidden">
          {showMobileRegisterPanel ? (
            <section className="bazaar-admin-surface p-3">
              <div className="space-y-2">
                <label className="text-sm font-medium text-foreground">{t("entry.register")}</label>
                <Select value={registerId} onValueChange={handleRegisterChange}>
                  <SelectTrigger aria-label={t("entry.changeRegister")} className="h-11">
                    <SelectValue placeholder={t("entry.selectRegister")} />
                  </SelectTrigger>
                  <SelectContent>
                    {(registersQuery.data ?? []).map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.store.name} · {item.name} ({item.code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {registerSelectionIssue ? (
                  <p role="alert" className="text-sm text-warning">
                    {t("entry.registerUnavailable")}
                  </p>
                ) : null}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {shiftStatePending ? (
                  <span className="flex items-center gap-2" role="status">
                    <Spinner className="h-4 w-4" />
                    {tCommon("loading")}
                  </span>
                ) : null}
                {shiftStateError ? (
                  <div className="bazaar-admin-error w-full">
                    <p>{translateError(tErrors, entryError)}</p>
                    <Button
                      className="mt-2 h-10 w-full"
                      variant="secondary"
                      onClick={() => void retryEntry()}
                    >
                      {tCommon("tryAgain")}
                    </Button>
                  </div>
                ) : null}
                {shiftOpenedLabel ? <span>{shiftOpenedLabel}</span> : null}
                {!shiftStatePending && !shiftStateError && !hasOpenShift && registerId ? (
                  <Button asChild variant="secondary" className="h-10 w-full">
                    <Link href={`/pos?registerId=${registerId}`}>{t("sell.openShiftFirst")}</Link>
                  </Button>
                ) : null}
              </div>
            </section>
          ) : null}

          {activeDraft && !saleId ? (
            <section className="bazaar-admin-status-tile-warning text-sm">
              <p className="font-semibold text-foreground">{t("sell.draftDetectedTitle")}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("sell.draftDetectedHint", { number: activeDraft.number })}
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  className="h-11"
                  onClick={handleResumeActiveDraft}
                  disabled={isLineBusy || completeMutation.isLoading}
                >
                  {t("sell.resumeDraft")}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="h-11"
                  onClick={() => void handleDiscardActiveDraft()}
                  disabled={isLineBusy || completeMutation.isLoading}
                >
                  {cancelDraftMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
                  {t("sell.discardSale")}
                </Button>
              </div>
            </section>
          ) : null}

          <section className="space-y-3">
            <div className="scrollbar-none -mx-3 overflow-x-auto px-3">
              <div className="flex w-max min-w-full gap-2">
                <Button
                  type="button"
                  variant={selectedCategory ? "secondary" : "default"}
                  className="h-10 shrink-0"
                  onClick={() => {
                    setSelectedCategory("");
                    setLineSearch("");
                  }}
                >
                  {t("sell.allProducts")}
                </Button>
                {visibleProductCategories.map((category) => (
                  <Button
                    key={category}
                    type="button"
                    variant={selectedCategory === category ? "default" : "secondary"}
                    className="h-10 shrink-0"
                    onClick={() => setSelectedCategory(category)}
                  >
                    {categoryLabel(category)}
                  </Button>
                ))}
              </div>
            </div>

            {catalogProductsQuery.error ? (
              <QueryErrorState
                error={catalogProductsQuery.error}
                onRetry={() => void catalogProductsQuery.refetch()}
              />
            ) : null}

            {productGridLoading ? (
              <div className="bazaar-admin-empty min-h-28 gap-2">
                <Spinner className="h-4 w-4" />
                {tCommon("loading")}
              </div>
            ) : null}

            {!catalogProductsQuery.error && !productGridLoading && !visibleProducts.length ? (
              <div className="grid min-h-44 place-items-center border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
                <div>
                  <SearchIcon className="mx-auto h-6 w-6" aria-hidden />
                  <p className="mt-3">
                    {hasSearchTerm || selectedCategory
                      ? t("sell.noSearchResults")
                      : t("sell.catalogEmpty")}
                  </p>
                </div>
              </div>
            ) : null}

            {visibleProducts.length ? (
              <div className="grid gap-2">
                {visibleProducts.map((product) => (
                  <PosProductButton
                    key={product.id}
                    product={product}
                    variant="mobile"
                    disabled={
                      !hasOpenShift || cancelDraftMutation.isLoading || completeMutation.isLoading
                    }
                    cartQty={cartQtyByProductId.get(product.id) ?? 0}
                    addProductLabel={t("sell.addProduct")}
                    decreaseQtyLabel={t("sell.decreaseQty")}
                    increaseQtyLabel={t("sell.increaseQty")}
                    priceMissingLabel={t("sell.priceMissing")}
                    formatSaleMoney={formatSaleMoney}
                    stockMeta={stockMeta}
                    onProductClick={handleProductClick}
                    onChooseVariant={handleChooseProductVariant}
                    chooseVariantLabel={t("tools.chooseVariant")}
                    onProductDecrement={handleProductDecrement}
                    onPhotoPreview={setPhotoPreview}
                  />
                ))}
              </div>
            ) : null}
            {renderCatalogPagination()}
          </section>
        </section>

        {!cartSheetOpen ? (
          <button
            type="button"
            className="fixed inset-x-3 z-40 flex min-h-14 items-center justify-between gap-3 border border-border bg-primary px-4 py-3 text-left text-primary-foreground shadow-xl md:hidden"
            style={{ bottom: "calc(5.75rem + env(safe-area-inset-bottom))" }}
            onClick={() => setMobileCheckoutOpen(true)}
          >
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{checkoutSheetSummary}</span>
              <span className="block truncate text-xs text-primary-foreground/80">
                {selectedRegisterLabel}
              </span>
            </span>
            <span className="shrink-0 text-sm font-semibold">{t("sell.openCart")}</span>
          </button>
        ) : null}

        {cartSheetOpen ? (
          <div className="fixed inset-0 z-[60] md:hidden">
            <button
              type="button"
              className="absolute inset-0 bg-black/35"
              onClick={() => {
                if (!showCompletedSale) {
                  setMobileCheckoutOpen(false);
                }
              }}
              aria-label={tCommon("close")}
            />
            <section
              role="dialog"
              aria-modal="true"
              aria-label={checkoutPanelTitle}
              className="absolute inset-x-0 bottom-0 flex max-h-[92dvh] flex-col overflow-hidden border-t border-border bg-background shadow-lg"
              style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
            >
              {showCompletedSale && lastCompletedSale ? (
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className="border-b border-border p-4">
                    <Badge variant={autoReceiptStatus === "failed" ? "danger" : "success"}>
                      {t("sell.saleCompletedTitle")}
                    </Badge>
                    <h2 className="mt-4 text-xl font-semibold text-foreground">
                      {t("sell.completeSuccess", { number: lastCompletedSale.number })}
                    </h2>
                    <p
                      className={`mt-2 text-sm ${
                        autoReceiptStatus === "failed" ? "text-danger" : "text-muted-foreground"
                      }`}
                    >
                      {receiptStatusLabel}
                    </p>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    <div className="grid gap-2">
                      {completedLoyalty}
                      <SalesDocumentActions orderId={lastCompletedSale.id} number={lastCompletedSale.number} className="w-full" />
                      <Button type="button" className="h-12 w-full" onClick={handleStartNewSale}>
                        {t("sell.newSale")}
                      </Button>
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          variant="secondary"
                          className="h-11"
                          onClick={() => {
                            void handleReceiptPdf("print", "precheck");
                          }}
                          disabled={Boolean(receiptAction)}
                        >
                          {receiptAction?.mode === "print" && receiptAction.kind === "precheck" ? (
                            <Spinner className="h-4 w-4" />
                          ) : (
                            <PrintIcon className="h-4 w-4" aria-hidden />
                          )}
                          {t("sell.printPrecheck")}
                        </Button>
                        <Button
                          variant="secondary"
                          className="h-11"
                          onClick={() => {
                            void handleReceiptPdf("download", "precheck");
                          }}
                          disabled={Boolean(receiptAction)}
                        >
                          {receiptAction?.mode === "download" &&
                          receiptAction.kind === "precheck" ? (
                            <Spinner className="h-4 w-4" />
                          ) : (
                            <DownloadIcon className="h-4 w-4" aria-hidden />
                          )}
                          {t("sell.downloadPrecheck")}
                        </Button>
                      </div>
                      {lastCompletedSale.kkmStatus === "SENT" ? (
                        <div className="grid grid-cols-2 gap-2">
                          <Button
                            variant="secondary"
                            className="h-11"
                            onClick={() => {
                              void handleReceiptPdf("print", "fiscal");
                            }}
                            disabled={Boolean(receiptAction)}
                          >
                            {receiptAction?.mode === "print" && receiptAction.kind === "fiscal" ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <PrintIcon className="h-4 w-4" aria-hidden />
                            )}
                            {t("sell.printFiscalReceipt")}
                          </Button>
                          <Button
                            variant="secondary"
                            className="h-11"
                            onClick={() => {
                              void handleReceiptPdf("download", "fiscal");
                            }}
                            disabled={Boolean(receiptAction)}
                          >
                            {receiptAction?.mode === "download" &&
                            receiptAction.kind === "fiscal" ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <DownloadIcon className="h-4 w-4" aria-hidden />
                            )}
                            {t("sell.downloadFiscalReceipt")}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                    <p className="mt-4 text-center text-xs text-muted-foreground">
                      {t("sell.receiptActionsHint")}
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex min-h-16 items-center justify-between gap-3 border-b border-border px-4 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-base font-semibold text-foreground">
                        {checkoutPanelTitle}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {checkoutSheetSummary}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon"
                      className="h-11 w-11 shrink-0"
                      onClick={() => setMobileCheckoutOpen(false)}
                      aria-label={tCommon("close")}
                    >
                      <CloseIcon className="h-4 w-4" aria-hidden />
                    </Button>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    {saleId && saleQuery.error ? (
                      <div className="bazaar-admin-error mb-3">
                        {translateError(tErrors, saleQuery.error)}
                      </div>
                    ) : null}

                    <div className="bazaar-admin-surface mb-4 p-3">
                      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t("sell.customer")}
                      </p>
                      <div className="mt-2 flex items-center gap-2">
                        <button
                          type="button"
                          className="min-h-11 min-w-0 flex-1 border border-border bg-background px-3 py-2 text-left"
                          onClick={() => setCustomerSelectorOpen(true)}
                          disabled={!activeStoreId}
                        >
                          <span className="block truncate text-sm font-semibold text-foreground">
                            {currentCustomerLabel}
                          </span>
                          {currentCustomerDetails ? (
                            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                              {currentCustomerDetails}
                            </span>
                          ) : null}
                        </button>
                        {currentCustomer ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="icon"
                            className="h-11 w-11 shrink-0"
                            onClick={openCustomerEdit}
                            disabled={
                              !currentCustomer.id || updateCustomerProfileMutation.isLoading
                            }
                            aria-label={t("sell.editCustomer")}
                          >
                            {updateCustomerProfileMutation.isLoading ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <EditIcon className="h-4 w-4" aria-hidden />
                            )}
                          </Button>
                        ) : null}
                        {currentCustomer ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="icon"
                            className="h-11 w-11 shrink-0"
                            onClick={() => void handleClearCustomer()}
                            disabled={updateCustomerMutation.isLoading}
                            aria-label={t("sell.clearCustomer")}
                          >
                            {updateCustomerMutation.isLoading ? (
                              <Spinner className="h-4 w-4" />
                            ) : (
                              <CloseIcon className="h-4 w-4" aria-hidden />
                            )}
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {!hasCartLines && !saleQuery.isLoading && !saleQuery.error ? (
                      <div className="grid min-h-40 place-items-center border border-dashed border-border bg-card p-6 text-center">
                        <div>
                          <EmptyIcon
                            className="mx-auto h-6 w-6 text-muted-foreground"
                            aria-hidden
                          />
                          <p className="mt-3 text-sm font-semibold text-foreground">
                            {t("sell.emptyCartTitle")}
                          </p>
                          <p className="mt-1 text-sm text-muted-foreground">
                            {t("sell.emptyCartHint")}
                          </p>
                        </div>
                      </div>
                    ) : null}

                    {saleId && saleQuery.isLoading && !hasCartLines ? (
                      <div className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
                        <Spinner className="h-4 w-4" />
                        {tCommon("loading")}
                      </div>
                    ) : null}

                    {hasCartLines ? (
                      <div className="space-y-3">
                        {saleLines.map((line) => {
                          const lineDiscountKgs = lineDiscountById.get(line.id) ?? 0;
                          const lineNetTotalKgs = roundMoney(
                            Math.max(0, line.lineTotalKgs - lineDiscountKgs),
                          );

                          return (
                            <div
                              key={line.id}
                              className="rounded-md border border-border bg-card p-3"
                              data-testid="pos-cart-line"
                              data-product-id={getCartLineProductId(line)}
                            >
                              <div className="flex gap-3">
                                {line.product.primaryImage ? (
                                  <PosProductPhotoButton photo={{ name: line.product.name, url: line.product.primaryImage }}
                                    onPreview={setPhotoPreview} className="h-14 w-14 shrink-0 border border-border"
                                    imageClassName="h-full w-full object-cover" />
                                ) : (
                                  <span className="grid h-14 w-14 shrink-0 place-items-center border border-dashed border-border bg-muted/40 text-muted-foreground">
                                    <EmptyIcon className="h-4 w-4" aria-hidden />
                                  </span>
                                )}
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <p className="line-clamp-2 text-sm font-semibold text-foreground">
                                        {line.product.name}{line.variant?.name ? ` · ${line.variant.name}` : ""}{line.manualPrice ? <span className="ml-1 text-xs text-muted-foreground" title={t("tools.manualPrice")} aria-label={t("tools.manualPrice")}>*</span> : null}
                                        {line.product.isBundle ? ` · ${t("sell.bundle")}` : ""}
                                      </p>
                                      {enableSku ? (
                                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                          {line.product.sku}
                                        </p>
                                      ) : null}
                                    </div>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="h-10 w-10 shrink-0 text-muted-foreground hover:text-destructive"
                                      onClick={() => handleRemoveLine(line.id)}
                                      disabled={isLineBusy || completeMutation.isLoading}
                                      aria-label={tCommon("delete")}
                                    >
                                      <DeleteIcon className="h-4 w-4" aria-hidden />
                                    </Button>
                                  </div>

                                  <div className="mt-3 grid grid-cols-[132px_minmax(0,1fr)] gap-2">
                                    <Input
                                      data-testid="pos-line-price"
                                      value={
                                        lineInputDrafts[line.id]?.price ??
                                        formatSaleMoneyDraft(line.unitPriceKgs)
                                      }
                                      aria-label={t("sell.unitPrice")}
                                      inputMode="decimal"
                                      className="order-2 h-11 min-w-0 text-right"
                                      data-pos-control="price"
                                      onFocus={(event) => event.currentTarget.select()}
                                      onChange={(event) =>
                                        handleUpdateLinePrice(line.id, event.currentTarget.value)
                                      }
                                      onBlur={() => handleLinePriceBlur(line)}
                                      onKeyDown={(event) => {
                                        if (event.key === "Enter") {
                                          event.preventDefault();
                                          event.currentTarget.blur();
                                        }
                                        if (event.key === "Escape") {
                                          setLineInputDrafts((current) => ({
                                            ...current,
                                            [line.id]: {
                                              ...current[line.id],
                                              price: formatSaleMoneyDraft(line.unitPriceKgs),
                                            },
                                          }));
                                          event.currentTarget.blur();
                                        }
                                      }}
                                      disabled={
                                        cancelDraftMutation.isLoading || completeMutation.isLoading
                                      }
                                    />
                                    <div
                                      className="order-1 inline-flex h-11 w-[132px] items-center overflow-hidden border border-border bg-background"
                                      data-pos-control="quantity"
                                    >
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="h-11 w-11 rounded-md text-base"
                                        onClick={() =>
                                          handleUpdateQty(
                                            line.id,
                                            String(roundQuantity(Math.max(minimumCartQuantity(line), line.qty - cartQuantityStep(line)))),
                                          )
                                        }
                                        disabled={
                                          line.qty <= minimumCartQuantity(line) ||
                                          cancelDraftMutation.isLoading ||
                                          completeMutation.isLoading
                                        }
                                        aria-label={t("sell.decreaseQty")}
                                      >
                                        -
                                      </Button>
                                      <Input
                                        data-testid="pos-line-qty"
                                        value={lineInputDrafts[line.id]?.qty ?? String(line.qty)}
                                        onChange={(event) =>
                                          handleUpdateQty(line.id, event.currentTarget.value)
                                        }
                                        onFocus={(event) => event.currentTarget.select()}
                                        onBlur={() => handleQtyBlur(line)}
                                        className="h-11 w-11 rounded-md border-y-0 px-1 text-center shadow-none focus-visible:ring-0"
                                        inputMode="decimal"
                                        disabled={
                                          cancelDraftMutation.isLoading ||
                                          completeMutation.isLoading
                                        }
                                      />
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="h-11 w-11 rounded-md text-base"
                                        onClick={() =>
                                          handleUpdateQty(line.id, String(roundQuantity(line.qty + cartQuantityStep(line))))
                                        }
                                        disabled={
                                          cancelDraftMutation.isLoading ||
                                          completeMutation.isLoading
                                        }
                                        aria-label={t("sell.increaseQty")}
                                      >
                                        +
                                      </Button>
                                    </div>
                                  </div>

                                  <div className="mt-3 flex items-end justify-between gap-3">
                                    <div className="min-w-0">
                                      {lineDiscountKgs > 0 ? (
                                        <p className="truncate text-xs text-muted-foreground">
                                          {t("sell.discount")}: {formatSaleMoney(lineDiscountKgs)}
                                        </p>
                                      ) : null}
                                    </div>
                                    <p
                                      className="text-right text-base font-semibold text-foreground"
                                      data-testid="pos-line-total"
                                    >
                                      {formatSaleMoney(lineNetTotalKgs)}
                                    </p>
                                  </div>
                                </div>
                              </div>

                              {saleMarkingEnabled &&
                              line.product.complianceFlags?.requiresMarking ? (
                                <div className="mt-3 space-y-2 border border-border bg-muted/20 p-2">
                                  <p className="text-xs text-muted-foreground">
                                    {t("sell.markingLabel")}
                                    {saleMarkingMode === "REQUIRED_ON_SALE"
                                      ? ` · ${t("sell.markingRequired")}`
                                      : ""}
                                  </p>
                                  <Input
                                    value={markingInput[line.id] ?? ""}
                                    onChange={(event) =>
                                      setMarkingInput((current) => ({
                                        ...current,
                                        [line.id]: event.target.value,
                                      }))
                                    }
                                    placeholder={t("sell.markingPlaceholder")}
                                    className="h-10"
                                  />
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    className="h-9 w-full"
                                    onClick={() => handleSaveMarkingCodes(line.id)}
                                    disabled={isLineBusy || completeMutation.isLoading}
                                  >
                                    {t("sell.markingSave")}
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}

                    {hasCartLines ? (
                      <div className="mt-4 space-y-3">
                        <div className="rounded-md border border-border bg-card p-3">
                          <div className="flex items-center justify-between gap-3 text-sm">
                            <span className="text-muted-foreground">{t("sell.subtotal")}</span>
                            <span className="font-medium text-foreground">
                              {formatSaleMoney(cartSubtotalKgs)}
                            </span>
                          </div>
                          <div className="mt-2 flex items-center justify-between gap-3 text-sm">
                            <span className="text-muted-foreground">{t("sell.discount")}</span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-8 px-2 text-xs"
                              data-pos-discount-editor-toggle
                              onClick={() => void toggleDesktopDiscountEditor()}
                              disabled={isLineBusy || completeMutation.isLoading}
                            >
                              {cartDiscountKgs > 0
                                ? formatSaleMoney(cartDiscountKgs)
                                : `+ ${t("sell.addDiscount")}`}
                            </Button>
                          </div>
                          {showDiscountEditor ? (
                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              <Input
                                value={discountDraft}
                                onChange={(event) => setDiscountDraft(event.target.value)}
                                onBlur={(event) => {
                                  if (discountMode === "AMOUNT" && !(event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest("[data-pos-discount-mode], [data-pos-discount-editor-toggle]"))) void handleUpdateDiscount();
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    if (discountMode === "PERCENTAGE") void handleUpdateDiscount();
                                    else event.currentTarget.blur();
                                  }
                                }}
                                aria-label={t("sell.saleDiscount")}
                                placeholder={t("sell.discountPlaceholder")}
                                inputMode="decimal"
                                disabled={isLineBusy || completeMutation.isLoading}
                                className="h-11 min-w-0 flex-1 text-right"
                              />
                              {renderDiscountMode("h-10 px-2.5 text-xs")}
                              {discountMode === "PERCENTAGE" ? (
                                <Button size="sm" type="button" variant="secondary" disabled={isLineBusy || completeMutation.isLoading} onClick={() => void handleUpdateDiscount()}>
                                  {t("sell.applyDiscount")}
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                          <div className="mt-3 flex items-end justify-between gap-3">
                            <span className="text-sm font-semibold text-foreground">
                              {t("sell.amountDue")}
                            </span>
                            <span
                              className="text-xl font-bold text-foreground"
                              data-testid="pos-cart-total"
                            >
                              {formatSaleMoney(cartTotalKgs)}
                            </span>
                          </div>
                        </div>

                        <div
                          ref={paymentsSectionRef}
                          data-baam-obstacle="action"
                          className="rounded-md border border-border bg-card p-3"
                        >
                          {saleOptions}
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-sm font-semibold text-foreground">
                              {t("sell.paymentsTitle")}
                            </p>
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-muted-foreground">
                                {t("sell.sellInDebt")}
                              </span>
                              <Switch
                                checked={sellInDebt}
                                onCheckedChange={handleSellInDebtChange}
                                disabled={isCompletedSaleEdit}
                              />
                            </div>
                          </div>

                          {sellInDebt ? (
                            <div className="mt-3 space-y-2 border border-warning/30 bg-warning/10 p-2">
                              <p className="text-xs text-muted-foreground">
                                {t("sell.sellInDebtHint")}
                              </p>
                              <Input
                                value={debtFullName}
                                onChange={(event) => setDebtFullName(event.target.value)}
                                placeholder={t("sell.debtFullNamePlaceholder")}
                                disabled={isLineBusy || completeMutation.isLoading}
                                className="h-11"
                              />
                            </div>
                          ) : null}

                          {!sellInDebt ? (
                            <div className="mt-3 space-y-2">
                              {payments.map((payment, index) => (
                                <div
                                  key={`${index}-${payment.method}`}
                                  className="grid grid-cols-[152px_minmax(0,1fr)_44px] gap-2"
                                >
                                  <Select
                                    value={posCheckoutPaymentMethod(payment.method)}
                                    onValueChange={(value) =>
                                      setPayments((current) =>
                                        current.map((item, itemIndex) =>
                                          itemIndex === index
                                            ? { ...item, method: value as PosPaymentMethod }
                                            : item,
                                        ),
                                      )
                                    }
                                  >
                                    <SelectTrigger
                                      aria-label={t("sell.paymentMethod")}
                                      className="h-11"
                                    >
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value={PosPaymentMethod.CASH}>
                                        {t("payments.cash")}
                                      </SelectItem>
                                      <SelectItem value={PosPaymentMethod.TRANSFER}>
                                        {t("payments.transfer")}
                                      </SelectItem>
                                    </SelectContent>
                                  </Select>
                                  <Input
                                    ref={index === 0 ? firstPaymentAmountRef : undefined}
                                    value={
                                      payments.length === 1 ? cartDisplayTotalDraft : payment.amount
                                    }
                                    onChange={(event) => {
                                      if (payments.length === 1) {
                                        return;
                                      }
                                      setPayments((current) =>
                                        current.map((item, itemIndex) =>
                                          itemIndex === index
                                            ? { ...item, amount: event.target.value }
                                            : item,
                                        ),
                                      );
                                    }}
                                    placeholder={t("sell.paymentAmount")}
                                    inputMode="decimal"
                                    readOnly={payments.length === 1}
                                    className="h-11"
                                  />
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="icon"
                                    className="h-11 w-11"
                                    onClick={() => removePaymentRow(index)}
                                    disabled={
                                      payments.length <= 1 ||
                                      isLineBusy ||
                                      completeMutation.isLoading
                                    }
                                    aria-label={tCommon("delete")}
                                  >
                                    <DeleteIcon className="h-4 w-4" aria-hidden />
                                  </Button>
                                </div>
                              ))}
                              <div className="flex items-center justify-between gap-3">
                                <Button
                                  type="button"
                                  variant="secondary"
                                  className="h-10"
                                  onClick={addPaymentRow}
                                  disabled={isLineBusy || completeMutation.isLoading}
                                >
                                  {t("sell.addPayment")}
                                </Button>
                                {showPaymentTotalSummary ? (
                                  <p className="text-sm text-muted-foreground">
                                    {t("sell.paymentTotal")}: {paymentTotalLabel}
                                  </p>
                                ) : null}
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {hasCartLines ? (
                    <div className="space-y-2 border-t border-border bg-background p-4">
                      {!isCompletedSaleEdit ? (
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-11 w-full text-base font-semibold"
                          data-baam-obstacle="action"
                          onClick={() => void handleHoldReceipt()}
                          disabled={
                            !saleId || !hasCartLines || isLineBusy || completeMutation.isLoading
                          }
                        >
                          {holdDraftMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
                          {t("sell.holdReceipt")}
                        </Button>
                      ) : null}
                      <Button
                        className="h-12 w-full bg-success text-base font-semibold text-success-foreground hover:bg-success/90 disabled:bg-success/40 disabled:text-success-foreground/70"
                        data-baam-obstacle="action"
                        onClick={handleComplete}
                        disabled={completeDisabled}
                      >
                        {completeMutation.isLoading || editCompletedSaleMutation.isLoading ? (
                          <Spinner className="h-4 w-4" />
                        ) : null}
                        {isCompletedSaleEdit
                          ? t("sell.saveReceiptCorrection")
                          : sellInDebt
                            ? t("sell.completeDebtSale")
                            : t("sell.completeSale")}
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </section>
          </div>
        ) : null}

        {MobileCustomerSheet()}
      </div>
    );
  };

  if (isPhoneScreen === null) {
    return <div className="min-h-screen bg-background" />;
  }

  // Never present a different active cart as the receipt requested by the warning.
  if (requestedReceiptId) {
    const error = resumeError?.id === requestedReceiptId ? resumeError.message : null;
    const resolved =
      requestedReceiptQuery.data &&
      [CustomerOrderStatus.COMPLETED, CustomerOrderStatus.CANCELED].includes(
        requestedReceiptQuery.data.status as "COMPLETED" | "CANCELED",
      );
    return (
      <main
        data-pos-resume-gate
        className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 px-5 py-10"
      >
        <h1 className="text-xl font-semibold">
          {error ? t("sell.receiptNotOpened") : t("sell.openingReceipt")}
        </h1>
        {requestedReceiptQuery.data ? (
          <p className="font-medium">{requestedReceiptQuery.data.number}</p>
        ) : null}
        {error ? (
          <p role="alert">{resolved ? t("sell.receiptAlreadyResolved") : error}</p>
        ) : (
          <Spinner className="h-5 w-5" />
        )}
        <div className="flex flex-wrap gap-3">
          {error && !resolved ? (
            <Button
              onClick={() =>
                resumeHeldDraftMutation.mutate({ saleId: requestedReceiptId, registerId })
              }
              disabled={resumeHeldDraftMutation.isLoading}
            >
              {tCommon("tryAgain")}
            </Button>
          ) : null}
          {error && activeDraft && activeDraft.id !== requestedReceiptId ? (
            <Button variant="secondary" asChild>
              <Link
                href={`/pos/sell?registerId=${encodeURIComponent(registerId)}${fromShiftClose ? "&from=shift-close" : ""}`}
              >
                {t("sell.openCurrentReceipt", { number: activeDraft.number })}
              </Link>
            </Button>
          ) : null}
          <Button variant="secondary" asChild>
            <Link href={posReturnHref}>
              {fromShiftClose ? t("shifts.returnToClose") : tCommon("back")}
            </Link>
          </Button>
        </div>
      </main>
    );
  }

  return <>
    {isPhoneScreen ? MobilePosView() : DesktopPosSaleView()}
    {loyaltyDialog}
    {/* Keep portal stacks mounted when the responsive sale view changes. */}
    {CustomerEditModal()}
    {ReceiptJournalModal()}
    {JournalSaleDetailModal()}
    {JournalReturnModal()}
    <CompletedReturnReceiptDialog receipt={completedReturn} onClose={() => setCompletedReturn(null)} />
    {CartPriceSyncDialog()}
    <PosProductPhotoDialog photo={photoPreview} onClose={() => setPhotoPreview(null)} />
  </>;
};

export default PosSellPage;
