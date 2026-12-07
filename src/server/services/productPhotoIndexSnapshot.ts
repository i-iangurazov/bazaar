import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { productPhotoSearchDimension, productPhotoSearchModel, type ProductPhotoProgress } from "@/lib/productPhotoSearch";
import { prisma } from "@/server/db/prisma";
import { productPhotoIndexRevision } from "./productPhotoIndexRevision";
import { readyVectorPages } from "./productPhotoSearch";
import { packPostgresVector } from "./productPhotoSearchEngine";
import { loadStorePhotoScope } from "./productPhotoSearchScope";

const headerBytes = 4096;
const recordBytes = 4 + productPhotoSearchDimension * 4;
const referenceBytes = 32;

async function hasCurrentIndex(path: string, revision: string) {
  try {
    const file = await open(path, "r");
    try {
      const header = Buffer.alloc(headerBytes);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      const length = header.readUInt32LE(0);
      if (bytesRead !== headerBytes || !length || length > headerBytes - 4) return false;
      const metadata = JSON.parse(header.toString("utf8", 4, 4 + length));
      const count = metadata.count;
      return metadata.revision === revision && Number.isSafeInteger(count) && count > 0 &&
        (await file.stat()).size === headerBytes + count * (recordBytes + referenceBytes);
    } finally { await file.close(); }
  } catch { return false; }
}

type IndexScope = { organizationId: string; storeId: string; root: string; signal?: AbortSignal };

/** Called by the internal worker or by the administrator-only indexing CLI. */
export async function refreshProductPhotoIndex({ organizationId, storeId, root, signal }: IndexScope) {
  signal?.throwIfAborted();
  const revision = await productPhotoIndexRevision(prisma, organizationId, storeId);
  if (!revision) return null;
  const scopeHash = createHash("sha256").update(JSON.stringify([organizationId, storeId])).digest("hex");
  const target = resolve(root, scopeHash + ".index");
  if (await hasCurrentIndex(target, revision)) return null;
  const { progress, features } = await loadStorePhotoScope(organizationId, storeId);
  if (!progress.ready) return null;
  const ready = features.filter(({ status }) => status === "READY");
  const draft = resolve(root, "." + scopeHash + "." + randomUUID() + ".tmp");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const file = await open(draft, "wx", 0o600);
  try {
    const writeAt = async (data: Buffer, start: number) => {
      let written = 0;
      while (written < data.length) {
        signal?.throwIfAborted();
        const { bytesWritten } = await file.write(data, written, data.length - written, start + written);
        if (!bytesWritten) throw new Error("Photo index write made no progress");
        written += bytesWritten;
      }
    };
    const digest = createHash("sha256");
    let offset = headerBytes;
    const writeData = async (data: Buffer) => {
      await writeAt(data, offset);
      digest.update(data);
      offset += data.length;
    };
    const references = Buffer.alloc(ready.length * referenceBytes);
    const groups = new Map<string, number>();
    let rowIndex = 0;
    for await (const rows of readyVectorPages({ user: { organizationId }, storeId, signal }, ready)) {
      const packed = Buffer.allocUnsafe(rows.length * recordBytes);
      for (const [index, row] of rows.entries()) {
        if (!groups.has(row.productId)) groups.set(row.productId, groups.size);
        packed.writeUInt32LE(groups.get(row.productId)!, index * recordBytes);
        packPostgresVector(row.embedding, packed, index * recordBytes + 4);
        if (references.write(row.sourceKey, rowIndex * referenceBytes, referenceBytes, "hex") !== referenceBytes)
          throw new Error("Invalid photo index reference");
        rowIndex += 1;
      }
      await writeData(packed);
    }
    if (rowIndex !== progress.ready) throw new Error("Incomplete photo index");
    await writeData(references);
    const sha256 = digest.digest("hex");
    const metadata = indexHeader({ organizationId, storeId, revision, sha256 }, progress);
    await writeAt(metadata, 0);
    await file.sync();
    if (revision !== await productPhotoIndexRevision(prisma, organizationId, storeId)) return null;
    signal?.throwIfAborted();
    await file.close();
    await rename(draft, target);
    return { photos: rowIndex, bytes: offset, sha256 };
  } finally {
    await file.close();
    await rm(draft, { force: true });
  }
}

function indexHeader(
  metadata: { organizationId: string; storeId: string; revision: string; sha256: string },
  { ready, pending, failed, withoutPhoto }: ProductPhotoProgress,
) {
  const payload = Buffer.from(JSON.stringify({
    ...metadata, modelVersion: productPhotoSearchModel, count: ready, pending, failed, withoutPhoto,
  }));
  if (payload.length > headerBytes - 4) throw new Error("Photo index metadata too large");
  const header = Buffer.alloc(headerBytes);
  header.writeUInt32LE(payload.length);
  payload.copy(header, 4);
  return header;
}
