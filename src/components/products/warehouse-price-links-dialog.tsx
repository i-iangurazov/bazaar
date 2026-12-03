"use client";

import { useId, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Modal } from "@/components/ui/modal";
import { Spinner } from "@/components/ui/spinner";
import { translateError } from "@/lib/translateError";
import { trpc } from "@/lib/trpc";

type Store = { id: string; name: string };

type Props = {
  store: Store;
  stores: Store[];
  onClose: () => void;
  onSelectSource: (storeId: string) => void;
  onSaved: () => void;
  returnFocusRef: RefObject<HTMLElement | null>;
};

export function WarehousePriceLinksDialog({
  store,
  stores,
  onClose,
  onSelectSource,
  onSaved,
  returnFocusRef,
}: Props) {
  const t = useTranslations("products.warehousePrices");
  const common = useTranslations("common");
  const errors = useTranslations("errors");
  const utils = trpc.useUtils();
  const idPrefix = useId();
  const configuration = trpc.storePrices.warehousePriceLinks.useQuery({ storeId: store.id });
  const save = trpc.storePrices.configureWarehousePriceLinks.useMutation();
  const [draft, setDraft] = useState<{ previous: string[]; targets: string[] } | null>(null);
  const incoming = configuration.data?.incomingSource;
  const targets = draft?.targets ?? configuration.data?.outgoingTargetIds ?? [];
  const selected = new Set(targets);
  const unavailable = new Set(configuration.data?.unavailableTargetIds);
  const needsReload =
    save.error?.message === "warehousePriceLinksStale" ||
    save.error?.message === "warehousePriceLinkConflict";
  const dirty =
    draft && (draft.previous.length !== selected.size || draft.previous.some((id) => !selected.has(id)));
  const options = stores.filter((option) => option.id !== store.id);

  function toggle(id: string, checked: boolean) {
    if (!configuration.data) return;
    save.reset();
    const initial = configuration.data.outgoingTargetIds;
    setDraft((current) => {
      const currentIds = current?.targets ?? initial;
      return {
        previous: current?.previous ?? initial,
        targets: checked ? [...currentIds, id] : currentIds.filter((entry) => entry !== id),
      };
    });
  }

  async function apply() {
    if (!draft || !dirty || needsReload || save.isLoading) return;
    try {
      await save.mutateAsync({
        sourceStoreId: store.id,
        targetStoreIds: draft.targets,
        expectedTargetIds: draft.previous,
      });
    } catch {
      return;
    }
    void utils.storePrices.warehousePriceLinks.invalidate();
    onSaved();
  }

  async function reload() {
    const result = await configuration.refetch();
    if (!result.isSuccess) return;
    setDraft(null);
    save.reset();
  }

  return (
    <Modal
      open
      title={t("title")}
      subtitle={store.name}
      mobileSheet
      className="sm:rounded-xl"
      onOpenChange={(open) => {
        if (!open && !save.isLoading) onClose();
      }}
      returnFocusRef={returnFocusRef}
      footer={
        <div className="flex flex-wrap justify-end gap-2 border-t border-border bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5">
          <Button type="button" variant="secondary" disabled={save.isLoading} onClick={onClose}>
            {common(incoming ? "close" : "cancel")}
          </Button>
          {incoming && stores.some((option) => option.id === incoming.id) ? (
            <Button type="button" onClick={() => onSelectSource(incoming.id)}>
              {t("openSource")}
            </Button>
          ) : needsReload || configuration.isError ? (
            <Button type="button" disabled={configuration.isFetching} onClick={() => void reload()}>
              {t("reload")}
            </Button>
          ) : configuration.data && !incoming ? (
            <Button type="button" disabled={!dirty || save.isLoading} onClick={() => void apply()}>
              {save.isLoading ? <Spinner className="h-4 w-4" /> : null}
              {save.isLoading ? common("saving") : t("save")}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-4">
        {configuration.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Spinner className="size-4" />
            {common("loading")}
          </div>
        ) : null}
        {configuration.isError || save.error ? (
          <Alert role="alert" variant={needsReload ? "warning" : "destructive"}>
            <AlertDescription>{translateError(errors, configuration.error ?? save.error)}</AlertDescription>
          </Alert>
        ) : null}
        {incoming ? (
          <div className="space-y-2">
            <h3 className="font-semibold">{t("incoming", { store: incoming.name })}</h3>
            <p className="text-sm text-muted-foreground">{t("exceptions")}</p>
          </div>
        ) : configuration.data ? (
          <>
            <p className="text-sm text-muted-foreground">{t("appliesOnEdit", { store: store.name })}</p>
            <fieldset disabled={save.isLoading || needsReload} className="min-w-0 space-y-2">
              <legend className="mb-2 text-sm font-semibold">{t("destinations")}</legend>
              {options.map((option, index) => {
                const checked = selected.has(option.id);
                const disabled = unavailable.has(option.id) && !checked;
                const id = `${idPrefix}-${index}`;
                return (
                  <label
                    key={option.id}
                    htmlFor={id}
                    className="flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 py-2.5 text-sm has-[[data-state=checked]]:border-primary/40 has-[[data-state=checked]]:bg-primary/5"
                  >
                    <Checkbox
                      id={id}
                      checked={checked}
                      disabled={disabled || save.isLoading || needsReload}
                      onCheckedChange={(state) => toggle(option.id, state === true)}
                    />
                    <span className="min-w-0 break-words">
                      <span className="font-medium">{option.name}</span>
                      {disabled ? <span className="block text-xs text-muted-foreground">{t("unavailable")}</span> : null}
                    </span>
                  </label>
                );
              })}
            </fieldset>
            <p className="text-sm text-muted-foreground">{t("exceptions")}</p>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
