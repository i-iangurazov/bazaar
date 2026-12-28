// Only accepts the classic, uncompressed, comment-free ZIPs from ImageExportZipWriter.
// Keep image payloads as opaque Blob slices. Only the small directory is read into JS.
class Archive {
  private files: Blob[] = [];
  private directories: ArrayBuffer[] = [];
  private dataSize = 0;
  private directorySize = 0;
  count = 0;

  constructor(private limit: number) {}

  async append(part: Blob, expected: number) {
    const end = new DataView(await part.slice(-22).arrayBuffer());
    const count = end.getUint16(10, true);
    const size = end.getUint32(12, true);
    const start = end.getUint32(16, true);
    if (
      end.getUint32(0, true) !== 0x06054b50 ||
      size + start + 22 !== part.size ||
      count !== expected ||
      size > 65536
    )
      throw new Error("incomplete");
    if (
      this.count + count > 65535 ||
      this.dataSize + this.directorySize + part.size > Math.min(this.limit, 0xffffffff)
    )
      return false;
    const bytes = await part.slice(start, start + size).arrayBuffer();
    const directory = new DataView(bytes);
    let offset = 0;
    for (let i = 0; i < count; i++) {
      if (directory.getUint32(offset, true) !== 0x02014b50) throw new Error("incomplete");
      const local = directory.getUint32(offset + 42, true);
      if (local >= start) throw new Error("incomplete");
      directory.setUint32(offset + 42, this.dataSize + local, true);
      offset += 46 + directory.getUint16(offset + 28, true);
    }
    if (offset !== size) throw new Error("incomplete");
    this.files.push(part.slice(0, start));
    this.directories.push(bytes);
    this.count += count;
    this.dataSize += start;
    this.directorySize += size;
    return true;
  }

  finish() {
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, this.directorySize, true);
    end.setUint32(16, this.dataSize, true);
    return new Blob([...this.files, ...this.directories, end.buffer], { type: "application/zip" });
  }
}

type Manifest = {
  products: { id: string; name: string; version: string; count: number }[];
  maxZipBytes: number;
};
type Item = { id: string; ordinal: number; index: number; version: string };
export type ImageProgress = { done: number; total: number; currentName: string };
export type ImageExportProblem = "changed" | "empty" | "failed" | "unavailable" | "tooLarge";
export class ImageExportError extends Error {
  constructor(readonly reason: ImageExportProblem) {
    super(reason);
  }
}

export async function collectProductImages(
  storeId: string | undefined,
  signal: AbortSignal,
  progress: (state: ImageProgress) => void,
  pause?: () => Promise<void>,
) {
  async function load<T>(items: Item[] | undefined, read: (res: Response) => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        const res = await fetch("/api/products/export-images/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ storeId, items }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
          cache: "no-store",
        });
        if (res.status === 409) throw new ImageExportError("changed");
        if (res.status === 413) throw new ImageExportError("tooLarge");
        if (res.status >= 400 && res.status < 500 && res.status !== 429)
          throw new ImageExportError("failed");
        if (!res.ok) throw new Error("failed");
        return await read(res);
      } catch (error) {
        if (signal.aborted || error instanceof ImageExportError) throw error;
        if (attempt >= 2) {
          if (!pause) throw error;
          await pause();
          attempt = -1;
          continue;
        }
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
  }
  const { products, maxZipBytes } = await load(undefined, (res) => res.json() as Promise<Manifest>);
  const total = products.length;
  if (!total) throw new ImageExportError("empty");
  const archives: Blob[] = [];
  const missing: string[] = [];
  let archive = new Archive(maxZipBytes);
  let pending: Item[] = [];
  async function flush(items: Item[]): Promise<void> {
    try {
      await load(items, async (res) => {
        const skipped = (res.headers.get("X-Missing") || "").split(",").filter(Boolean).map(Number);
        const part = await res.blob();
        const expected = items.length - skipped.length;
        if (!(await archive.append(part, expected))) {
          if (!archive.count) throw new ImageExportError("tooLarge");
          archives.push(archive.finish());
          archive = new Archive(maxZipBytes);
          if (!(await archive.append(part, expected))) throw new ImageExportError("tooLarge");
        }
        for (const i of skipped) {
          const item = items[i]!;
          missing.push(
            `${item.ordinal} - ${products[item.ordinal - 1]!.name} (#${item.index + 1})`,
          );
        }
      });
    } catch (error) {
      if (!(error instanceof ImageExportError) || error.reason !== "tooLarge" || items.length === 1)
        throw error;
      const mid = Math.floor(items.length / 2);
      await flush(items.slice(0, mid));
      await flush(items.slice(mid));
    }
  }
  progress({ total, done: 0, currentName: products[0]!.name });
  for (const [i, product] of products.entries()) {
    for (let index = 0; index < product.count; index++) {
      pending.push({ id: product.id, ordinal: i + 1, index, version: product.version });
      if (pending.length === 8 || (i === total - 1 && index + 1 === product.count)) {
        await flush(pending);
        pending = [];
        const done = index + 1 === product.count ? i + 1 : i;
        progress({ done, total, currentName: products[done]?.name ?? product.name });
      }
    }
  }
  if (archive.count) archives.push(archive.finish());
  if (!archives.length) throw new ImageExportError("unavailable");
  return { archives, missing };
}
