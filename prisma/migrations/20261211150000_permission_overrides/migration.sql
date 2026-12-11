BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "Organization"
  ADD COLUMN "permissionRevision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "OrganizationRolePermission" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "role" "Role" NOT NULL,
  "permission" VARCHAR(64) NOT NULL,
  "allowed" BOOLEAN NOT NULL,
  "updatedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrganizationRolePermission_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrganizationRolePermission_permission_shape" CHECK (
    "permission" ~ '^[a-zA-Z][a-zA-Z0-9]{1,63}$'
  )
);

CREATE TABLE "UserPermissionOverride" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "permission" VARCHAR(64) NOT NULL,
  "allowed" BOOLEAN NOT NULL,
  "updatedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "UserPermissionOverride_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UserPermissionOverride_permission_shape" CHECK (
    "permission" ~ '^[a-zA-Z][a-zA-Z0-9]{1,63}$'
  )
);

CREATE UNIQUE INDEX "OrganizationRolePermission_organizationId_role_permission_key"
  ON "OrganizationRolePermission"("organizationId", "role", "permission");
CREATE INDEX "OrganizationRolePermission_organizationId_role_idx"
  ON "OrganizationRolePermission"("organizationId", "role");

CREATE UNIQUE INDEX "UserPermissionOverride_organizationId_userId_permission_key"
  ON "UserPermissionOverride"("organizationId", "userId", "permission");
CREATE INDEX "UserPermissionOverride_organizationId_userId_idx"
  ON "UserPermissionOverride"("organizationId", "userId");

ALTER TABLE "OrganizationRolePermission"
  ADD CONSTRAINT "OrganizationRolePermission_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OrganizationRolePermission"
  ADD CONSTRAINT "OrganizationRolePermission_updatedById_fkey"
  FOREIGN KEY ("updatedById") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "UserPermissionOverride"
  ADD CONSTRAINT "UserPermissionOverride_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserPermissionOverride"
  ADD CONSTRAINT "UserPermissionOverride_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserPermissionOverride"
  ADD CONSTRAINT "UserPermissionOverride_updatedById_fkey"
  FOREIGN KEY ("updatedById") REFERENCES "User"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
