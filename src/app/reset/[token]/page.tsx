"use client";

import { AuthFrame } from "@/components/auth-frame";
import { useMemo, useState } from "react";
import { useHydrated } from "@/hooks/use-hydrated";
import { useLocaleChange } from "@/hooks/use-locale-change";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { Spinner } from "@/components/ui/spinner";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { FormStack } from "@/components/form-layout";
import { useToast } from "@/components/ui/toast";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";

const ResetTokenPage = () => {
  const hydrated = useHydrated();
  const params = useParams();
  const token = String(params?.token ?? "");
  const t = useTranslations("reset");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const { toast } = useToast();
  const [done, setDone] = useState(false);

  const schema = useMemo(
    () =>
      z.object({
        password: z.string().min(8, t("passwordMin")),
      }),
    [t],
  );

  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { password: "" },
  });
  useLocaleChange(() => {
    if (form.formState.errors.password) void form.trigger("password");
  });

  const resetMutation = trpc.publicAuth.resetPassword.useMutation({
    onSuccess: () => {
      setDone(true);
      toast({ variant: "success", description: t("resetSuccess") });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  return (
    <AuthFrame>
      <div>
        <h1>{t("resetTitle")}</h1>
        <div className="space-y-3">
          {done ? (
            <>
              <p className="text-sm text-muted-foreground">{t("resetSuccess")}</p>
              <Link
                href="/login"
                className="text-sm font-semibold text-primary hover:text-primary/80"
              >
                {t("backToLogin")}
              </Link>
            </>
          ) : (
            <Form {...form}>
              <form
                method="post"
                onSubmit={form.handleSubmit((values) => resetMutation.mutate({ token, ...values }))}
              >
                <FormStack>
                  <FormField
                    control={form.control}
                    name="password"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t("newPassword")}</FormLabel>
                        <FormControl>
                          <PasswordInput
                            {...field}
                            disabled={!hydrated}
                            placeholder={t("passwordPlaceholder")}
                            showLabel={tCommon("showPassword")}
                            hideLabel={tCommon("hidePassword")}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={!hydrated || resetMutation.isLoading}
                  >
                    {resetMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
                    {resetMutation.isLoading ? tCommon("loading") : t("save")}
                  </Button>
                </FormStack>
              </form>
            </Form>
          )}
        </div>
      </div>
    </AuthFrame>
  );
};

export default ResetTokenPage;
