// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OrderPayment } from "@/components/pos/order-payment";
import { formatKgsMoney, type CurrencySource } from "@/lib/currencyDisplay";
import ru from "../../messages/ru.json";

type PaymentInfo = {
  canReturn: boolean;
  returnLines: never[];
  paidKgs: number;
  actualPaidKgs: number;
  actualPayments: Array<{ method: "CASH" | "CARD" | "TRANSFER" | "OTHER"; amountKgs: number }>;
  offsetKgs: number;
  hasEvidence: boolean;
  remainingKgs: number;
  canPay: boolean;
  shifts: Array<{ id: string; name: string }>;
};

const offsetPayment: PaymentInfo = {
  canReturn: false,
  returnLines: [],
  paidKgs: 150,
  actualPaidKgs: 50,
  actualPayments: [{ method: "CASH", amountKgs: 50 }],
  offsetKgs: 100,
  hasEvidence: true,
  remainingKgs: 0,
  canPay: false,
  shifts: [],
};

const unpaidOrder: PaymentInfo = {
  ...offsetPayment,
  paidKgs: 0,
  actualPaidKgs: 0,
  actualPayments: [],
  offsetKgs: 0,
  hasEvidence: false,
  remainingKgs: 34_900,
  canPay: true,
  shifts: [{ id: "shift-1", name: "Register 1" }],
};

type PaymentError = { message: string; data: { httpStatus: number } };

let paymentInfo = offsetPayment;
let paymentError: PaymentError | null = null;
let platform: "web" | "ios" = "web";
const recordPayment = vi.fn();

beforeEach(() => {
  paymentInfo = offsetPayment;
  paymentError = null;
  platform = "web";
  recordPayment.mockClear();
});

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { role: "ADMIN" } } }),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    salesOrders: {
      paymentInfo: { useQuery: () => ({ data: paymentInfo, error: null, refetch: vi.fn() }) },
      recordPayment: {
        useMutation: (options: { onError: (error: PaymentError) => void }) => {
          const [error, setError] = React.useState<PaymentError | null>(null);
          return {
            mutate: (input: unknown) => {
              recordPayment(input);
              if (paymentError) {
                setError(paymentError);
                options.onError(paymentError);
              }
            },
            isLoading: false,
            error,
          };
        },
      },
    },
  },
}));

vi.mock("@/components/pos/order-return", () => ({
  OrderReturn: () => null,
}));

vi.mock("@/lib/native/useNativePlatform", () => ({
  useNativePlatform: () => platform,
}));

const renderPayment = (currency: CurrencySource) =>
  render(
    <NextIntlClientProvider locale="ru" messages={ru} timeZone="Asia/Bishkek">
      <OrderPayment customerOrderId="order-1" currency={currency} onPaid={() => undefined} />
    </NextIntlClientProvider>,
  );

const kgs = { currencyCode: "KGS", currencyRateKgsPerUnit: 1 };
const moneyKgs = (value: number) => formatKgsMoney(value, "ru", kgs);

function enterSplitPayment(secondAmount = "4000") {
  fireEvent.change(screen.getByLabelText("Сумма, KGS"), { target: { value: "30000" } });
  fireEvent.click(screen.getByRole("button", { name: "Добавить способ оплаты" }));
  fireEvent.change(screen.getByLabelText("Второй способ оплаты"), { target: { value: "TRANSFER" } });
  fireEvent.change(screen.getByLabelText("Сумма второго платежа, KGS"), { target: { value: secondAmount } });
}

const confirmReceipt = () => screen.getByRole("button", { name: "Подтвердить получение" });

