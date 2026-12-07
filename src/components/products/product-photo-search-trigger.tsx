"use client";

import type { Ref } from "react";
import { Camera } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export function ProductPhotoSearchTrigger({
  open, onOpen, disabled, iconOnly, iconOnMobile, pending, triggerRef,
}: {
  open: boolean;
  onOpen: () => void;
  disabled?: boolean;
  iconOnly?: boolean;
  iconOnMobile?: boolean;
  pending?: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  const t = useTranslations("productPhotoSearch");
  const label = t("open");
  return (
    <Button
      ref={triggerRef}
      type="button"
      variant="secondary"
      size={iconOnly ? "icon" : "default"}
      className={cn(
        iconOnly && "h-11 w-11 shrink-0 md:h-9 md:w-9",
        iconOnMobile && "max-md:h-11 max-md:w-11 max-md:shrink-0 max-md:p-0",
      )}
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-busy={pending || undefined}
      disabled={disabled}
      onClick={onOpen}
    >
      {pending ? <Spinner className="h-4 w-4" /> : <Camera className="h-4 w-4" aria-hidden />}
      {!iconOnly ? <span className={cn(iconOnMobile && "hidden md:inline")}>{label}</span> : null}
    </Button>
  );
}
