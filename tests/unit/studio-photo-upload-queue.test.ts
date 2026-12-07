import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";

import { createStudioPhotoUploadQueue } from "@/lib/studioPhotoUploadQueue";

const gate = () => {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
};

describe("Studio photo upload queue", () => {
  it("prepares one file at a time while up to two uploads can overlap", async () => {
    const queue = createStudioPhotoUploadQueue();
    const prepared = [gate(), gate(), gate()];
    const transferred = [gate(), gate(), gate()];
    const events: string[] = [];
    const onError = vi.fn();

    for (const [index, preparation] of prepared.entries()) {
      queue.enqueue(String(index), {
        async run(prepare) {
          await prepare(async () => {
            events.push(`prepare ${index}`);
            await preparation.pending;
          });
          events.push(`upload ${index}`);
          await transferred[index]!.pending;
        },
        onError,
      });
    }

    await setImmediate();
    expect(events).toEqual(["prepare 0"]);
    prepared[0]!.release();
    await setImmediate();
    expect(events.slice(1).sort()).toEqual(["prepare 1", "upload 0"]);
    prepared[1]!.release();
    await setImmediate();
    expect(events.at(-1)).toBe("upload 1");
    expect(events).not.toContain("prepare 2");

    transferred[1]!.release();
    await setImmediate();
    expect(events.at(-1)).toBe("prepare 2");
    prepared[2]!.release();
    transferred[0]!.release();
    transferred[2]!.release();
    await setImmediate();
    expect(events.at(-1)).toBe("upload 2");
    expect(onError).not.toHaveBeenCalled();
  });

  it("releases a failed preparation and accepts a retry for that photo", async () => {
    const queue = createStudioPhotoUploadQueue();
    const error = new Error("bad image");
    const onError = vi.fn();
    const first = vi.fn();
    const second = vi.fn();
    queue.enqueue("first", {
      async run(prepare) {
        await prepare(async () => { throw error; });
      },
      onError,
    });
    queue.enqueue("second", { run: async (prepare) => prepare(async () => second()), onError });
    await setImmediate();
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(second).toHaveBeenCalledOnce();

    queue.enqueue("first", { run: async (prepare) => prepare(async () => first()), onError });
    await setImmediate();
    expect(first).toHaveBeenCalledOnce();
  });

  it("drops removed or cleared work without applying old results to a replacement job", async () => {
    const queue = createStudioPhotoUploadQueue();
    const transfer = gate();
    const oldPhoto = vi.fn();
    const removed = vi.fn();
    const replacement = vi.fn();
    const onError = vi.fn();
    queue.enqueue("first", {
      async run(_prepare, isCurrent) {
        await transfer.pending;
        if (isCurrent()) oldPhoto();
      },
      onError,
    });
    queue.enqueue("second", { run: async () => transfer.pending, onError });
    queue.enqueue("waiting", { run: async () => removed(), onError });
    await setImmediate();
    queue.remove("waiting");
    queue.clear();
    queue.enqueue("first", { run: async () => replacement(), onError });

    transfer.release();
    await setImmediate();
    expect(oldPhoto).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
    expect(replacement).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });
});
