export const buildScopedStorageKey = ({
  prefix,
  organizationId,
  userId,
}: {
  prefix: string;
  organizationId?: string | null;
  userId?: string | null;
}) => {
  if (!organizationId || !userId) return null;
  return `${prefix}:${organizationId}:${userId}`;
};
