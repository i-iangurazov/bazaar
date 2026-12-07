import { setTimeout as delay } from "node:timers/promises";
import { productPhotoSearchModel } from "../src/lib/productPhotoSearch";
import { prisma } from "../src/server/db/prisma";
import {
  backgroundPhotoQueueIsFull, enqueueBackgroundPhotoPage, enqueueRecentlyChangedPhotos, recoverLegacyPhotoPage, type BackgroundPhotoCursor,
} from "../src/server/services/productPhotoBackground";
import { refreshProductPhotoIndex } from "../src/server/services/productPhotoIndexSnapshot";
import { photoSearchIndexEnabled } from "../src/server/services/productPhotoSearchEngine";
import { processNextProductPhoto, pruneObsoleteProductPhotos } from "../src/server/services/productPhotoSearchWorker";
import { publishPhotoWorkerHealth, removePhotoWorkerHealth } from "../src/server/services/productPhotoWorkerHealth";

const stop = new AbortController();
process.once("SIGINT", () => stop.abort());
process.once("SIGTERM", () => stop.abort());
let lastOrganization: string | undefined;
let lastCleanup = 0;
let lastHeartbeat = 0;
const healthFile = process.env.PRODUCT_PHOTO_WORKER_HEALTH_FILE;
const indexRoot = photoSearchIndexEnabled() ? process.env.PRODUCT_PHOTO_SNAPSHOT_ROOT : undefined;
const startOfCatalog: BackgroundPhotoCursor = { source: "gallery", after: "" };
let catalog = startOfCatalog;
let scanRecentlyAt = 0;
let scanCatalogAt = 0;
let recoverLegacyAt = 0;
let afterLegacyPhoto: string | null = "";
let refreshIndexAt = 0;
let afterStore = "";
let indexWork: Promise<void> | undefined;

async function refreshNextStore(indexDirectory: string) {
  const store = await prisma.store.findFirst({
    where: { id: { gt: afterStore }, storeProducts: { some: { isActive: true, isHidden: false, product: {
      isDeleted: false, photoFeatures: { some: { modelVersion: productPhotoSearchModel, status: "READY" } },
    } } } },
    orderBy: { id: "asc" },
    select: { id: true, organizationId: true },
  });
  if (!store) { afterStore = ""; refreshIndexAt = Date.now() + 45_000; return; }
  afterStore = store.id;
  await refreshProductPhotoIndex({ storeId: store.id, organizationId: store.organizationId, root: indexDirectory, signal: stop.signal });
}

try {
  while (!stop.signal.aborted) {
    try {
      const organization = await processNextProductPhoto({ skipOrganizationId: lastOrganization, signal: stop.signal });
      if (healthFile && Date.now() - lastHeartbeat > 5000) {
        await publishPhotoWorkerHealth(healthFile, Date.now());
        lastHeartbeat = Date.now();
      }
      if (organization) {
        lastOrganization = organization;
        refreshIndexAt = Math.min(refreshIndexAt, Date.now() + 2500);
      }
      if (Date.now() - lastCleanup > 60_000) { await pruneObsoleteProductPhotos(); lastCleanup = Date.now(); }
      const now = Date.now();
      if (now >= scanRecentlyAt) {
        scanRecentlyAt = now + 60_000;
        if (!await backgroundPhotoQueueIsFull()) await enqueueRecentlyChangedPhotos(new Date(now - 5 * 60_000));
      }
      if (now >= scanCatalogAt) {
        scanCatalogAt = now + 5000;
        if (!await backgroundPhotoQueueIsFull()) {
          const next = await enqueueBackgroundPhotoPage(catalog);
          catalog = next ?? startOfCatalog;
          if (!next) scanCatalogAt = now + 5 * 60_000;
        }
      }
      if (afterLegacyPhoto !== null && now >= recoverLegacyAt) {
        recoverLegacyAt = now + 10_000;
        if (!await backgroundPhotoQueueIsFull()) afterLegacyPhoto = await recoverLegacyPhotoPage(afterLegacyPhoto);
      }
      if (indexRoot && !indexWork && now >= refreshIndexAt) {
        refreshIndexAt = now + 2500;
        indexWork = refreshNextStore(indexRoot)
          .catch(() => { if (!stop.signal.aborted) process.stderr.write("Photo index refresh will be retried.\n"); })
          .finally(() => { indexWork = undefined; });
      }
      await delay(organization ? 100 : 500, undefined, { signal: stop.signal });
    } catch {
      if (!stop.signal.aborted) { process.stderr.write("Photo preparation temporarily unavailable; retrying.\n"); await new Promise((resolve) => setTimeout(resolve, 2000)); }
    }
  }
} finally {
  await indexWork;
  if (healthFile) await removePhotoWorkerHealth(healthFile);
  await prisma.$disconnect();
}