describe("order payment settlement labels", () => {
  it("shows actual money separately from offset credit and the settled total", () => {
    renderPayment(kgs);
    const money = (value: number) => formatKgsMoney(value, "ru", kgs);
    expect(screen.getByText(/^Получено:/).textContent).toBe(`Получено: ${money(50)}`);
    expect(screen.getByText(/^Зачтено обменом:/).textContent).toBe(
      `Зачтено обменом: ${money(100)}`,
    );
    expect(screen.getByText(/^Всего зачтено:/).textContent).toBe(`Всего зачтено: ${money(150)}`);
    expect(screen.queryByText(`Получено: ${money(150)}`)).toBeNull();
  });

  it("formats settlement amounts in the order currency while keeping the input in KGS", () => {
    const usd = { currencyCode: "USD", currencyRateKgsPerUnit: 87.5 };
    paymentInfo = {
      ...offsetPayment,
      remainingKgs: 100,
      canPay: true,
      shifts: [{ id: "shift-1", name: "Register 1" }],
    };
    renderPayment(usd);
    const money = (value: number) => formatKgsMoney(value, "ru", usd);
    const received = screen.getByText(/^Получено:/);
    expect(received.textContent).toContain(money(50));
    expect(received.textContent).toContain("$");
    expect(received.textContent).not.toContain("сом");
    expect(screen.getByText(/^Зачтено обменом:/).textContent).toContain(money(100));
    expect(screen.getByText(/^Всего зачтено:/).textContent).toContain(money(150));
    expect(screen.getByLabelText("Сумма, KGS")).toBeTruthy();
  });

  it("keeps the native iOS payment form on the single-method contract", () => {
    platform = "ios";
    paymentInfo = unpaidOrder;
    renderPayment(kgs);

    expect(screen.queryByRole("button", { name: "Добавить способ оплаты" })).toBeNull();
    fireEvent.click(confirmReceipt());
    expect(recordPayment).toHaveBeenCalledExactlyOnceWith({
      customerOrderId: "order-1",
      shiftId: "shift-1",
      method: "CASH",
      amountKgs: 34_900,
      idempotencyKey: expect.any(String),
    });
  });
});

describe("recording money received for an order", () => {
  beforeEach(() => {
    paymentInfo = unpaidOrder;
    renderPayment(kgs);
  });

  it("retains the original payload for a single payment", () => {
    fireEvent.change(screen.getByLabelText("Сумма, KGS"), { target: { value: "34000" } });
    fireEvent.click(confirmReceipt());
    expect(recordPayment).toHaveBeenCalledExactlyOnceWith({
      customerOrderId: "order-1",
      shiftId: "shift-1",
      method: "CASH",
      amountKgs: 34_000,
      idempotencyKey: expect.any(String),
    });
  });

  it("previews the amount and balance and records both methods in one request", () => {
    enterSplitPayment();
    const toCollect = screen.getByText(/^К внесению(?:[:\s]|$)/);
    const remaining = screen.getByText(/^Останется к доплате(?:[:\s]|$)/);
    expect(toCollect.parentElement?.textContent).toContain(moneyKgs(34_000));
    expect(remaining.parentElement?.textContent).toContain(moneyKgs(900));

    fireEvent.click(confirmReceipt());
    expect(recordPayment).toHaveBeenCalledExactlyOnceWith({
      customerOrderId: "order-1",
      shiftId: "shift-1",
      payments: [
        { method: "CASH", amountKgs: 30_000 },
        { method: "TRANSFER", amountKgs: 4_000 },
      ],
      idempotencyKey: expect.any(String),
    });
  });

  it("blocks the combined overpayment even when each amount fits on its own", () => {
    enterSplitPayment("5000");
    expect(confirmReceipt()).toHaveProperty("disabled", true);
    fireEvent.click(confirmReceipt());
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it("retries an uncertain result with the same parts and idempotency key", () => {
    paymentError = { message: "requestInProgress", data: { httpStatus: 409 } };
    enterSplitPayment();
    fireEvent.click(confirmReceipt());
    expect(screen.getByLabelText("Сумма, KGS")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Сумма второго платежа, KGS")).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByRole("button", { name: "Повторить подтверждение" }));
    expect(recordPayment).toHaveBeenCalledTimes(2);
    expect(recordPayment.mock.calls[1]?.[0]).toEqual(recordPayment.mock.calls[0]?.[0]);
  });
});
