import { createHash } from "node:crypto";
import type { MMarketPayload } from "./mMarket";

type Write = (fragment: string) => void;

// Export inputs are ordinary JSON objects and arrays of product records. Feed
// each record to the digest separately to avoid a second catalog-sized string.
const writeArray = (write: Write, items: readonly unknown[]) => {
  write("[");
  let first = true;
  for (const item of items) {
    if (!first) write(",");
    first = false;
    write(JSON.stringify(item) ?? "null");
  }
  write("]");
};

const writeObject = (write: Write, value: Record<string, unknown>) => {
  write("{");
  let first = true;
  for (const [key, field] of Object.entries(value)) {
    const isArray = Array.isArray(field);
    const serialized = isArray ? undefined : JSON.stringify(field);
    if (!isArray && serialized === undefined) continue;
    if (!first) write(",");
    first = false;
    write(JSON.stringify(key));
    write(":");
    if (isArray) writeArray(write, field);
    else write(serialized!);
  }
  write("}");
};

export function mMarketPayloadBytes(payload: MMarketPayload) {
  let bytes = 0;
  writeObject((fragment) => {
    bytes += Buffer.byteLength(fragment, "utf8");
  }, payload);
  return bytes;
}

// Preserve the existing serialized tuple byte for byte, including history
// ordering, Date serialization and explicitly absent optional fields.
export function fingerprintMMarketPlan(input: {
  organizationId: string;
  environment: string;
  token: string | null;
  storeId: string;
  report: Record<string, unknown>;
  proof: readonly unknown[] | null;
  receiptId: string | null;
  history: readonly string[];
  identities: readonly unknown[];
  payload: MMarketPayload;
}) {
  const hash = createHash("sha256");
  const write: Write = (fragment) => {
    hash.update(fragment);
  };
  write("[");
  for (const field of [input.organizationId, input.environment, input.token, input.storeId]) {
    write(JSON.stringify(field));
    write(",");
  }
  writeObject(write, input.report);
  write(",");
  write(JSON.stringify(input.proof));
  write(",");
  write(JSON.stringify(input.receiptId));
  write(",");
  writeArray(write, input.history);
  write(",");
  writeArray(write, input.identities);
  write(",");
  writeObject(write, input.payload);
  write("]");
  return hash.digest("hex");
}
