"use client";

import { AuthFrame } from "@/components/auth-frame";
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { trpc } from "@/lib/trpc";
import { QueryErrorState } from "@/components/query-error-state";
import { Alert } from "@/components/ui/alert";

const VerifyPage = () => {
  const params = useParams();
  const router = useRouter();
  const token = String(params?.token ?? "");
  const t = useTranslations("verify");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const [status, setStatus] = useState<"loading" | "success" | "invalid" | "error">("loading");
  const [nextPath, setNextPath] = useState("/login");
  const requestedTokenRef = useRef<string | null>(null);

  const verifyMutation = trpc.publicAuth.verifyEmail.useMutation({
    onSuccess: (result) => {
      setNextPath(result.nextPath ?? "/login");
      setStatus("success");
    },
    onError: (error) => {
      const code = error.data?.code;
      setStatus(
        code === "NOT_FOUND" || code === "BAD_REQUEST" || code === "CONFLICT" ? "invalid" : "error",
      );
    },
  });

  useEffect(() => {
    if (!token || requestedTokenRef.current === token) {
      return;
    }
    requestedTokenRef.current = token;
    setStatus("loading");
    setNextPath("/login");
    verifyMutation.mutate({ token });
  }, [token, verifyMutation]);

  return (
    <AuthFrame>
      <div>
        <h1>{t("title")}</h1>
        <div className="space-y-2 text-sm text-muted-foreground">
          {status === "loading" ? (
            <div className="flex items-center gap-2">
              <Spinner className="h-4 w-4" />
              {tCommon("loading")}
            </div>
          ) : status === "error" ? (
            <QueryErrorState
              onRetry={() => {
                setStatus("loading");
                verifyMutation.mutate({ token });
              }}
            />
          ) : status === "invalid" ? (
            <Alert variant="destructive" role="alert">
              {tErrors("tokenInvalid")}
            </Alert>
          ) : (
            <p>{t("success")}</p>
          )}
          {status !== "loading" ? (
            <Button
              type="button"
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => router.push(nextPath)}
            >
              {nextPath.startsWith("/register-business")
                ? t("goToRegisterBusiness")
                : t("goToLogin")}
            </Button>
          ) : null}
        </div>
      </div>
    </AuthFrame>
  );
};

export default VerifyPage;
