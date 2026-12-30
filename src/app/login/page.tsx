import { AuthFrame } from "@/components/auth-frame";
import { getTranslations } from "next-intl/server";
import type { Metadata } from "next";
import Link from "next/link";

import { LoginForm } from "@/components/login-form";

// The sign-in page renders only local messages and theme. Credential checks
// stay on the auth API while the form can be rendered near the browser.
export const runtime = "edge";

const accountLink =
  "inline-flex min-h-11 items-center justify-center rounded-md px-2 text-center text-sm font-semibold leading-snug text-primary hover:bg-primary/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export const generateMetadata = async (): Promise<Metadata> => {
  const t = await getTranslations("auth");
  return {
    title: { absolute: t("loginTitle") },
    robots: { index: false, follow: true },
  };
};

const LoginPage = async () => {
  const t = await getTranslations("auth");
  const mode = process.env.SIGNUP_MODE ?? "invite_only";
  const isOpenMode = mode === "open";

  return (
    <AuthFrame login>
      <h1>{t("loginTitle")}</h1>
      <LoginForm />
      <div className="mt-4 grid justify-items-center">
        <Link href="/signup" className={accountLink}>
          {t(isOpenMode ? "createAccount" : "requestAccess")}
        </Link>
        <Link href="/invite" className={accountLink}>
          {t("acceptInvite")}
        </Link>
      </div>
    </AuthFrame>
  );
};

export default LoginPage;
