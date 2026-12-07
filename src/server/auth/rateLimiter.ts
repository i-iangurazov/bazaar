import { createHash } from "node:crypto";

import { createRateLimiter, readRedisCounterResults } from "@/server/middleware/rateLimiter";
import { isProductionRuntime } from "@/server/config/runtime";
import { getRedisPublisher } from "@/server/redis";

const loginAttemptLimit = {
  windowMs: 60_000,
  max: 15,
  prefix: "login",
};
const loginRateLimiter = createRateLimiter(loginAttemptLimit);

const phoneLookupRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 120,
  prefix: "login-phone-lookup",
});

const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;
const LOGIN_LOCKOUT_WINDOW_MS = 15 * 60_000;
const LOGIN_BACKOFF_BASE_MS = 1_000;
const LOGIN_BACKOFF_MAX_MS = 60_000;
const LOGIN_BACKOFF_START_ATTEMPT = 5;
const LOGIN_LOCKOUT_ATTEMPT = 10;

const hashValue = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 20);

export const consumePhoneLoginLookup = (ip: string) => phoneLookupRateLimiter.consume(ip);

export const unknownPhoneLoginIdentity = (phone: string) => `phone:${hashValue(phone)}`;

const keyParts = (email: string, ip: string) => {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedIp = ip.trim() || "unknown";
  const emailHash = hashValue(normalizedEmail);
  const ipHash = hashValue(normalizedIp);
  return {
    userFailKey: `auth:login:fail:user:${emailHash}`,
    pairFailKey: `auth:login:fail:pair:${emailHash}:${ipHash}`,
    lockKey: `auth:login:lock:user:${emailHash}`,
    backoffKey: `auth:login:backoff:pair:${emailHash}:${ipHash}`,
  };
};

type MemoryEntry = {
  value: string;
  expiresAt: number;
};

const memoryStore = new Map<string, MemoryEntry>();

const readMemory = (key: string) => {
  const now = Date.now();
  const current = memoryStore.get(key);
  if (!current) {
    return null;
  }
  if (current.expiresAt <= now) {
    memoryStore.delete(key);
    return null;
  }
  return current.value;
};

const writeMemory = (key: string, value: string, ttlMs: number) => {
  memoryStore.set(key, { value, expiresAt: Date.now() + ttlMs });
};

const incrMemory = (key: string, ttlMs: number) => {
  const now = Date.now();
  const current = memoryStore.get(key);
  if (!current || current.expiresAt <= now) {
    memoryStore.set(key, { value: "1", expiresAt: now + ttlMs });
    return 1;
  }
  const next = Number(current.value) + 1;
  memoryStore.set(key, { value: String(next), expiresAt: current.expiresAt });
  return next;
};

const deleteMemory = (...keys: string[]) => {
  keys.forEach((key) => memoryStore.delete(key));
};

const resolveBackoffMs = (attempts: number) => {
  if (attempts < LOGIN_BACKOFF_START_ATTEMPT) {
    return 0;
  }
  const exponent = attempts - LOGIN_BACKOFF_START_ATTEMPT;
  return Math.min(LOGIN_BACKOFF_MAX_MS, LOGIN_BACKOFF_BASE_MS * 2 ** exponent);
};

type LoginAttempt = { email: string; ip: string };

const assertLoginWindowOpen = (lockedUntil: string | null, backoffUntil: string | null, now: number) => {
  if (Number(lockedUntil) > now) {
    throw new Error("loginLocked");
  }
  if (Number(backoffUntil) > now) {
    throw new Error("loginBackoff");
  }
};

export const assertLoginAttemptAllowed = async (input: LoginAttempt) => {
  const redis = getRedisPublisher();
  const { lockKey, backoffKey } = keyParts(input.email, input.ip);
  const now = Date.now();
  if (redis) {
    const [lockedUntil, backoffUntil] = await redis.mget(lockKey, backoffKey);
    assertLoginWindowOpen(lockedUntil, backoffUntil, now);
    return;
  }

  if (isProductionRuntime()) {
    throw new Error("redisUnavailable");
  }

  assertLoginWindowOpen(readMemory(lockKey), readMemory(backoffKey), now);
};

