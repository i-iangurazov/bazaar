import { z } from "zod";
import { draftBatchLimit, type DraftSummary } from "./mMarketDraft";

// One durable job per approved snapshot. Provider concurrency remains separately bounded.
export const MMARKET_DRAFT_JOB_LIMIT = 5000;

export const draftActions = ["prepare", "create", "match", "fill"] as const;
export const draftSlotSchema = z
  .object({
    action: z.enum(draftActions),
    productId: z.string().min(1).max(200),
    revision: z.number().int().nonnegative(),
    issue: z
      .enum([
        "changed",
        "invalid",
        "recognition",
        "limit",
        "unavailable",
        "consent",
        "access",
        "quota",
        "uncertain",
        "busy",
      ])
      .optional(),
  })
  .strict();
export type DraftSlot = z.infer<typeof draftSlotSchema>;
type Failure = NonNullable<DraftSlot["issue"]>;
export type DraftAction = DraftSlot["action"];
type Target = Pick<DraftSlot, "productId" | "revision">;
export const draftCheckpointKey = (organizationId: string, actorId: string) =>
  organizationId && actorId ? "mmarket:drafts:1:" + JSON.stringify([organizationId, actorId]) : "";

export const canFillDraft = (row: DraftSummary) =>
  (!!row.missing.length ||
    (row.photoCheck && row.photoIssue === "unreadable" && row.photoReanalysis === true)) &&
  !row.stale &&
  ((!row.photoCheck && !row.aiUsed) || row.photoReanalysis === true);

// The trial and the recommended selection use the SAME selection snapshot as
// Prepare. Never let a photo pass silently broaden an operator's consent.
export function draftAiOptions(rows: DraftSummary[], blocked: ReadonlySet<string>) {
  // A complete listing can be screened explicitly, never added to a batch of missing fields.
  const all =
    rows.length === 1 && rows[0].canInspectPhoto && !rows[0].stale
      ? rows
      : rows.filter(canFillDraft);
  // Missing marketplace categories and templates are work for preparation.
  // Only commercial issues move a photo out of the priority group.
  const photos = all.filter((row) => row.photoMissing === false);
  const priority = photos.filter((row) => !blocked.has(row.productId));
  const sample = [
    ...priority,
    ...photos.filter((row) => blocked.has(row.productId)),
    ...all.filter((row) => row.photoMissing !== false),
  ].slice(0, 10);
  return { sample, priority, photos, all };
}

export function readDraftCheckpoint(key: string): DraftSlot[] {
  if (!key) return [];
  try {
    const saved = sessionStorage.getItem(key);
    return saved ? z.array(draftSlotSchema).parse(JSON.parse(saved)) : [];
  } catch {
    return [];
  }
}

// Only identifiers and outcomes. No product content, authorizations or provider messages.
// Reload always reconciles against current authorized server results before presenting an action.
export function saveDraftCheckpoint(key: string, slots: DraftSlot[]) {
  if (!key) return;
  try {
    if (slots.length) sessionStorage.setItem(key, JSON.stringify(slots));
    else sessionStorage.removeItem(key);
  } catch {
    // If session storage is unavailable, progress is still derived from persisted draft revisions.
  }
}

export function resumeDrafts(
  slots: DraftSlot[],
  visible: ReadonlySet<string>,
  drafts: ReadonlyMap<string, DraftSummary>,
) {
  return slots.filter(({ productId, action, revision }) => {
    if (!visible.has(productId)) return false;
    const row = drafts.get(productId);
    if (action === "prepare") return row ? row.revision === revision && !row.stale : revision === 0;
    if (action === "create") return !row;
    if (!row || row.revision !== revision || row.stale) return false;
    return action === "match" ? row.canMatchCategory : canFillDraft(row);
  });
}

const classify = (error: unknown): Failure => {
  const e = error as { data?: { code?: string }; message?: string } | undefined;
  const code = e?.data?.code;
  switch (e?.message) {
    case "aiConsentRequired":
      return "consent";
    case "billingUsageLimitReached":
    case "billingAiProviderBudgetReached":
      return "quota";
    case "aiDescriptionNotConfigured":
    case "billingAiProviderUnavailable":
    case "serviceUnavailable":
      return "unavailable";
    case "aiDescriptionGenerationFailed":
      return "recognition";
    case "billingUsageInProgress":
    case "billingUsageAlreadyCompleted":
      return "busy";
  }
  switch (code) {
    case "BAD_REQUEST":
      return "invalid";
    case "CONFLICT":
      return "changed";
    case "UNAUTHORIZED":
    case "FORBIDDEN":
      return "access";
    case "TOO_MANY_REQUESTS":
      return "limit";
    default:
      return "uncertain";
  }
};

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });

export type DraftProgress = { done: number; total: number; failed: number };
type Run = {
  action: DraftAction;
  targets: Target[];
  signal: AbortSignal;
  execute: (targets: Target[]) => Promise<unknown>;
  report: (state: DraftProgress, remaining: DraftSlot[]) => void;
};

// The server owns revisions and AI leases. Retrying always requires a new user action.
// Only split rejected, atomic local mutations, never an ambiguous response or a paid request.
export async function runDraftBatch({ action, targets, signal, execute, report }: Run) {
  const queue = [
    ...new Map(
      targets.map(({ productId, revision }) => [productId, { productId, revision }]),
    ).values(),
  ];
  const size = action === "fill" ? 1 : action === "match" ? draftBatchLimit : 100;
  const remaining = new Map<string, DraftSlot>(
    queue.map((target) => [target.productId, { action, ...target }]),
  );
  let done = 0,
    failed = 0,
    consecutiveFailures = 0,
    nextStart = 0;
  const notify = () => report({ done, total: queue.length, failed }, [...remaining.values()]);
  notify();
  const run = async (items: Target[]): Promise<boolean> => {
    if (signal.aborted) return false;
    if (action === "fill") {
      // The AI route permits 30 starts per minute per operator.
      await pause(nextStart - Date.now(), signal);
      if (signal.aborted) return false;
      nextStart = Date.now() + 2050;
    }
    let issue: Failure | undefined;
    try {
      await execute(items);
    } catch (error) {
      issue = classify(error);
      if (items.length > 1 && (issue === "invalid" || issue === "changed")) {
        const n = Math.ceil(items.length / 2);
        return (await run(items.slice(0, n))) && run(items.slice(n));
      }
    }
    for (const target of items) {
      if (issue) remaining.set(target.productId, { ...target, action, issue });
      else remaining.delete(target.productId);
    }
    done += items.length;
    if (issue) failed += items.length;
    notify();
    consecutiveFailures = issue === "recognition" ? consecutiveFailures + 1 : 0;
    return (
      !issue ||
      issue === "changed" ||
      issue === "invalid" ||
      issue === "busy" ||
      (issue === "recognition" && consecutiveFailures < 3)
    );
  };
  for (let i = 0; i < queue.length; i += size) {
    if (!(await run(queue.slice(i, i + size)))) break;
  }
}
