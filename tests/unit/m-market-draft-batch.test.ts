import { afterEach, describe, expect, it, vi } from "vitest";
import type { DraftSummary } from "@/lib/mMarketDraft";
import {
  draftAiOptions,
  MMARKET_DRAFT_JOB_LIMIT,
  canFillDraft,
  draftCheckpointKey,
  readDraftCheckpoint,
  resumeDrafts,
  runDraftBatch,
  saveDraftCheckpoint,
  type DraftSlot,
} from "@/lib/mMarketDraftBatch";

const targets = (length: number) =>
  Array.from({ length }, (_, i) => ({ productId: `item-${i}`, revision: 1 }));
const summary = (productId: string): DraftSummary => ({
  productId,
  revision: 1,
  missing: ["color"],
  stale: false,
  aiUsed: false,
  photoCheck: false,
  photoMissing: false,
  categoryCheck: true,
  templateCheck: false,
  difference: null,
  brand: "",
  canConfirmMaker: false,
  canMatchCategory: true,
});

describe("MMarket draft batch recovery", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it("selects complete drafts only for server-approved pending photo rechecks", () => {
    const retry = {
      ...summary("retry"),
      photoIssue: "unreadable" as const,
      missing: [],
      photoCheck: true,
      photoReanalysis: true,
      aiUsed: true,
    };
    expect(canFillDraft(retry)).toBe(true);
    expect(canFillDraft({ ...retry, stale: true })).toBe(false);
    expect(canFillDraft({ ...retry, photoCheck: false })).toBe(false);
    expect(canFillDraft({ ...retry, photoReanalysis: undefined })).toBe(false);
  });
  it("never adds a complete listing to a missing-fields batch for cover inspection", () => {
    const row = { ...summary("complete"), canInspectPhoto: true, missing: [], aiUsed: true };
    expect(canFillDraft(row)).toBe(false);
    expect(draftAiOptions([row], new Set()).all).toEqual([row]);
    expect(draftAiOptions([{ ...row, stale: true }], new Set()).all).toEqual([]);
    const other = summary("incomplete");
    expect(draftAiOptions([row, other], new Set()).all).toEqual([other]);
  });

  it("keeps the exact photo cohort across thousands of uncategorized listings", () => {
    const rows = targets(3284).map(({ productId }) => summary(productId));
    const options = draftAiOptions(
      [...rows, { ...summary("text"), photoMissing: true }],
      new Set(["item-0"]),
    );
    expect(options.photos).toEqual(rows);
    expect(options.photos.length).toBeLessThanOrEqual(MMARKET_DRAFT_JOB_LIMIT);
    expect(options.priority).toEqual(rows.slice(1));
    expect(options.sample).toEqual(rows.slice(1, 11));
  });

  it("offers a proven legacy photo revision only through a fresh paid selection", () => {
    const row = { ...summary("legacy"), aiUsed: true, photoCheck: true };
    expect(canFillDraft(row)).toBe(false);
    expect(canFillDraft({ ...row, photoReanalysis: true })).toBe(true);
    expect(canFillDraft({ ...row, photoReanalysis: true, stale: true })).toBe(false);
    expect(canFillDraft({ ...row, photoReanalysis: true, missing: [] })).toBe(false);
  });

  it("prioritizes eligible photo drafts without broadening a selection or resuming a changed draft", () => {
    const rows = targets(16).map((t) => ({ ...summary(t.productId), categoryCheck: false }));
    rows[0].aiUsed = true;
    rows[1].photoCheck = true;
    rows[2].stale = true;
    rows[3].photoMissing = true;
    rows[5].templateCheck = true;
    rows[6].categoryCheck = true;
    const selected = draftAiOptions(rows, new Set(["item-4"]));
    expect(selected.photos).toEqual(rows.slice(4));
    expect(selected.priority).toEqual(rows.slice(5));
    expect(selected.sample).toEqual(rows.slice(5, 15));
    expect(selected.all).toEqual(rows.slice(3));
    const slots = rows
      .slice(0, 3)
      .map(({ productId }, i) => ({ productId, revision: i, action: "prepare" as const }));
    expect(
      resumeDrafts(
        slots,
        new Set(slots.map((t) => t.productId)),
        new Map([
          [rows[1].productId, rows[1]],
          [rows[2].productId, rows[2]],
        ]),
      ),
    ).toEqual(slots.slice(0, 2));
  });
  it("stores only scoped identifiers, never provider authorizations or raw errors", async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      setItem: (k: string, v: string) => storage.set(k, v),
      getItem: (k: string) => storage.get(k),
      removeItem: (k: string) => storage.delete(k),
    });
    const key = draftCheckpointKey("a", "owner");
    const rows = [{ ...targets(1)[0], allowProvider: true, name: "private" }];
    await runDraftBatch({
      action: "fill",
      targets: rows,
      signal: new AbortController().signal,
      execute: async () => {
        throw new Error("private");
      },
      report: (_, slots) => saveDraftCheckpoint(key, slots),
    });
    expect(readDraftCheckpoint(key)).toEqual([
      { ...targets(1)[0], action: "fill", issue: "uncertain" },
    ]);
    expect(readDraftCheckpoint(draftCheckpointKey("b", "owner"))).toEqual([]);
    expect(readDraftCheckpoint(draftCheckpointKey("a", "staff"))).toEqual([]);
    storage.set(key, JSON.stringify([{ ...rows[0], action: "fill" }]));
    expect(readDraftCheckpoint(key)).toEqual([]);
    storage.set(key, "bad json");
    expect(readDraftCheckpoint(key)).toEqual([]);
    saveDraftCheckpoint(key, []);
    expect(storage.size).toBe(0);
  });

  it("offers only the visible, unprocessed and unmodified revisions for fresh consent", () => {
    const slots: DraftSlot[] = targets(8).map((t) => ({ ...t, action: "fill" }));
    const rows = slots.map((s) => summary(s.productId));
    rows[1].aiUsed = true;
    rows[2].stale = true;
    rows[3].revision++;
    rows[4].photoCheck = true;
    rows[5].missing = [];
    const visible = new Set(rows.slice(0, 7).map((r) => r.productId));
    const accessible = new Map(rows.filter((_, i) => i !== 6).map((r) => [r.productId, r]));
    expect(resumeDrafts(slots, visible, accessible)).toEqual([slots[0]]);
  });

  it("stops after the active chunk and reconciles a completed write even if its response was lost", async () => {
    const controller = new AbortController();
    const rows = targets(1378).map((t) => ({ ...t, revision: 0 }));
    let saved: DraftSlot[] = [];
    const execute = vi.fn(async () => controller.abort());
    await runDraftBatch({
      action: "create",
      targets: [...rows, ...rows.slice(0, 1)],
      signal: controller.signal,
      execute,
      report: (_, slots) => {
        saved = slots;
      },
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(saved).toHaveLength(1278);
    const visible = new Set(rows.map((r) => r.productId));
    const completed = rows.slice(0, 101).map((r) => summary(r.productId));
    const resume = resumeDrafts(saved, visible, new Map(completed.map((r) => [r.productId, r])));
    expect(resume).toHaveLength(1277);
    const applied: string[] = [];
    await runDraftBatch({
      action: "create",
      targets: resume,
      signal: new AbortController().signal,
      execute: async (items) => {
        applied.push(...items.map((i) => i.productId));
      },
      report: (_, slots) => {
        saved = slots;
      },
    });
    expect(applied).toEqual(rows.slice(101).map((r) => r.productId));
    expect(saved).toEqual([]);
  });

  it("isolates a single stale local revision without re-applying any successful writes", async () => {
    const rows = targets(5);
    let failed: DraftSlot[] = [];
    const applied: string[] = [];
    await runDraftBatch({
      action: "match",
      targets: rows,
      signal: new AbortController().signal,
      execute: async (items) => {
        if (items.some((i) => i.productId === "item-1"))
          throw Object.assign(new Error("conflict"), { data: { code: "CONFLICT" } });
        applied.push(...items.map((i) => i.productId));
      },
      report: (_, slots) => {
        failed = slots;
      },
    });
    expect(applied).toEqual(["item-0", "item-2", "item-3", "item-4"]);
    expect(failed).toEqual([{ ...rows[1], action: "match", issue: "changed" }]);
  });

  it.each([
    ["billingUsageLimitReached", "quota"],
    ["billingAiProviderBudgetReached", "quota"],
    ["aiConsentRequired", "consent"],
    ["aiDescriptionNotConfigured", "unavailable"],
    ["serviceUnavailable", "unavailable"],
    ["lost response", "uncertain"],
  ])("halts on %s without retrying or discarding later rows", async (message, issue) => {
    const rows = targets(2);
    const execute = vi.fn().mockRejectedValue(new Error(message));
    const report = vi.fn();
    await runDraftBatch({
      action: "fill",
      targets: rows,
      signal: new AbortController().signal,
      execute,
      report,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenLastCalledWith({ total: 2, done: 1, failed: 1 }, [
      { ...rows[0], action: "fill", issue },
      { ...rows[1], action: "fill" },
    ]);
  });

  it("paces inference, continues after an item error and offers only failed or interrupted rows", async () => {
    vi.useFakeTimers();
    const rows = targets(6);
    const reject = new Error("aiDescriptionGenerationFailed");
    const execute = vi
      .fn()
      .mockRejectedValueOnce(reject)
      .mockResolvedValueOnce({})
      .mockRejectedValue(reject);
    const report = vi.fn();
    const run = runDraftBatch({
      action: "fill",
      targets: rows,
      signal: new AbortController().signal,
      execute,
      report,
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(execute).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    await run;
    expect(execute).toHaveBeenCalledTimes(5);
    expect(report).toHaveBeenLastCalledWith({ total: 6, done: 5, failed: 4 }, [
      ...[0, 2, 3, 4].map((i) => ({ ...rows[i], action: "fill", issue: "recognition" })),
      { ...rows[5], action: "fill" },
    ]);
  });
});
