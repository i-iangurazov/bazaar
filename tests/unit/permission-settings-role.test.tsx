// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { delegablePermissions, type DelegablePermission } from "@/lib/roleAccess";

const state = vi.hoisted(() => ({
  policy: null as unknown,
  mutateAsync: vi.fn(),
  resetAsync: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/ui/use-confirm-dialog", () => ({
  useConfirmDialog: () => ({ confirm: async () => true, confirmDialog: null }),
}));
vi.mock("@/components/ui/modal", () => ({
  Modal: ({
    open,
    children,
    footer,
  }: {
    open: boolean;
    children: React.ReactNode;
    footer?: React.ReactNode;
  }) =>
    open ? (
      <div>
        {children}
        {footer}
      </div>
    ) : null,
  ModalFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    checked,
    onCheckedChange,
    "aria-label": ariaLabel,
  }: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    "aria-label": string;
  }) => (
    <button
      type="button"
      role="switch"
      aria-label={ariaLabel}
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
    />
  ),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    permissions: {
      policy: {
        useQuery: () => ({
          data: state.policy,
          isLoading: false,
          error: null,
          refetch: state.refetch,
        }),
      },
      updateRolePermissions: {
        useMutation: () => ({ mutateAsync: state.mutateAsync, isLoading: false }),
      },
      resetRolePermissions: {
        useMutation: () => ({ mutateAsync: state.resetAsync, isLoading: false }),
      },
    },
  },
}));

import { PermissionPolicyDialog } from "@/components/permission-settings";

const defaults = Object.fromEntries(
  delegablePermissions.map((permission) => [permission, false]),
) as Record<DelegablePermission, boolean>;
defaults.manageSalesOrderLifecycle = true;
defaults.completeCustomerOrder = true;
defaults.viewProductCost = true;
defaults.manageProducts = true;

const role = (overrides: Partial<Record<DelegablePermission, boolean>> = {}) => {
  const effective = { ...defaults, ...overrides };
  if (!effective.manageSalesOrderLifecycle && overrides.completeCustomerOrder === undefined) {
    effective.completeCustomerOrder = false;
  }
  return { defaults, overrides, effective, employeeCount: 1 };
};

const policy = (managerOverrides: Partial<Record<DelegablePermission, boolean>> = {}) => ({
  revision: 7,
  roles: {
    MANAGER: role(managerOverrides),
    STAFF: role(),
    CASHIER: role(),
  },
});

const switchFor = () =>
  screen.getByRole("switch", {
    name: "permissions.items.completeCustomerOrder.label",
  });

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  state.mutateAsync.mockResolvedValue({ revision: 8 });
  state.resetAsync.mockResolvedValue({ revision: 8 });
  state.policy = policy({ manageSalesOrderLifecycle: false });
});

describe("role permission editor explicit completion grant", () => {
  it("shows the effective denied value, saves an explicit allow, and reopens with it", async () => {
    const first = render(<PermissionPolicyDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} />);
    expect(switchFor().getAttribute("aria-checked")).toBe("false");

    fireEvent.click(switchFor());
    expect(switchFor().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "permissions.save" }));

    await waitFor(() => {
      expect(state.mutateAsync).toHaveBeenCalledWith({
        role: "MANAGER",
        changes: [{ permission: "completeCustomerOrder", allowed: true }],
        expectedRevision: 7,
      });
    });
    first.unmount();

    state.policy = policy({
      manageSalesOrderLifecycle: false,
      completeCustomerOrder: true,
    });
    render(<PermissionPolicyDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} />);
    expect(switchFor().getAttribute("aria-checked")).toBe("true");
  });

  it("keeps an inherited null away from the saved override until it is reset", async () => {
    state.policy = policy({
      manageSalesOrderLifecycle: false,
      completeCustomerOrder: true,
    });
    const first = render(<PermissionPolicyDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} />);
    expect(switchFor().getAttribute("aria-checked")).toBe("true");

    fireEvent.click(
      screen.getByRole("button", {
        name: "permissions.inherit: permissions.items.completeCustomerOrder.label",
      }),
    );
    expect(switchFor().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "permissions.save" }));

    await waitFor(() => {
      expect(state.mutateAsync).toHaveBeenCalledWith({
        role: "MANAGER",
        changes: [{ permission: "completeCustomerOrder", allowed: null }],
        expectedRevision: 7,
      });
    });
    first.unmount();

    state.policy = policy({ manageSalesOrderLifecycle: false });
    render(<PermissionPolicyDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} />);
    expect(switchFor().getAttribute("aria-checked")).toBe("false");
  });

  it("returns to inheritance through reset and denies completion again", async () => {
    state.policy = policy({
      manageSalesOrderLifecycle: false,
      completeCustomerOrder: true,
    });
    const first = render(<PermissionPolicyDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} />);
    expect(switchFor().getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "permissions.resetRole" }));
    await waitFor(() => {
      expect(state.resetAsync).toHaveBeenCalledWith({ role: "MANAGER", expectedRevision: 7 });
    });
    first.unmount();

    state.policy = policy({ manageSalesOrderLifecycle: false });
    render(<PermissionPolicyDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} />);
    expect(switchFor().getAttribute("aria-checked")).toBe("false");
  });
});
