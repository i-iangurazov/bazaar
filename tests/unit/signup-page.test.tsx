// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SignupPage from "@/app/signup/page";

const mocks = vi.hoisted(() => ({
  locale: "ru",
  localizeErrors: false,
  modeQuery: {
    data: undefined as { mode: "open" | "invite_only" } | undefined,
    isLoading: true,
    error: null as Error | null,
    refetch: vi.fn(),
  },
  signupMutate: vi.fn(),
  requestMutate: vi.fn(),
  requestSuccess: null as (() => void) | null,
  signupSuccess: null as ((result: { accountCreated: boolean; nextPath?: string; verificationEmailSent?: boolean; verifyLink?: string }, variables: { preferredLocale: string }) => Promise<void>) | null,
  signupError: null as ((error: { message: string }) => void) | null,
  track: vi.fn(),
  trackSignup: vi.fn(() => Promise.resolve()),
  trackMetaSignup: vi.fn(() => Promise.resolve()),
  navigate: vi.fn((path: string, replace: (path: string) => void) => replace(path)),
  replace: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace }) }));
vi.mock("next-intl", () => ({
  useLocale: () => mocks.locale,
  useTranslations: (namespace: string) =>
    Object.assign((key: string) => `${namespace}.${key}${mocks.localizeErrors && (namespace === "errors" || ["emailInvalid", "nameRequired", "passwordMin"].includes(key)) ? `:${mocks.locale}` : ""}`, { has: () => true }),
}));
vi.mock("@/components/auth-brand", () => ({ AuthBrand: () => <span>BAZAAR</span> }));
vi.mock("@/components/marketing/PublicControls", () => ({
  PublicControls: () => <span>Interface language</span>,
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/lib/marketingAnalytics", () => ({
  trackMarketingEvent: mocks.track, trackSignupBeforeNavigation: mocks.trackSignup,
  replaceAfterMarketingSuccess: mocks.navigate,
}));
vi.mock("@/lib/metaMarketing", () => ({ trackMetaSignupBeforeNavigation: mocks.trackMetaSignup }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    publicAuth: {
      signupMode: { useQuery: () => mocks.modeQuery },
      requestAccess: {
        useMutation: (options: { onSuccess: () => void }) => {
          mocks.requestSuccess = options.onSuccess;
          return { mutate: mocks.requestMutate, isLoading: false };
        },
      },
      signup: {
        useMutation: (options: { onError: (error: { message: string }) => void; onSuccess: NonNullable<typeof mocks.signupSuccess> }) => {
          mocks.signupError = options.onError;
          mocks.signupSuccess = options.onSuccess;
          return { mutate: mocks.signupMutate, isLoading: false };
        },
      },
    },
  },
}));

