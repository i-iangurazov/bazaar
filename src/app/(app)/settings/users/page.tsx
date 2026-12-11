"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { PageHeader } from "@/components/page-header";
import { PermissionPolicyDialog, UserPermissionDialog } from "@/components/permission-settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ResponsiveDataList } from "@/components/responsive-data-list";
import { RowActions } from "@/components/row-actions";
import { InlineEditableCell, InlineEditTableProvider } from "@/components/table/InlineEditableCell";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Form,
  FormControl,
  Field,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormDescription,
} from "@/components/ui/form";
import { FormActions, FormGrid } from "@/components/form-layout";
import { Modal } from "@/components/ui/modal";
import { useToast } from "@/components/ui/toast";
import {
  ArchiveIcon,
  EditIcon,
  EmptyIcon,
  MoreIcon,
  KeyIcon,
  RestoreIcon,
  StatusDangerIcon,
  StatusSuccessIcon,
  TransferIcon,
} from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { defaultLocale, locales, normalizeLocale } from "@/lib/locales";
import { trpc } from "@/lib/trpc";
import { translateError } from "@/lib/translateError";
import { formatDateTime } from "@/lib/i18nFormat";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { isInlineEditingEnabled } from "@/lib/inlineEdit/featureFlag";
import { inlineEditRegistry, type InlineMutationOperation } from "@/lib/inlineEdit/registry";

