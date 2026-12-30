"use client";

import { AuthFrame } from "@/components/auth-frame";
import { useState } from "react";
import { useHydrated } from "@/hooks/use-hydrated";
import { useLocaleChange } from "@/hooks/use-locale-change";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { z } from "zod";

import { FormStack } from "@/components/form-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { trpc } from "@/lib/trpc";
import { useToast } from "@/components/ui/toast";
import { translateError } from "@/lib/translateError";

const RegisterBusinessPage = () => {
  const hydrated = useHydrated();
  const params = useParams();
  const token = String(params?.token ?? "");
  const t = useTranslations("registerBusiness");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const { toast } = useToast();
  const [submitted, setSubmitted] = useState(false);
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false);
  const [emailDeliveryFailed, setEmailDeliveryFailed] = useState(false);
  const [formError, setFormError] = useState<Parameters<typeof translateError>[1]>(null);
  const [values, setValues] = useState<{
    orgName: string;
    storeName: string;
    storeCode: string;
    legalEntityType?: "IP" | "OSOO" | "AO" | "OTHER";
    legalName?: string;
    inn?: string;
    address?: string;
    phone?: string;
  }>({
    orgName: "",
    storeName: "",
    storeCode: "",
    legalEntityType: undefined,
    legalName: "",
    inn: "",
    address: "",
    phone: "",
  });
  const [fieldErrors, setFieldErrors] = useState<
    Partial<
      Record<
        | "orgName"
        | "storeName"
        | "storeCode"
        | "legalEntityType"
        | "legalName"
        | "inn"
        | "address"
        | "phone",
        string
      >
    >
  >({});

  const schema = z.object({
    orgName: z.string().min(2, t("orgRequired")),
    storeName: z.string().min(2, t("storeRequired")),
    storeCode: z.string().min(2, t("storeCodeRequired")),
    legalEntityType: z.enum(["IP", "OSOO", "AO", "OTHER"]).optional(),
    legalName: z.string().optional(),
    inn: z.string().optional(),
    address: z.string().optional(),
    phone: z.string().optional(),
  });
  useLocaleChange(() => {
    if (Object.values(fieldErrors).some(Boolean)) {
      const result = schema.safeParse(values);
      setFieldErrors(
        result.success
          ? {}
          : Object.fromEntries(
              result.error.issues.map((issue) => [String(issue.path[0]), issue.message]),
            ),
      );
    }
  });

  const mutation = trpc.publicAuth.registerBusiness.useMutation({
    onSuccess: (result) => {
      setNeedsEmailVerification(Boolean(result.requiresEmailVerification));
      setEmailDeliveryFailed(result.verificationEmailSent === false);
      setFormError(null);
      setSubmitted(true);
      toast({
        variant: result.verificationEmailSent === false ? "error" : "success",
        description:
          result.verificationEmailSent === false
            ? t("verificationEmailFailed")
            : result.requiresEmailVerification
              ? t("verifyHintAfterRegistration")
              : t("success"),
      });
    },
    onError: (error) => {
      const message = translateError(tErrors, error);
      setFormError(error);
      toast({ variant: "error", description: message });
    },
  });

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = schema.safeParse(values);
    if (!parsed.success) {
      const nextErrors: Partial<
        Record<
          | "orgName"
          | "storeName"
          | "storeCode"
          | "legalEntityType"
          | "legalName"
          | "inn"
          | "address"
          | "phone",
          string
        >
      > = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (
          typeof key === "string" &&
          (key === "orgName" ||
            key === "storeName" ||
            key === "storeCode" ||
            key === "legalEntityType" ||
            key === "legalName" ||
            key === "inn" ||
            key === "address" ||
            key === "phone")
        ) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});
    setFormError(null);
    setEmailDeliveryFailed(false);
    mutation.mutate({ token, ...parsed.data });
  };

  return (
    <AuthFrame>
      <div>
        <h1>{t("title")}</h1>
        <div className="space-y-3">
          {submitted ? (
            <div className="space-y-2 text-sm text-muted-foreground">
              <p>
                {needsEmailVerification
                  ? emailDeliveryFailed
                    ? t("submittedVerifyEmailFailed")
                    : t("submittedVerify")
                  : t("submitted")}
              </p>
              <Link
                href="/login"
                className="text-sm font-semibold text-primary hover:text-primary/80"
              >
                {t("goToLogin")}
              </Link>
            </div>
          ) : (
            <form method="post" onSubmit={handleSubmit}>
              <FormStack>
                {formError ? (
                  <p className="text-sm font-medium text-danger">
                    {translateError(tErrors, formError)}
                  </p>
                ) : null}
                <div className="space-y-1">
                  <label
                    className="text-sm font-medium text-foreground"
                    htmlFor="register-org-name"
                  >
                    {t("orgName")}
                  </label>
                  <Input
                    id="register-org-name"
                    placeholder={t("orgPlaceholder")}
                    value={values.orgName}
                    onChange={(event) => {
                      const next = event.target.value;
                      setValues((prev) => ({ ...prev, orgName: next }));
                      if (fieldErrors.orgName) {
                        setFieldErrors((prev) => ({ ...prev, orgName: undefined }));
                      }
                    }}
                  />
                  {fieldErrors.orgName ? (
                    <p className="text-xs font-medium text-danger">{fieldErrors.orgName}</p>
                  ) : null}
                </div>
                <div className="space-y-1">
                  <label
                    className="text-sm font-medium text-foreground"
                    htmlFor="register-store-name"
                  >
                    {t("storeName")}
                  </label>
                  <Input
                    id="register-store-name"
                    placeholder={t("storePlaceholder")}
                    value={values.storeName}
                    onChange={(event) => {
                      const next = event.target.value;
                      setValues((prev) => ({ ...prev, storeName: next }));
                      if (fieldErrors.storeName) {
                        setFieldErrors((prev) => ({ ...prev, storeName: undefined }));
                      }
                    }}
                  />
                  {fieldErrors.storeName ? (
                    <p className="text-xs font-medium text-danger">{fieldErrors.storeName}</p>
                  ) : null}
                </div>
                <div className="space-y-1">
                  <label
                    className="text-sm font-medium text-foreground"
                    htmlFor="register-store-code"
                  >
                    {t("storeCode")}
                  </label>
                  <Input
                    id="register-store-code"
                    placeholder={t("storeCodePlaceholder")}
                    value={values.storeCode}
                    onChange={(event) => {
                      const next = event.target.value;
                      setValues((prev) => ({ ...prev, storeCode: next }));
                      if (fieldErrors.storeCode) {
                        setFieldErrors((prev) => ({ ...prev, storeCode: undefined }));
                      }
                    }}
                  />
                  {fieldErrors.storeCode ? (
                    <p className="text-xs font-medium text-danger">{fieldErrors.storeCode}</p>
                  ) : null}
                </div>
                <details
                  className="space-y-3"
                  open={
                    Object.entries(fieldErrors).some(
                      ([field, value]) =>
                        value && !["orgName", "storeName", "storeCode"].includes(field),
                    ) || undefined
                  }
                >
                  <summary className="cursor-pointer text-sm font-medium text-primary">
                    {t("legalEntityType")} · {t("inn")} · {t("address")}
                  </summary>
                  <div className="space-y-1">
                    <label
                      htmlFor="register-legal-type"
                      className="text-sm font-medium text-foreground"
                    >
                      {t("legalEntityType")}
                    </label>
                    <Select
                      value={values.legalEntityType}
                      onValueChange={(value) => {
                        setValues((prev) => ({
                          ...prev,
                          legalEntityType: value as "IP" | "OSOO" | "AO" | "OTHER",
                        }));
                        if (fieldErrors.legalEntityType) {
                          setFieldErrors((prev) => ({ ...prev, legalEntityType: undefined }));
                        }
                      }}
                    >
                      <SelectTrigger id="register-legal-type">
                        <SelectValue placeholder={t("selectLegalEntityType")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="IP">{t("legalEntityTypes.IP")}</SelectItem>
                        <SelectItem value="OSOO">{t("legalEntityTypes.OSOO")}</SelectItem>
                        <SelectItem value="AO">{t("legalEntityTypes.AO")}</SelectItem>
                        <SelectItem value="OTHER">{t("legalEntityTypes.OTHER")}</SelectItem>
                      </SelectContent>
                    </Select>
                    {fieldErrors.legalEntityType ? (
                      <p className="text-xs font-medium text-danger">
                        {fieldErrors.legalEntityType}
                      </p>
                    ) : null}
                  </div>
                  <div className="space-y-1">
                    <label
                      className="text-sm font-medium text-foreground"
                      htmlFor="register-legal-name"
                    >
                      {t("legalName")}
                    </label>
                    <Input
                      id="register-legal-name"
                      placeholder={t("legalNamePlaceholder")}
                      value={values.legalName ?? ""}
                      onChange={(event) => {
                        const next = event.target.value;
                        setValues((prev) => ({ ...prev, legalName: next }));
                        if (fieldErrors.legalName) {
                          setFieldErrors((prev) => ({ ...prev, legalName: undefined }));
                        }
                      }}
                    />
                    {fieldErrors.legalName ? (
                      <p className="text-xs font-medium text-danger">{fieldErrors.legalName}</p>
                    ) : null}
                  </div>
                  <div className="space-y-1">
                    <label className="text-sm font-medium text-foreground" htmlFor="register-inn">
                      {t("inn")}
                    </label>
                    <Input
                      id="register-inn"
                      placeholder={t("innPlaceholder")}
                      value={values.inn ?? ""}
                      onChange={(event) => {
                        const next = event.target.value;
                        setValues((prev) => ({ ...prev, inn: next }));
                        if (fieldErrors.inn) {
                          setFieldErrors((prev) => ({ ...prev, inn: undefined }));
                        }
                      }}
                    />
                    {fieldErrors.inn ? (
                      <p className="text-xs font-medium text-danger">{fieldErrors.inn}</p>
                    ) : null}
                  </div>
                  <div className="space-y-1">
                    <label className="text-sm font-medium text-foreground" htmlFor="register-phone">
                      {t("phone")}
                    </label>
                    <Input
                      id="register-phone"
                      placeholder={t("phonePlaceholder")}
                      value={values.phone ?? ""}
                      onChange={(event) => {
                        const next = event.target.value;
                        setValues((prev) => ({ ...prev, phone: next }));
                        if (fieldErrors.phone) {
                          setFieldErrors((prev) => ({ ...prev, phone: undefined }));
                        }
                      }}
                    />
                    {fieldErrors.phone ? (
                      <p className="text-xs font-medium text-danger">{fieldErrors.phone}</p>
                    ) : null}
                  </div>
                  <div className="space-y-1">
                    <label
                      className="text-sm font-medium text-foreground"
                      htmlFor="register-address"
                    >
                      {t("address")}
                    </label>
                    <Input
                      id="register-address"
                      placeholder={t("addressPlaceholder")}
                      value={values.address ?? ""}
                      onChange={(event) => {
                        const next = event.target.value;
                        setValues((prev) => ({ ...prev, address: next }));
                        if (fieldErrors.address) {
                          setFieldErrors((prev) => ({ ...prev, address: undefined }));
                        }
                      }}
                    />
                    {fieldErrors.address ? (
                      <p className="text-xs font-medium text-danger">{fieldErrors.address}</p>
                    ) : null}
                  </div>
                </details>
                <Button type="submit" className="w-full" disabled={!hydrated || mutation.isLoading}>
                  {mutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
                  {mutation.isLoading ? tCommon("loading") : t("submit")}
                </Button>
              </FormStack>
            </form>
          )}
        </div>
      </div>
    </AuthFrame>
  );
};

export default RegisterBusinessPage;
