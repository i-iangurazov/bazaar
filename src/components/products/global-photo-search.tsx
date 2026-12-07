"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { useToast } from "@/components/ui/toast";
import { trpc } from "@/lib/trpc";
import type { ProductPhotoSearchButton } from "./product-photo-search";
import { ProductPhotoSearchTrigger } from "./product-photo-search-trigger";

/** The existing store list enforces membership; the dialog always asks for a scope. */
export function GlobalPhotoSearch({ identityKey, canViewProducts }: { identityKey: string; canViewProducts: boolean }) {
  const [open, setOpen] = useState(false);
  const [Search, setSearch] = useState<typeof ProductPhotoSearchButton | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tErrors = useTranslations("errors");
  const { toast } = useToast();
  const stores = trpc.stores.list.useQuery(undefined, { enabled: open, staleTime: 60_000 });

  async function openSearch() {
    if (open) return;
    setOpen(true);
    if (Search) return;
    try {
      const { ProductPhotoSearchButton } = await import("./product-photo-search");
      setSearch(() => ProductPhotoSearchButton);
    } catch {
      setOpen(false);
      toast({ variant: "error", description: tErrors("genericMessage") });
    }
  }

  return (
    <>
      <ProductPhotoSearchTrigger
        open={open && Boolean(Search)}
        onOpen={() => { void openSearch(); }}
        disabled={stores.isSuccess && !stores.data.length}
        pending={open && !Search}
        triggerRef={triggerRef}
        iconOnly
      />
      {Search ? (
        <Search
          identityKey={identityKey}
          storeId=""
          stores={stores.data ?? []}
          open={open}
          onOpenChange={setOpen}
          returnFocusRef={triggerRef}
          loadingStores={stores.isLoading}
          storeError={stores.isError}
          onRetryStores={() => { void stores.refetch(); }}
          selectionMode={canViewProducts ? "card" : "preview"}
        />
      ) : null}
    </>
  );
}