describe("signup mode transitions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.trackSignup.mockResolvedValue(undefined);
    mocks.trackMetaSignup.mockResolvedValue(undefined);
    mocks.locale = "ru";
    mocks.localizeErrors = false;
    mocks.modeQuery.data = undefined;
    mocks.modeQuery.isLoading = true;
    mocks.modeQuery.error = null;
    // Radix scrolls the selected option into view when the list opens.
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("moves through mobile registration fields without discarding values or submitting", () => {
    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.data = { mode: "open" };
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    render(<SignupPage />);
    const name = screen.getByLabelText("signup.name") as HTMLInputElement;
    const email = screen.getByLabelText("signup.email");
    const password = screen.getByLabelText("signup.password");
    for (const field of [email, password]) {
      Object.defineProperty(field, "getClientRects", { value: () => ({ length: 1 }) });
    }
    fireEvent.change(name, { target: { value: "Synthetic Reviewer" } });
    name.focus();
    expect(fireEvent.keyDown(name, { key: "Enter" })).toBe(false);
    expect(document.activeElement).toBe(email);
    expect(fireEvent.keyDown(email, { key: "Enter" })).toBe(false);
    expect(document.activeElement).toBe(password);
    expect(name.value).toBe("Synthetic Reviewer");
    expect(fireEvent.keyDown(password, { key: "Enter" })).toBe(true);
    expect(mocks.signupMutate).not.toHaveBeenCalled();
  });

  it("measures a new account after server success and does not count onboarding resumption", async () => {
    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.data = { mode: "open" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
    render(<SignupPage />);
    expect(mocks.trackSignup).not.toHaveBeenCalled();
    expect(mocks.trackMetaSignup).not.toHaveBeenCalled();
    await act(async () => mocks.signupSuccess?.({ accountCreated: false, nextPath: "/register-business/resume-token" }, { preferredLocale: "ru" }));
    expect(mocks.trackSignup).not.toHaveBeenCalled();
    expect(mocks.trackMetaSignup).not.toHaveBeenCalled();
    await act(async () => mocks.signupSuccess?.({ accountCreated: true, nextPath: "/register-business/new-token" }, { preferredLocale: "ru" }));
    expect(mocks.trackSignup).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.trackMetaSignup).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenLastCalledWith("/register-business/new-token", expect.any(Function));
  });

  it("waits for the bounded Meta event independently of Google and never repeats the signup write", async () => {
    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.data = { mode: "open" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
    let complete!: () => void;
    mocks.trackMetaSignup.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    render(<SignupPage />);
    let result!: Promise<void>;
    await act(async () => { result = mocks.signupSuccess!({ accountCreated: true, nextPath: "/register-business/private-token" }, { preferredLocale: "ru" }); });
    expect(mocks.navigate).not.toHaveBeenCalled();
    await act(async () => { complete(); await result; });
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("/register-business/private-token", expect.any(Function));
    expect(mocks.signupMutate).not.toHaveBeenCalled();
  });

  it.each([true, false])("awaits event processing before the private business redirect, including locale failure: %s", async localeSucceeds => {
    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.data = { mode: "open" };
    const fetchLocale = vi.fn(() => localeSucceeds ? Promise.resolve({ ok: true }) : Promise.reject(new Error("Synthetic locale failure")));
    vi.stubGlobal("fetch", fetchLocale);
    let completeEvent!: () => void;
    mocks.trackSignup.mockReturnValueOnce(new Promise(resolve => { completeEvent = resolve; }));
    render(<SignupPage />);
    let success!: Promise<void>;
    await act(async () => {
      success = mocks.signupSuccess!({ accountCreated: true, nextPath: "/register-business/private-token" }, { preferredLocale: "ru" });
    });
    // Catch the existing locale failure semantics before completing the SDK wait.
    const settled = success.catch(error => error);
    expect(fetchLocale).toHaveBeenCalledExactlyOnceWith("/api/locale", expect.objectContaining({ method: "POST" }));
    expect(mocks.trackSignup).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toBeTruthy();
    await act(async () => { completeEvent(); await settled; });
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("/register-business/private-token", expect.any(Function));
    expect(mocks.signupMutate).not.toHaveBeenCalled(); // Never retry the successful server write.
  });

  it("awaits the same bounded event before a successful signup redirects to login", async () => {
    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.data = { mode: "open" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
    let completeEvent!: () => void;
    mocks.trackSignup.mockReturnValueOnce(new Promise(resolve => { completeEvent = resolve; }));
    render(<SignupPage />);
    let success!: Promise<void>;
    await act(async () => {
      success = mocks.signupSuccess!({ accountCreated: true }, { preferredLocale: "ru" });
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
    await act(async () => { completeEvent(); await success; });
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("/login", expect.any(Function));
    expect(mocks.trackSignup).toHaveBeenCalledTimes(1);
    expect(mocks.signupMutate).not.toHaveBeenCalled();
  });

  it("translates displayed validation without clearing values or changing the selected account language", () => {
    mocks.localizeErrors = true;
    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.data = { mode: "open" };
    const page = render(<SignupPage />);
    const language = screen.getByRole("combobox", { name: "signup.preferredLocale" });
    fireEvent.keyDown(language, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "common.locales.en" }));
    fireEvent.change(screen.getByLabelText("signup.name"), { target: { value: "Synthetic User" } });
    fireEvent.change(screen.getByLabelText("signup.email"), { target: { value: "synthetic@example.invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "signup.createAccount" }));
    expect(screen.getByText("signup.passwordMin:ru")).toBeTruthy();
    mocks.locale = "kg";
    page.rerender(<SignupPage />);
    expect(screen.getByText("signup.passwordMin:kg")).toBeTruthy();
    expect(screen.queryByText("signup.passwordMin:ru")).toBeNull();
    expect((screen.getByLabelText("signup.name") as HTMLInputElement).value).toBe("Synthetic User");
    expect((screen.getByLabelText("signup.email") as HTMLInputElement).value).toBe("synthetic@example.invalid");
    expect(language.textContent).toContain("common.locales.en");
    expect(mocks.signupMutate).not.toHaveBeenCalled();
  });

  it("retranslates a server error without resubmitting a registration", () => {
    mocks.localizeErrors = true;
    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.data = { mode: "open" };
    const page = render(<SignupPage />);
    act(() => mocks.signupError?.({ message: "signupInviteOnly" }));
    expect(screen.getByText("errors.signupInviteOnly:ru")).toBeTruthy();
    mocks.locale = "en";
    page.rerender(<SignupPage />);
    expect(screen.getByText("errors.signupInviteOnly:en")).toBeTruthy();
    expect(screen.queryByText("errors.signupInviteOnly:ru")).toBeNull();
    expect(mocks.signupMutate).not.toHaveBeenCalled();
  });

  it.each(["kg", "en"])(
    "keeps the %s language selected on the landing when registering",
    (locale) => {
      mocks.locale = locale;
      mocks.modeQuery.isLoading = false;
      mocks.modeQuery.data = { mode: "open" };
      render(<SignupPage />);
      expect(
        screen.getByRole("combobox", { name: "signup.preferredLocale" }).textContent,
      ).toContain(`common.locales.${locale}`);
      fireEvent.change(screen.getByLabelText("signup.name"), {
        target: { value: "Synthetic User" },
      });
      fireEvent.change(screen.getByLabelText("signup.email"), {
        target: { value: "language@example.invalid" },
      });
      fireEvent.change(screen.getByLabelText("signup.password"), {
        target: { value: "synthetic-password" },
      });
      fireEvent.click(screen.getByRole("button", { name: "signup.createAccount" }));
      expect(mocks.signupMutate).toHaveBeenCalledWith(
        expect.objectContaining({ preferredLocale: locale }),
      );
    },
  );

  it("loads the open form with a named language selector and preserves entered values on failure", () => {
    const page = render(<SignupPage />);
    expect(screen.getByRole("status").textContent).toContain("common.loading");
    expect(screen.queryByRole("combobox")).toBeNull();

    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.data = { mode: "open" };
    page.rerender(<SignupPage />);

    expect(screen.queryByRole("status")).toBeNull();
    const language = screen.getByRole("combobox", { name: "signup.preferredLocale" });
    fireEvent.keyDown(language, { key: "ArrowDown" });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "common.locales.ru",
      "common.locales.kg",
      "common.locales.en",
    ]);
    fireEvent.click(screen.getByRole("option", { name: "common.locales.kg" }));
    fireEvent.change(screen.getByLabelText("signup.name"), { target: { value: "Synthetic User" } });
    fireEvent.change(screen.getByLabelText("signup.email"), {
      target: { value: "signup@example.com" },
    });
    fireEvent.change(screen.getByLabelText("signup.password"), {
      target: { value: "synthetic-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "signup.createAccount" }));

    expect(mocks.signupMutate).toHaveBeenCalledWith({
      name: "Synthetic User",
      email: "signup@example.com",
      password: "synthetic-password",
      preferredLocale: "kg",
    });
    expect(mocks.requestMutate).not.toHaveBeenCalled();
    act(() => mocks.signupError?.({ message: "signupInviteOnly" }));
    expect(screen.getByText("errors.signupInviteOnly")).toBeTruthy();
    expect((screen.getByLabelText("signup.name") as HTMLInputElement).value).toBe("Synthetic User");
    expect((screen.getByLabelText("signup.email") as HTMLInputElement).value).toBe(
      "signup@example.com",
    );
    expect(language.textContent).toContain("common.locales.kg");
  });

  it("loads only the invitation request form and retains its success semantics", () => {
    const page = render(<SignupPage />);
    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.data = { mode: "invite_only" };
    page.rerender(<SignupPage />);

    expect(screen.queryByLabelText("signup.password")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.change(screen.getByLabelText("signup.email"), {
      target: { value: "request@example.com" },
    });
    fireEvent.change(screen.getByLabelText("signup.orgName"), {
      target: { value: "Synthetic Business" },
    });
    fireEvent.click(screen.getByRole("button", { name: "signup.requestAccess" }));

    expect(mocks.requestMutate).toHaveBeenCalledWith({
      email: "request@example.com",
      orgName: "Synthetic Business",
    });
    expect(mocks.signupMutate).not.toHaveBeenCalled();
    act(() => mocks.requestSuccess?.());
    expect(mocks.track).toHaveBeenCalledExactlyOnceWith("access_request_submitted");
    expect(screen.getByText("signup.submittedRequest")).toBeTruthy();
    expect(screen.getByRole("link", { name: "signup.backToLogin" }).getAttribute("href")).toBe(
      "/login",
    );
  });

  it("shows a recoverable mode lookup error without assuming open registration", () => {
    const page = render(<SignupPage />);
    mocks.modeQuery.isLoading = false;
    mocks.modeQuery.error = new Error("synthetic network failure");
    page.rerender(<SignupPage />);

    expect(screen.getByRole("alert").textContent).toContain("errors.genericMessage");
    expect(screen.queryByRole("button", { name: "signup.createAccount" })).toBeNull();
    expect(screen.queryByRole("button", { name: "signup.requestAccess" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "common.tryAgain" }));
    expect(mocks.modeQuery.refetch).toHaveBeenCalledOnce();
    expect(mocks.signupMutate).not.toHaveBeenCalled();
    expect(mocks.requestMutate).not.toHaveBeenCalled();
  });
});