const UsersPage = () => {
  const t = useTranslations("users");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const locale = useLocale();
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname() ?? "/settings/users";
  const searchParams = useSearchParams();
  const currentUserId = session?.user?.id;
  const role = session?.user?.role;
  const isAdmin = role === "ADMIN";
  const { toast } = useToast();
  const { confirm, confirmDialog } = useConfirmDialog();
  const trpcUtils = trpc.useUtils();
  const isForbidden = status === "authenticated" && !isAdmin;
  const transferPermission = trpc.users.setTransferPermission.useMutation({
    onSuccess: () => { void usersQuery.refetch(); },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const usersQuery = trpc.users.list.useQuery(undefined, { enabled: isAdmin });
  const storesQuery = trpc.stores.list.useQuery(undefined, {
    enabled: isAdmin,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const inlineEditingEnabled = isInlineEditingEnabled();

  type UserRow = NonNullable<typeof usersQuery.data>[number];

  const [editingUser, setEditingUser] = useState<UserRow | null>(null);
  const [isDialogOpen, setDialogOpen] = useState(false);
  const [resetUser, setResetUser] = useState<UserRow | null>(null);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [permissionUser, setPermissionUser] = useState<UserRow | null>(null);

  const isEditing = Boolean(editingUser);
  const isSelf = editingUser?.id === currentUserId;

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().min(2, t("nameRequired")),
        email: z.string().email(t("emailInvalid")),
        role: z.enum(["ADMIN", "MANAGER", "STAFF", "CASHIER"]),
        preferredLocale: z.enum(locales),
        isActive: z.boolean(),
        storeIds: z.array(z.string()),
        password: isEditing
          ? z.string().optional()
          : z.string().min(8, t("passwordRequired")),
      }),
    [t, isEditing],
  );

  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      email: "",
      role: "STAFF",
      preferredLocale: "ru",
      isActive: true,
      storeIds: [],
      password: "",
    },
  });

  const resetSchema = useMemo(
    () =>
      z
        .object({
          password: z.string().min(8, t("passwordRequired")),
          confirmPassword: z.string().min(8, t("passwordRequired")),
        })
        .refine((values) => values.password === values.confirmPassword, {
          message: t("passwordMismatch"),
          path: ["confirmPassword"],
        }),
    [t],
  );

  const resetForm = useForm<z.input<typeof resetSchema>, unknown, z.output<typeof resetSchema>>({
    resolver: zodResolver(resetSchema),
    defaultValues: {
      password: "",
      confirmPassword: "",
    },
  });

  const inviteSchema = useMemo(
    () =>
      z.object({
        email: z.string().email(t("emailInvalid")),
        role: z.enum(["ADMIN", "MANAGER", "STAFF", "CASHIER"]),
        storeIds: z.array(z.string()),
      }),
    [t],
  );

  const inviteForm = useForm<z.input<typeof inviteSchema>, unknown, z.output<typeof inviteSchema>>({
    resolver: zodResolver(inviteSchema),
    defaultValues: {
      email: "",
      role: "STAFF",
      storeIds: [],
    },
  });

  const createMutation = trpc.users.create.useMutation({
    onSuccess: () => {
      usersQuery.refetch();
      toast({ variant: "success", description: t("createSuccess") });
      form.reset();
      setDialogOpen(false);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const invitesQuery = trpc.invites.list.useQuery(undefined, { enabled: isAdmin });
  const [inviteLink, setInviteLink] = useState<string | null>(null);

  const inviteMutation = trpc.invites.create.useMutation({
    onSuccess: (result) => {
      invitesQuery.refetch();
      inviteForm.reset({ email: "", role: "STAFF", storeIds: [] });
      if (typeof window !== "undefined") {
        setInviteLink(`${window.location.origin}/invite/${result.token}`);
      }
      toast({ variant: "success", description: t("inviteCreated") });
      if (!result.emailSent) {
        toast({ variant: "info", description: t("inviteEmailNotSentUseLink") });
      }
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const handleCopyInvite = async () => {
    if (!inviteLink) {
      return;
    }
    try {
      await navigator.clipboard.writeText(inviteLink);
      toast({ variant: "success", description: t("inviteCopied") });
    } catch {
      toast({ variant: "error", description: t("inviteCopyFailed") });
    }
  };

  const updateMutation = trpc.users.update.useMutation({
    onSuccess: () => {
      usersQuery.refetch();
      toast({ variant: "success", description: t("updateSuccess") });
      form.reset();
      setEditingUser(null);
      setDialogOpen(false);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const setActiveMutation = trpc.users.setActive.useMutation({
    onSuccess: () => {
      usersQuery.refetch();
      toast({ variant: "success", description: t("statusUpdated") });
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });
  const inlineUpdateMutation = trpc.users.update.useMutation();
  const inlineSetActiveMutation = trpc.users.setActive.useMutation();

  const applyUsersListPatch = useCallback(
    (
      userId: string,
      patch: (user: NonNullable<typeof usersQuery.data>[number]) => NonNullable<typeof usersQuery.data>[number],
    ) => {
      trpcUtils.users.list.setData(undefined, (current) => {
        if (!current) {
          return current;
        }
        return current.map((user) => (user.id === userId ? patch(user) : user));
      });
    },
    [trpcUtils.users.list, usersQuery],
  );

  const executeInlineUserMutation = useCallback(
    async (operation: InlineMutationOperation) => {
      const previous = trpcUtils.users.list.getData();
      const rollback = () => {
        trpcUtils.users.list.setData(undefined, previous);
      };

      if (operation.route === "users.update") {
        applyUsersListPatch(operation.input.userId, (user) => ({
          ...user,
          email: operation.input.email,
          name: operation.input.name,
          role: operation.input.role,
          preferredLocale: operation.input.preferredLocale,
        }));
        try {
          await inlineUpdateMutation.mutateAsync(operation.input);
        } catch (error) {
          rollback();
          throw error;
        }
        await trpcUtils.users.list.invalidate();
        return;
      }

      if (operation.route === "users.setActive") {
        applyUsersListPatch(operation.input.userId, (user) => ({
          ...user,
          isActive: operation.input.isActive,
        }));
        try {
          await inlineSetActiveMutation.mutateAsync(operation.input);
        } catch (error) {
          rollback();
          throw error;
        }
        await trpcUtils.users.list.invalidate();
        return;
      }

      throw new Error(`Unsupported inline operation: ${operation.route}`);
    },
    [applyUsersListPatch, inlineSetActiveMutation, inlineUpdateMutation, trpcUtils.users.list],
  );

  const resetPasswordMutation = trpc.users.resetPassword.useMutation({
    onSuccess: () => {
      usersQuery.refetch();
      toast({ variant: "success", description: t("resetSuccess") });
      resetForm.reset();
      setResetUser(null);
    },
    onError: (error) => {
      toast({ variant: "error", description: translateError(tErrors, error) });
    },
  });

  const isSaving =
    createMutation.isLoading || updateMutation.isLoading || setActiveMutation.isLoading;

  const openCreateDialog = useCallback(() => {
    setEditingUser(null);
    form.reset({
      name: "",
      email: "",
      role: "STAFF",
      preferredLocale: "ru",
      isActive: true,
	      password: "",
	      storeIds: [],
	    });
    setDialogOpen(true);
  }, [form]);

  useEffect(() => {
    if (searchParams.get("create") !== "1") {
      return;
    }

    if (isAdmin) {
      openCreateDialog();
    }

    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete("create");
    const nextQuery = nextParams.toString();
    router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname, { scroll: false });
  }, [isAdmin, openCreateDialog, pathname, router, searchParams]);

  const openEditDialog = (user: UserRow) => {
    setEditingUser(user);
    form.reset({
      name: user.name,
      email: user.email,
      role: user.role,
      preferredLocale: normalizeLocale(user.preferredLocale) ?? defaultLocale,
	      isActive: user.isActive,
	      password: "",
	      storeIds: user.storeAccesses.map((access) => access.store.id),
	    });
    setDialogOpen(true);
  };

  const roleLabel = (role: string) => {
    switch (role) {
      case "ADMIN":
        return tCommon("roles.admin");
      case "MANAGER":
        return tCommon("roles.manager");
      case "STAFF":
        return tCommon("roles.staff");
      case "CASHIER":
        return tCommon("roles.cashier");
      default:
        return role;
    }
  };

  const storesById = new Map((storesQuery.data ?? []).map((store) => [store.id, store]));
  const storeAccessText = (roleValue: string, storeIds: string[]) => {
    if (roleValue === "ADMIN") {
      return tCommon("allStores");
    }
    if (!storeIds.length) {
      return t("noStores");
    }
    return storeIds
      .map((storeId) => {
        const store = storesById.get(storeId);
        return store ? `${store.name} (${store.code})` : storeId;
      })
      .join(", ");
  };

  if (isForbidden) {
    return (
      <div>
        <PageHeader title={t("title")} subtitle={t("subtitle")} />
        <p className="mt-4 text-sm text-danger">{tErrors("forbidden")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <Button variant="secondary" className="w-full sm:w-auto" onClick={() => setPermissionsOpen(true)}>
              <KeyIcon className="mr-2 h-4 w-4" aria-hidden />
              {t("rolesAndPermissions")}
            </Button>
            <Button className="w-full sm:w-auto" onClick={openCreateDialog}>
              {t("addUser")}
            </Button>
          </div>
        }
      />

      <div className="space-y-6">
        <div className="bazaar-admin-notice">
          <p className="text-sm font-semibold text-foreground">{t("storeAccessReviewTitle")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("storeAccessReviewHint")}</p>
        </div>
        <Card className="bazaar-admin-surface">
          <CardHeader className="border-b border-border/60 bg-muted/20">
            <CardTitle>{t("title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <ResponsiveDataList
              items={usersQuery.data ?? []}
              getKey={(user) => user.id}
              renderDesktop={(visibleItems) => (
                <div className="bazaar-admin-table-shell">
                  <div className="bazaar-admin-table-scroll">
                  <InlineEditTableProvider>
                  <Table className="min-w-[720px]" data-tour="users-table">
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("name")}</TableHead>
                        <TableHead className="hidden sm:table-cell">{t("email")}</TableHead>
                        <TableHead>{t("role")}</TableHead>
                        <TableHead>{t("locale")}</TableHead>
                        <TableHead>{t("status")}</TableHead>
                        <TableHead>{tCommon("actions")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleItems.map((user) => {
                        const isUpdating =
                          (setActiveMutation.isLoading &&
                            setActiveMutation.variables?.userId === user.id) ||
                          (updateMutation.isLoading && updateMutation.variables?.userId === user.id);
                        const isStatusUpdating =
                          setActiveMutation.isLoading && setActiveMutation.variables?.userId === user.id;
                        return (
                          <TableRow key={user.id}>
                            <TableCell className="font-medium">
                              <InlineEditableCell
                                rowId={user.id}
                                row={user}
                                value={user.name}
                                definition={inlineEditRegistry.users.name}
                                context={{ currentUserId }}
                                role={role}
                                locale={locale}
                                columnLabel={t("name")}
                                tTable={t}
                                tCommon={tCommon}
                                enabled={inlineEditingEnabled}
                                executeMutation={executeInlineUserMutation}
                              />
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground hidden sm:table-cell">
                              <InlineEditableCell
                                rowId={user.id}
                                row={user}
                                value={user.email}
                                definition={inlineEditRegistry.users.email}
                                context={{ currentUserId }}
                                role={role}
                                locale={locale}
                                columnLabel={t("email")}
                                tTable={t}
                                tCommon={tCommon}
                                enabled={inlineEditingEnabled}
                                executeMutation={executeInlineUserMutation}
                              />
                            </TableCell>
                            <TableCell>
                              <InlineEditableCell
                                rowId={user.id}
                                row={user}
                                value={user.role}
                                definition={inlineEditRegistry.users.role}
                                context={{ currentUserId }}
                                role={role}
                                locale={locale}
                                columnLabel={t("role")}
                                tTable={t}
                                tCommon={tCommon}
                                enabled={inlineEditingEnabled}
                                executeMutation={executeInlineUserMutation}
                              />
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              <InlineEditableCell
                                rowId={user.id}
                                row={user}
                                value={user.preferredLocale}
                                definition={inlineEditRegistry.users.preferredLocale}
                                context={{ currentUserId }}
                                role={role}
                                locale={locale}
                                columnLabel={t("locale")}
                                tTable={t}
                                tCommon={tCommon}
                                enabled={inlineEditingEnabled}
                                executeMutation={executeInlineUserMutation}
                              />
                            </TableCell>
                            <TableCell>
                              <InlineEditableCell
                                rowId={user.id}
                                row={user}
                                value={user.isActive}
                                definition={inlineEditRegistry.users.isActive}
                                context={{ currentUserId }}
                                role={role}
                                locale={locale}
                                columnLabel={t("status")}
                                tTable={t}
                                tCommon={tCommon}
                                enabled={inlineEditingEnabled}
                                executeMutation={executeInlineUserMutation}
                              />
                            </TableCell>
                            <TableCell>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <span>
                                    <IconButton
                                      icon={MoreIcon}
                                      label={tCommon("tooltips.moreActions")}
                                      variant="ghost"
                                      disabled={isUpdating}
                                    />
                                  </span>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  <DropdownMenuItem onSelect={() => openEditDialog(user)}>
                                    <span className="flex items-center gap-2">
                                      <EditIcon className="h-4 w-4" aria-hidden />
                                      {t("edit")}
                                    </span>
                                  </DropdownMenuItem>
                                  <DropdownMenuItem disabled={transferPermission.isLoading} onSelect={() => transferPermission.mutate({userId:user.id,enabled:!user.canTransferStock})}>
                                    <TransferIcon className="h-4 w-4" aria-hidden />
                                    {t(user.canTransferStock ? "disableTransfer" : "enableTransfer")}
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    disabled={user.role === "ADMIN" || user.isOrgOwner}
                                    onSelect={() => setPermissionUser(user)}
                                  >
                                    <span className="flex items-center gap-2">
                                      <KeyIcon className="h-4 w-4" aria-hidden />
                                      {t("accessRights")}
                                    </span>
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onSelect={() => setResetUser(user)}>
                                    <span className="flex items-center gap-2">
                                      <RestoreIcon className="h-4 w-4" aria-hidden />
                                      {t("resetPassword")}
                                    </span>
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={async () => {
                                      const nextActive = !user.isActive;
                                      if (
                                        !(await confirm({
                                          description: t(nextActive ? "confirmEnable" : "confirmDisable"),
                                          confirmVariant: "danger",
                                        }))
                                      ) {
                                        return;
                                      }
                                      setActiveMutation.mutate({
                                        userId: user.id,
                                        isActive: nextActive,
                                      });
                                    }}
                                    disabled={user.id === currentUserId || isStatusUpdating}
                                  >
                                    <span className="flex items-center gap-2">
                                      {isStatusUpdating ? <Spinner className="h-3 w-3" /> : null}
                                      {!isStatusUpdating ? (
                                        user.isActive ? (
                                          <ArchiveIcon className="h-4 w-4" aria-hidden />
                                        ) : (
                                          <StatusSuccessIcon className="h-4 w-4" aria-hidden />
                                        )
                                      ) : null}
                                      {isStatusUpdating
                                        ? tCommon("loading")
                                        : user.isActive
                                          ? t("disable")
                                          : t("enable")}
                                    </span>
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                  </InlineEditTableProvider>
                  </div>
                </div>
              )}
              renderMobile={(user) => {
                const isUpdating =
                  (setActiveMutation.isLoading &&
                    setActiveMutation.variables?.userId === user.id) ||
                  (updateMutation.isLoading && updateMutation.variables?.userId === user.id);
                const isStatusUpdating =
                  setActiveMutation.isLoading && setActiveMutation.variables?.userId === user.id;
                const actions = [
                  {
                    key: "edit",
                    label: t("edit"),
                    icon: EditIcon,
                    onSelect: () => openEditDialog(user),
                    disabled: isUpdating,
                  },
                  {
                    key: "transfer",
                    label: t(user.canTransferStock ? "disableTransfer" : "enableTransfer"),
                    icon: TransferIcon,
                    onSelect: () => transferPermission.mutate({ userId: user.id, enabled: !user.canTransferStock }),
                    disabled: isUpdating || transferPermission.isLoading,
                  },
                  {
                    key: "permissions",
                    label: t("accessRights"),
                    icon: KeyIcon,
                    onSelect: () => setPermissionUser(user),
                    disabled: isUpdating || user.role === "ADMIN" || user.isOrgOwner,
                  },
                  {
                    key: "reset",
                    label: t("resetPassword"),
                    icon: RestoreIcon,
                    onSelect: () => setResetUser(user),
                    disabled: isUpdating,
                  },
                  {
                    key: "toggle",
                    label: user.isActive ? t("disable") : t("enable"),
                    icon: user.isActive ? ArchiveIcon : StatusSuccessIcon,
                    onSelect: async () => {
                      const nextActive = !user.isActive;
                      if (
                        !(await confirm({
                          description: t(nextActive ? "confirmEnable" : "confirmDisable"),
                          confirmVariant: "danger",
                        }))
                      ) {
                        return;
                      }
                      setActiveMutation.mutate({ userId: user.id, isActive: nextActive });
                    },
                    disabled: user.id === currentUserId || isStatusUpdating || isUpdating,
                    variant: user.isActive ? "danger" : "secondary",
                  },
                ];

                return (
                  <div className="bazaar-admin-mobile-card">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-sm font-semibold text-foreground">{user.name}</p>
                          <Badge variant={user.isActive ? "success" : "danger"}>
                            {user.isActive ? (
                              <StatusSuccessIcon className="h-3 w-3" aria-hidden />
                            ) : (
                              <StatusDangerIcon className="h-3 w-3" aria-hidden />
                            )}
                            {user.isActive ? t("active") : t("inactive")}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">{user.email}</p>
                        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                          <span>
                            {t("role")}:{" "}
                            <span className="text-foreground">{roleLabel(user.role)}</span>
                          </span>
                          <span>
                            {t("locale")}:{" "}
                            <span className="text-foreground">
                              {tCommon(`locales.${user.preferredLocale}`)}
                            </span>
                          </span>
                        </div>
                      </div>
                      <RowActions
                        actions={actions}
                        maxInline={2}
                        moreLabel={tCommon("tooltips.moreActions")}
                      />
                    </div>
                  </div>
                );
              }}
            />
            {usersQuery.isLoading ? (
              <div className="bazaar-admin-empty mt-4 min-h-[9rem] gap-2">
              <Spinner className="h-4 w-4" />
              {tCommon("loading")}
            </div>
            ) : !usersQuery.error && !usersQuery.data?.length ? (
              <div className="bazaar-admin-empty">
                <div className="flex items-center gap-2">
                  <EmptyIcon className="h-4 w-4" aria-hidden />
                  {t("noUsers")}
                </div>
              </div>
            ) : null}
            {usersQuery.error ? (
              <div role="alert" className="bazaar-admin-error flex flex-wrap items-center gap-2">
                <span>{translateError(tErrors, usersQuery.error)}</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => usersQuery.refetch()}
                >
                  {tErrors("tryAgain")}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card className="bazaar-admin-surface">
          <CardHeader className="border-b border-border/60 bg-muted/20">
            <CardTitle>{t("inviteTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <Form {...inviteForm}>
              <form
                className="space-y-4"
                onSubmit={inviteForm.handleSubmit((values) =>
                  inviteMutation.mutate({
                    ...values,
                    storeIds: values.role === "ADMIN" ? [] : values.storeIds,
                    locale: normalizeLocale(locale) ?? defaultLocale,
                  }),
                )}
              >
                <FormGrid>
                  <FormField
                    control={inviteForm.control}
                    name="email"
                    render={({ field }) => (
                      <Field label={t("inviteEmail")}>
                        <FormControl>
                          <Input {...field} type="email" placeholder={t("emailPlaceholder")} />
                        </FormControl>
                      </Field>
                    )}
                  />
                  <FormField
                    control={inviteForm.control}
                    name="role"
                    render={({ field }) => (
                      <Field label={t("inviteRole")}>
                        <Select value={field.value} onValueChange={field.onChange}>
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder={t("rolePlaceholder")} />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="ADMIN">{tCommon("roles.admin")}</SelectItem>
                            <SelectItem value="MANAGER">{tCommon("roles.manager")}</SelectItem>
                            <SelectItem value="CASHIER">{tCommon("roles.cashier")}</SelectItem>
                            <SelectItem value="STAFF">{tCommon("roles.staff")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>
                    )}
                  />
                </FormGrid>
                <FormField
                  control={inviteForm.control}
                  name="storeIds"
                  render={({ field }) => {
                    const selectedRole = inviteForm.watch("role");
                    const usesStoreAssignments = selectedRole !== "ADMIN";
                    return (
                      <FormItem>
                        <div className="bazaar-admin-modal-card">
                          <div className="mb-3">
                            <FormLabel>{t("storeAccess")}</FormLabel>
                            <FormDescription>
                              {usesStoreAssignments ? t("storeAccessHint") : t("allStoresByRole")}
                            </FormDescription>
                          </div>
                          {!usesStoreAssignments ? null : storesQuery.isLoading ? (
                            <div className="flex items-center gap-2 text-sm text-muted-foreground">
                              <Spinner className="h-4 w-4" />
                              {tCommon("loading")}
                            </div>
                          ) : storesQuery.data?.length ? (
                            <div className="grid gap-2 sm:grid-cols-2">
                              {storesQuery.data.map((store) => {
                                const checked = field.value.includes(store.id);
                                return (
                                  <label
                                    key={store.id}
                                    className="bazaar-admin-info-tile flex items-center gap-2 px-3 py-2 text-sm"
                                  >
                                    <input
                                      type="checkbox"
                                      className="h-4 w-4"
                                      checked={checked}
                                      onChange={(event) => {
                                        field.onChange(
                                          event.target.checked
                                            ? [...field.value, store.id]
                                            : field.value.filter((id) => id !== store.id),
                                        );
                                      }}
                                    />
                                    <span className="min-w-0 truncate">
                                      {store.name} ({store.code})
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="text-sm text-muted-foreground">{t("noStores")}</p>
                          )}
                        </div>
                        <FormMessage />
                      </FormItem>
                    );
                  }}
                />
                <FormActions>
                  <Button
                    type="submit"
                    disabled={inviteMutation.isLoading}
                    data-tour="users-invite"
                  >
                    {inviteMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
                    {inviteMutation.isLoading ? tCommon("loading") : t("inviteSend")}
                  </Button>
                </FormActions>
              </form>
            </Form>

            {inviteLink ? (
              <div className="bazaar-admin-notice flex flex-col gap-2">
                <span className="font-medium text-foreground">{t("inviteLinkReady")}</span>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <code className="break-all rounded-md bg-card px-2 py-1">{inviteLink}</code>
                  <Button type="button" variant="secondary" onClick={handleCopyInvite}>
                    {t("inviteCopy")}
                  </Button>
                </div>
              </div>
            ) : null}

            <ResponsiveDataList
              items={invitesQuery.data ?? []}
              getKey={(invite) => invite.id}
              renderDesktop={(visibleItems) => (
                <div className="bazaar-admin-table-shell">
                  <div className="bazaar-admin-table-scroll">
                  <Table className="min-w-[640px]">
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("inviteEmail")}</TableHead>
                        <TableHead>{t("inviteRole")}</TableHead>
                        <TableHead>{t("storeAccess")}</TableHead>
                        <TableHead>{t("inviteStatus")}</TableHead>
                        <TableHead>{t("inviteExpires")}</TableHead>
                        <TableHead>{t("inviteCreatedBy")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleItems.map((invite) => {
                        const isExpired = invite.expiresAt < new Date();
                        const status = invite.acceptedAt
                          ? t("inviteAccepted")
                          : isExpired
                            ? t("inviteExpired")
                            : t("invitePending");
                        return (
                          <TableRow key={invite.id}>
                            <TableCell className="font-medium">{invite.email}</TableCell>
                            <TableCell>{roleLabel(invite.role)}</TableCell>
                            <TableCell className="max-w-[240px] truncate text-xs text-muted-foreground">
                              {storeAccessText(invite.role, invite.storeIds)}
                            </TableCell>
                            <TableCell>{status}</TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {formatDateTime(invite.expiresAt, locale)}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {invite.createdBy?.name ??
                                invite.createdBy?.email ??
                                tCommon("notAvailable")}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                  </div>
                </div>
              )}
              renderMobile={(invite) => {
                const isExpired = invite.expiresAt < new Date();
                const status = invite.acceptedAt
                  ? t("inviteAccepted")
                  : isExpired
                    ? t("inviteExpired")
                    : t("invitePending");

                return (
                  <div className="bazaar-admin-mobile-card">
                    <div className="space-y-2">
                      <p className="truncate text-sm font-semibold text-foreground">{invite.email}</p>
                      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                        <span>
                          {t("inviteRole")}:{" "}
                          <span className="text-foreground">{roleLabel(invite.role)}</span>
                        </span>
                        <span>
                          {t("storeAccess")}:{" "}
                          <span className="text-foreground">
                            {storeAccessText(invite.role, invite.storeIds)}
                          </span>
                        </span>
                        <span>
                          {t("inviteStatus")}: <span className="text-foreground">{status}</span>
                        </span>
                        <span>
                          {t("inviteExpires")}:{" "}
                          <span className="text-foreground">
                            {formatDateTime(invite.expiresAt, locale)}
                          </span>
                        </span>
                        <span>
                          {t("inviteCreatedBy")}:{" "}
                          <span className="text-foreground">
                            {invite.createdBy?.name ??
                              invite.createdBy?.email ??
                              tCommon("notAvailable")}
                          </span>
                        </span>
                      </div>
                    </div>
                  </div>
                );
              }}
            />
            {invitesQuery.isLoading ? (
              <div className="bazaar-admin-empty mt-4 min-h-[9rem] gap-2">
              <Spinner className="h-4 w-4" />
              {tCommon("loading")}
            </div>
            ) : !invitesQuery.error && !invitesQuery.data?.length ? (
              <p className="bazaar-admin-empty">{t("inviteEmpty")}</p>
            ) : null}
            {invitesQuery.error ? (
              <div role="alert" className="bazaar-admin-error flex flex-wrap items-center gap-2">
                <span>{translateError(tErrors, invitesQuery.error)}</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => invitesQuery.refetch()}
                >
                  {tErrors("tryAgain")}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <Modal
        open={isDialogOpen}
        onOpenChange={setDialogOpen}
        title={isEditing ? t("editUser") : t("addUser")}
        subtitle={isEditing ? editingUser?.email : t("addUserSubtitle")}
      >
        <Form {...form}>
          <form
            className="flex flex-col gap-3 sm:gap-4"
            onSubmit={form.handleSubmit(async (values) => {
              if (isEditing && editingUser) {
                try {
	                  await updateMutation.mutateAsync({
	                    userId: editingUser.id,
	                    name: values.name,
	                    email: values.email,
	                    role: values.role,
	                    preferredLocale: values.preferredLocale,
	                    storeIds: values.storeIds,
	                  });
                  if (values.isActive !== editingUser.isActive) {
                    await setActiveMutation.mutateAsync({
                      userId: editingUser.id,
                      isActive: values.isActive,
                    });
                  }
                } catch {
                  // Errors are handled by mutation onError toasts.
                }
                return;
              }

              try {
                const created = await createMutation.mutateAsync({
                  name: values.name,
                  email: values.email,
	                  role: values.role,
	                  preferredLocale: values.preferredLocale,
	                  password: values.password ?? "",
	                  storeIds: values.storeIds,
	                });
                if (!values.isActive) {
                  await setActiveMutation.mutateAsync({
                    userId: created.id,
                    isActive: false,
                  });
                }
              } catch {
                // Errors are handled by mutation onError toasts.
              }
            })}
          >
            <FormGrid>
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("name")}</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder={t("namePlaceholder")} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("email")}</FormLabel>
                    <FormControl>
                      <Input {...field} type="email" placeholder={t("emailPlaceholder")} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </FormGrid>
            <FormGrid>
              <FormField
                control={form.control}
                name="role"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("role")}</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder={t("rolePlaceholder")} />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="ADMIN">{tCommon("roles.admin")}</SelectItem>
                        <SelectItem value="MANAGER">{tCommon("roles.manager")}</SelectItem>
                        <SelectItem value="CASHIER">{tCommon("roles.cashier")}</SelectItem>
                        <SelectItem value="STAFF">{tCommon("roles.staff")}</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormDescription>{t("roleHint")}</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="preferredLocale"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("locale")}</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder={t("localePlaceholder")} />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {locales.map((availableLocale) => (
                          <SelectItem key={availableLocale} value={availableLocale}>
                            {tCommon(`locales.${availableLocale}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormDescription>{t("localeHint")}</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </FormGrid>
	            <FormField
	              control={form.control}
	              name="storeIds"
	              render={({ field }) => {
	                const selectedRole = form.watch("role");
	                const usesStoreAssignments = selectedRole !== "ADMIN";
	                return (
	                  <FormItem>
	                    <div className="border border-border p-3">
	                      <div className="mb-3">
	                        <FormLabel>{t("storeAccess")}</FormLabel>
	                        <FormDescription>
	                          {usesStoreAssignments ? t("storeAccessHint") : t("allStoresByRole")}
	                        </FormDescription>
	                      </div>
	                      {!usesStoreAssignments ? null : storesQuery.isLoading ? (
	                        <div className="flex items-center gap-2 text-sm text-muted-foreground">
	                          <Spinner className="h-4 w-4" />
	                          {tCommon("loading")}
	                        </div>
	                      ) : storesQuery.data?.length ? (
	                        <div className="grid gap-2 sm:grid-cols-2">
	                          {storesQuery.data.map((store) => {
	                            const checked = field.value.includes(store.id);
	                            return (
	                              <label
	                                key={store.id}
	                                className="flex items-center gap-2 border border-border bg-card px-3 py-2 text-sm"
	                              >
	                                <input
	                                  type="checkbox"
	                                  className="h-4 w-4"
	                                  checked={checked}
	                                  onChange={(event) => {
	                                    field.onChange(
	                                      event.target.checked
	                                        ? [...field.value, store.id]
	                                        : field.value.filter((id) => id !== store.id),
	                                    );
	                                  }}
	                                />
	                                <span className="min-w-0 truncate">
	                                  {store.name} ({store.code})
	                                </span>
	                              </label>
	                            );
	                          })}
	                        </div>
	                      ) : (
	                        <p className="text-sm text-muted-foreground">{t("noStores")}</p>
	                      )}
	                    </div>
	                    <FormMessage />
	                  </FormItem>
	                );
	              }}
	            />
	            <FormField
	              control={form.control}
	              name="isActive"
              render={({ field }) => (
                <FormItem>
                  <div className="bazaar-admin-info-tile flex items-center justify-between gap-4">
                    <div className="space-y-1">
                      <FormLabel>{t("status")}</FormLabel>
                      <FormDescription>{t("statusHint")}</FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        disabled={Boolean(isSelf)}
                      />
                    </FormControl>
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
            {!isEditing ? (
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("password")}</FormLabel>
                    <FormControl>
                      <PasswordInput
                        {...field}
                        placeholder={t("passwordPlaceholder")}
                        showLabel={tCommon("showPassword")}
                        hideLabel={tCommon("hidePassword")}
                      />
                    </FormControl>
                    <FormDescription>{t("passwordHint")}</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ) : null}
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setDialogOpen(false)}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={isSaving}>
                {isSaving ? <Spinner className="h-4 w-4" /> : null}
                {isSaving
                  ? tCommon("loading")
                  : isEditing
                    ? t("save")
                    : t("create")}
              </Button>
            </FormActions>
          </form>
        </Form>
      </Modal>

      <Modal
        open={Boolean(resetUser)}
        onOpenChange={(open) => {
          if (!open) {
            setResetUser(null);
          }
        }}
        title={t("resetPassword")}
        subtitle={resetUser?.email}
      >
        <Form {...resetForm}>
          <form
            className="flex flex-col gap-3 sm:gap-4"
            onSubmit={resetForm.handleSubmit((values) => {
              if (!resetUser) {
                return;
              }
              resetPasswordMutation.mutate({
                userId: resetUser.id,
                password: values.password,
              });
            })}
          >
            <FormGrid>
              <FormField
                control={resetForm.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("password")}</FormLabel>
                    <FormControl>
                      <PasswordInput
                        {...field}
                        placeholder={t("passwordPlaceholder")}
                        showLabel={tCommon("showPassword")}
                        hideLabel={tCommon("hidePassword")}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={resetForm.control}
                name="confirmPassword"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("confirmPassword")}</FormLabel>
                    <FormControl>
                      <PasswordInput
                        {...field}
                        placeholder={t("passwordPlaceholder")}
                        showLabel={tCommon("showPassword")}
                        hideLabel={tCommon("hidePassword")}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </FormGrid>
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setResetUser(null)}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={resetPasswordMutation.isLoading}>
                {resetPasswordMutation.isLoading ? <Spinner className="h-4 w-4" /> : null}
                {resetPasswordMutation.isLoading ? tCommon("loading") : t("resetPassword")}
              </Button>
            </FormActions>
          </form>
        </Form>
      </Modal>

      <PermissionPolicyDialog
        open={permissionsOpen}
        onOpenChange={setPermissionsOpen}
        onSaved={() => {
          void usersQuery.refetch();
          router.refresh();
        }}
      />
      <UserPermissionDialog
        userId={permissionUser?.id ?? null}
        open={Boolean(permissionUser)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPermissionUser(null);
        }}
        onSaved={() => {
          void usersQuery.refetch();
          router.refresh();
        }}
      />
      {confirmDialog}
    </div>
  );
};

export default UsersPage;