export const enforceLoginAttemptLimits = async (input: LoginAttempt) => {
  const attemptKey = `${input.email}:${input.ip}`;
  if (!isProductionRuntime()) {
    await loginRateLimiter.consume(attemptKey);
    return assertLoginAttemptAllowed(input);
  }

  const redis = getRedisPublisher();
  if (!redis) {
    throw new Error("redisUnavailable");
  }

  const bucketKey = `${loginAttemptLimit.prefix}:${attemptKey}`;
  const { lockKey, backoffKey } = keyParts(input.email, input.ip);
  const now = Date.now();
  // Charge the attempt and read the account gates in one Redis round trip.
  const result = await redis
    .multi()
    .incr(bucketKey)
    .pexpire(bucketKey, loginAttemptLimit.windowMs, "NX")
    .mget(lockKey, backoffKey)
    .exec();

  if (!result || result.length !== 3) {
    throw new Error("redisUnavailable");
  }
  const [count] = readRedisCounterResults(result.slice(0, 2), 1);
  if (count > loginAttemptLimit.max) {
    throw new Error("rateLimited");
  }

  const [error, gateValues] = result[2];
  if (error || !Array.isArray(gateValues) || gateValues.length !== 2) {
    throw new Error("redisUnavailable");
  }
  const [lockedUntil, backoffUntil] = gateValues;
  if ((lockedUntil !== null && typeof lockedUntil !== "string") ||
      (backoffUntil !== null && typeof backoffUntil !== "string")) {
    throw new Error("redisUnavailable");
  }
  assertLoginWindowOpen(lockedUntil, backoffUntil, now);
};

export const registerLoginFailure = async (input: { email: string; ip: string }) => {
  const redis = getRedisPublisher();
  const { userFailKey, pairFailKey, lockKey, backoffKey } = keyParts(input.email, input.ip);
  const now = Date.now();

  if (redis) {
    const result = await redis
      .multi()
      .incr(userFailKey)
      .pexpire(userFailKey, LOGIN_FAILURE_WINDOW_MS, "NX")
      .incr(pairFailKey)
      .pexpire(pairFailKey, LOGIN_FAILURE_WINDOW_MS, "NX")
      .exec();
    const [userAttempts, pairAttempts] = readRedisCounterResults(result, 2);
    const maxAttempts = Math.max(userAttempts, pairAttempts);

    if (maxAttempts >= LOGIN_LOCKOUT_ATTEMPT) {
      const lockedUntil = now + LOGIN_LOCKOUT_WINDOW_MS;
      await redis.set(lockKey, String(lockedUntil), "PX", LOGIN_LOCKOUT_WINDOW_MS);
      return;
    }

    const backoffMs = resolveBackoffMs(maxAttempts);
    if (backoffMs > 0) {
      const backoffUntil = now + backoffMs;
      await redis.set(backoffKey, String(backoffUntil), "PX", backoffMs);
    }
    return;
  }

  if (isProductionRuntime()) {
    throw new Error("redisUnavailable");
  }

  const userAttempts = incrMemory(userFailKey, LOGIN_FAILURE_WINDOW_MS);
  const pairAttempts = incrMemory(pairFailKey, LOGIN_FAILURE_WINDOW_MS);
  const maxAttempts = Math.max(userAttempts, pairAttempts);
  if (maxAttempts >= LOGIN_LOCKOUT_ATTEMPT) {
    writeMemory(lockKey, String(now + LOGIN_LOCKOUT_WINDOW_MS), LOGIN_LOCKOUT_WINDOW_MS);
    return;
  }
  const backoffMs = resolveBackoffMs(maxAttempts);
  if (backoffMs > 0) {
    writeMemory(backoffKey, String(now + backoffMs), backoffMs);
  }
};

export const clearLoginFailures = async (input: { email: string; ip: string }) => {
  const redis = getRedisPublisher();
  const { userFailKey, pairFailKey, lockKey, backoffKey } = keyParts(input.email, input.ip);
  if (redis) {
    await redis.del(userFailKey, pairFailKey, lockKey, backoffKey);
    return;
  }
  if (isProductionRuntime()) {
    throw new Error("redisUnavailable");
  }
  deleteMemory(userFailKey, pairFailKey, lockKey, backoffKey);
};
