"use client";

import { AuthFrame } from "@/components/auth-frame";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormStack } from "@/components/form-layout";

const resolveToken = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const match = trimmed.match(/\/invite\/([^/?#]+)/i);
  if (match?.[1]) {
    return match[1];
  }
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? null;
};

const InviteEntryPage = () => {
  const t = useTranslations("invite");
  const router = useRouter();
  const [input, setInput] = useState("");
  const [error, setError] = useState(false);

  return (
    <AuthFrame backLabel={t("goToLogin")}>
      <div>
        <h1>{t("entryTitle")}</h1>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("entrySubtitle")}</p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const token = resolveToken(input);
              if (!token) {
                setError(true);
                return;
              }
              setError(false);
              router.push(`/invite/${token}`);
            }}
          >
            <FormStack>
              <div className="space-y-1">
                <Label htmlFor="invite-token">{t("entryLabel")}</Label>
                <Input
                  id="invite-token"
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder={t("entryPlaceholder")}
                />
              </div>
              {error ? (
                <p className="text-xs font-medium text-danger">{t("entryInvalid")}</p>
              ) : null}
              <Button type="submit" className="w-full">
                {t("entrySubmit")}
              </Button>
              <p className="text-xs text-muted-foreground">{t("entryHint")}</p>
            </FormStack>
          </form>
        </div>
      </div>
    </AuthFrame>
  );
};

export default InviteEntryPage;
