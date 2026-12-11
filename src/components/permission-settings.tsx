"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { permissionGroups } from "@/lib/permissionUi";
import { delegablePermissions, permissionDependsOn, type DelegablePermission } from "@/lib/roleAccess";
import { translateError } from "@/lib/translateError";
import { trpc } from "@/lib/trpc";

type EditableRole = "MANAGER" | "STAFF" | "CASHIER";

const editableRoles: EditableRole[] = ["MANAGER", "STAFF", "CASHIER"];

type RoleDraft = Partial<Record<DelegablePermission, boolean | null>>;

const PermissionPolicyDialogContent = ({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) => {
  const t = useTranslations("permissions");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const { toast } = useToast();
  const { confirm, confirmDialog } = useConfirmDialog();
  const policyQuery = trpc.permissions.policy.useQuery(undefined, { enabled: open });
  const updateMutation = trpc.permissions.updateRolePermissions.useMutation();
  const resetMutation = trpc.permissions.resetRolePermissions.useMutation();
  const [role, setRole] = useState<EditableRole>("MANAGER");
  const [draft, setDraft] = useState<RoleDraft>({});
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!open) return;
    setDraft({});
    setSearch("");
    setRole("MANAGER");
    void policyQuery.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const rolePolicy = policyQuery.data?.roles[role];
  const revision = policyQuery.data?.revision ?? 0;

  const preview = useMemo(() => {
    if (!rolePolicy) return {} as Record<DelegablePermission, boolean>;
    const overrides = new Map<DelegablePermission, boolean>(
      Object.entries(rolePolicy.overrides) as Array<[DelegablePermission, boolean]>,
    );
    for (const permission of delegablePermissions) {
      if (!Object.prototype.hasOwnProperty.call(draft, permission)) continue;
      const value = draft[permission];
      if (value === undefined) continue;
      if (value === null) overrides.delete(permission);
      else overrides.set(permission, value);
    }
    const result = { ...rolePolicy.defaults };
    for (const [permission, value] of overrides) result[permission] = value;
    for (const permission of delegablePermissions) {
      if (!result[permission]) continue;
      if (
        permissionDependsOn(permission).some(
          (dependency) => !result[dependency as DelegablePermission],
        )
      ) {
        result[permission] = false;
      }
    }
    // Completion follows an existing lifecycle deny only while completion is
    // inherited. An explicit allow is a separate grant.
    if (
      result.completeCustomerOrder &&
      !result.manageSalesOrderLifecycle &&
      !overrides.has("completeCustomerOrder")
    ) {
      result.completeCustomerOrder = false;
    }
    return result;
  }, [draft, rolePolicy]);

  const changed = useMemo(() => {
    if (!rolePolicy) return [] as Array<{ permission: DelegablePermission; allowed: boolean | null }>;
    return delegablePermissions
      .filter((permission) => {
        if (!Object.prototype.hasOwnProperty.call(draft, permission)) return false;
        const previous = rolePolicy.overrides[permission] ?? null;
        return draft[permission] !== previous;
      })
      .map((permission) => ({ permission, allowed: draft[permission] ?? null }));
  }, [draft, rolePolicy]);

  const isSaving = updateMutation.isLoading || resetMutation.isLoading;
  const label = (permission: DelegablePermission) => t(`items.${permission}.label`);
  const description = (permission: DelegablePermission) =>
    t(`items.${permission}.description`);
  const filteredGroups = permissionGroups
    .map((group) => ({
      ...group,
      permissions: group.permissions.filter((permission) => {
        const query = search.trim().toLowerCase();
        if (!query) return true;
        return `${permission} ${label(permission)} ${description(permission)}`
          .toLowerCase()
          .includes(query);
      }),
    }))
    .filter((group) => group.permissions.length > 0);

  const save = async () => {
    if (!changed.length || !rolePolicy) return;
    const count = rolePolicy.employeeCount;
    if (
      !(await confirm({
        description: t("confirmRole", {
          role: t(`roles.${role}`),
          count,
        }),
      }))
    )
      return;
    try {
      const result = await updateMutation.mutateAsync({
        role,
        changes: changed,
        expectedRevision: revision,
      });
      setDraft({});
      toast({ variant: "success", description: t("saved", { count }) });
      await policyQuery.refetch();
      onSaved();
      if (result.revision !== revision) setDraft({});
    } catch (error) {
      toast({ variant: "error", description: translateError(tErrors, error as Parameters<typeof translateError>[1]) });
      if ((error as { message?: string }).message === "permissionPolicyStale") {
        await policyQuery.refetch();
      }
    }
  };

  const reset = async () => {
    if (
      !(await confirm({
        description: t("confirmResetRole", { role: t(`roles.${role}`) }),
        confirmVariant: "danger",
      }))
    )
      return;
    try {
      await resetMutation.mutateAsync({ role, expectedRevision: revision });
      setDraft({});
      toast({ variant: "success", description: t("resetSaved") });
      await policyQuery.refetch();
      onSaved();
    } catch (error) {
      toast({ variant: "error", description: translateError(tErrors, error as Parameters<typeof translateError>[1]) });
      if ((error as { message?: string }).message === "permissionPolicyStale") {
        await policyQuery.refetch();
      }
    }
  };

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={t("title")}
        subtitle={t("subtitle")}
        className="max-w-3xl"
        footer={
          <ModalFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              disabled={isSaving || !Object.keys(rolePolicy?.overrides ?? {}).length}
              onClick={() => void reset()}
            >
              {t("resetRole")}
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={isSaving}>
                {tCommon("close")}
              </Button>
              <Button type="button" onClick={() => void save()} disabled={isSaving || !changed.length}>
                {isSaving ? <Spinner className="mr-2 h-4 w-4" /> : null}
                {t("save")}
              </Button>
            </div>
          </ModalFooter>
        }
      >
        {policyQuery.isLoading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Spinner className="h-4 w-4" /> {tCommon("loading")}
          </div>
        ) : policyQuery.error ? (
          <div role="alert" className="space-y-3 text-sm">
            <p className="text-danger">{translateError(tErrors, policyQuery.error)}</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => void policyQuery.refetch()}>
              {tErrors("tryAgain")}
            </Button>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="rounded-lg border border-border bg-muted/20 p-3 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">{t("adminNoteTitle")}</p>
              <p className="mt-1">{t("adminNote")}</p>
            </div>

            <div className="flex flex-wrap gap-2" role="tablist" aria-label={t("roleTabs")}>
              {editableRoles.map((value) => {
                const info = policyQuery.data?.roles[value];
                return (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant={role === value ? "default" : "secondary"}
                    onClick={() => {
                      setRole(value);
                      setDraft({});
                    }}
                    role="tab"
                    aria-selected={role === value}
                  >
                    {t(`roles.${value}`)}
                    <Badge variant="muted" className="ml-2">
                      {info?.employeeCount ?? 0}
                    </Badge>
                  </Button>
                );
              })}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("searchPlaceholder")}
                aria-label={t("searchPlaceholder")}
                className="sm:max-w-xs"
              />
              <p className="text-sm text-muted-foreground">
                {changed.length ? t("unsavedChanges", { count: changed.length }) : t("allSaved")}
              </p>
            </div>

            <div className="space-y-5">
              {filteredGroups.map((group) => (
                <section key={group.key} className="space-y-2">
                  <h3 className="text-sm font-semibold text-foreground">{t(`groups.${group.key}`)}</h3>
                  <div className="divide-y divide-border rounded-lg border border-border">
                    {group.permissions.map((permission) => {
                      const savedOverride = rolePolicy?.overrides[permission];
                      const hasDraft = Object.prototype.hasOwnProperty.call(draft, permission);
                      const draftValue = hasDraft ? draft[permission] : undefined;
                      const value = preview[permission] ?? false;
                      const overridden = hasDraft
                        ? draftValue !== (savedOverride ?? null)
                        : savedOverride !== undefined;
                      const source = hasDraft
                        ? draftValue === null
                          ? t("inherit")
                          : t("explicit")
                        : savedOverride !== undefined
                          ? t("custom")
                          : t("default");
                      const showInheritAction =
                        (savedOverride !== undefined || (hasDraft && draftValue !== null)) &&
                        !(hasDraft && draftValue === null);
                      return (
                        <div key={permission} className="flex items-start justify-between gap-4 p-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-medium text-foreground">{label(permission)}</p>
                              {permission === "viewProfitMetrics" ? (
                                <Badge variant="muted">{t("dependsOnCost")}</Badge>
                              ) : null}
                              {overridden ? <Badge variant="warning">{t("custom")}</Badge> : null}
                            </div>
                            <p className="mt-1 text-xs leading-5 text-muted-foreground">
                              {description(permission)}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-col items-end gap-1">
                            <Switch
                              checked={value}
                              disabled={isSaving}
                              onCheckedChange={(checked) =>
                                setDraft((current) => ({
                                  ...current,
                                  [permission]: checked,
                                }))
                              }
                              aria-label={label(permission)}
                            />
                            <span className="text-[11px] text-muted-foreground">{source}</span>
                            {showInheritAction ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-6 px-1 text-[11px]"
                                aria-label={`${t("inherit")}: ${label(permission)}`}
                                disabled={isSaving}
                                onClick={() =>
                                  setDraft((current) => ({
                                    ...current,
                                    [permission]: null,
                                  }))
                                }
                              >
                                {t("inherit")}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
              {!filteredGroups.length ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{t("noResults")}</p>
              ) : null}
            </div>
          </div>
        )}
      </Modal>
      {confirmDialog}
    </>
  );
};

type UserDraft = Partial<Record<DelegablePermission, boolean | null>>;

const UserPermissionDialogContent = ({
  userId,
  open,
  onOpenChange,
  onSaved,
}: {
  userId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) => {
  const t = useTranslations("permissions");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const { toast } = useToast();
  const { confirm, confirmDialog } = useConfirmDialog();
  const userQuery = trpc.permissions.user.useQuery(
    { userId },
    { enabled: open },
  );
  const policyQuery = trpc.permissions.policy.useQuery(undefined, { enabled: open });
  const updateMutation = trpc.permissions.updateUserPermissions.useMutation();
  const resetMutation = trpc.permissions.resetUserPermissions.useMutation();
  const [draft, setDraft] = useState<UserDraft>({});
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!open) return;
    setDraft({});
    setSearch("");
    void userQuery.refetch();
    void policyQuery.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, userId]);

  const savedOverrides = useMemo(
    () => userQuery.data?.overrides ?? {},
    [userQuery.data?.overrides],
  );
  const revision = userQuery.data?.revision ?? 0;
  const role = userQuery.data?.role;
  const rolePolicy = role && role !== "ADMIN" ? policyQuery.data?.roles[role] : undefined;
  const changed = useMemo(
    () =>
      delegablePermissions
        .filter((permission) => {
          if (!Object.prototype.hasOwnProperty.call(draft, permission)) return false;
          return draft[permission] !== (savedOverrides[permission] ?? null);
        })
        .map((permission) => ({ permission, allowed: draft[permission] ?? null })),
    [draft, savedOverrides],
  );
  const isSaving = updateMutation.isLoading || resetMutation.isLoading;
  const label = (permission: DelegablePermission) => t(`items.${permission}.label`);
  const filteredGroups = permissionGroups
    .map((group) => ({
      ...group,
      permissions: group.permissions.filter((permission) => {
        const query = search.trim().toLowerCase();
        if (!query) return true;
        return `${permission} ${label(permission)}`.toLowerCase().includes(query);
      }),
    }))
    .filter((group) => group.permissions.length > 0);

  const save = async () => {
    if (!changed.length) return;
    if (!(await confirm({ description: t("confirmUser", { count: changed.length }) }))) return;
    try {
      await updateMutation.mutateAsync({ userId, changes: changed, expectedRevision: revision });
      setDraft({});
      toast({ variant: "success", description: t("savedUser") });
      await userQuery.refetch();
      onSaved();
    } catch (error) {
      toast({ variant: "error", description: translateError(tErrors, error as Parameters<typeof translateError>[1]) });
      if ((error as { message?: string }).message === "permissionPolicyStale") {
        await userQuery.refetch();
      }
    }
  };

  const reset = async () => {
    if (
      !(await confirm({
        description: t("confirmResetUser"),
        confirmVariant: "danger",
      }))
    )
      return;
    try {
      await resetMutation.mutateAsync({ userId, expectedRevision: revision });
      setDraft({});
      toast({ variant: "success", description: t("resetSaved") });
      await userQuery.refetch();
      onSaved();
    } catch (error) {
      toast({ variant: "error", description: translateError(tErrors, error as Parameters<typeof translateError>[1]) });
    }
  };

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={t("userTitle")}
        subtitle={userQuery.data ? userQuery.data.user.email : t("userSubtitle")}
        className="max-w-3xl"
        footer={
          <ModalFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              disabled={isSaving || !Object.keys(savedOverrides).length || !userQuery.data?.editable}
              onClick={() => void reset()}
            >
              {t("resetUser")}
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={isSaving}>
                {tCommon("close")}
              </Button>
              <Button
                type="button"
                onClick={() => void save()}
                disabled={isSaving || !changed.length || !userQuery.data?.editable}
              >
                {isSaving ? <Spinner className="mr-2 h-4 w-4" /> : null}
                {t("save")}
              </Button>
            </div>
          </ModalFooter>
        }
      >
        {userQuery.isLoading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Spinner className="h-4 w-4" /> {tCommon("loading")}
          </div>
        ) : userQuery.error ? (
          <div role="alert" className="space-y-3 text-sm">
            <p className="text-danger">{translateError(tErrors, userQuery.error)}</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => void userQuery.refetch()}>
              {tErrors("tryAgain")}
            </Button>
          </div>
        ) : userQuery.data ? (
          <div className="space-y-5">
            {!userQuery.data.editable ? (
              <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-foreground">
                {t("userImmutable")}
              </div>
            ) : null}
            <div className="rounded-lg border border-border bg-muted/20 p-3 text-sm text-muted-foreground">
              <p>
                {t("role")}: <span className="font-medium text-foreground">{t(`roles.${userQuery.data.role}`)}</span>
              </p>
              <p className="mt-1">{t("userHint")}</p>
            </div>
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchPlaceholder")}
              className="sm:max-w-xs"
            />
            <div className="space-y-5">
              {filteredGroups.map((group) => (
                <section key={group.key} className="space-y-2">
                  <h3 className="text-sm font-semibold text-foreground">{t(`groups.${group.key}`)}</h3>
                  <div className="divide-y divide-border rounded-lg border border-border">
                    {group.permissions.map((permission) => {
                      const current = draft[permission] !== undefined
                        ? draft[permission]
                        : savedOverrides[permission] ?? null;
                      const effective = userQuery.data.effective.includes(permission);
                      const source = userQuery.data.sources[permission] ?? "DEFAULT";
                      const defaultAllowed = rolePolicy?.defaults[permission] ?? false;
                      return (
                        <div key={permission} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-foreground">{label(permission)}</p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {t("effective")}: {effective ? t("allow") : t("deny")}
                              {" · "}
                              {t(`source.${source}`)}
                              {" · "}
                              {t("default")}: {defaultAllowed ? t("allow") : t("deny")}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            {current !== null ? (
                              <Badge variant={current ? "success" : "danger"}>
                                {current ? t("allow") : t("deny")}
                              </Badge>
                            ) : null}
                            <Select
                              value={current === null ? "inherit" : current ? "allow" : "deny"}
                              disabled={isSaving || !userQuery.data?.editable}
                              onValueChange={(value) =>
                                setDraft((previous) => ({
                                  ...previous,
                                  [permission]:
                                    value === "inherit" ? null : value === "allow",
                                }))
                              }
                            >
                              <SelectTrigger className="w-[9.5rem]" aria-label={label(permission)}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="inherit">{t("inherit")}</SelectItem>
                                <SelectItem value="allow">{t("allow")}</SelectItem>
                                <SelectItem value="deny">{t("deny")}</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          </div>
        ) : null}
      </Modal>
      {confirmDialog}
    </>
  );
};


export const PermissionPolicyDialog = (props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) => (props.open ? <PermissionPolicyDialogContent {...props} /> : null);

export const UserPermissionDialog = (props: {
  userId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) =>
  props.open && props.userId ? (
    <UserPermissionDialogContent {...props} userId={props.userId} />
  ) : null;
