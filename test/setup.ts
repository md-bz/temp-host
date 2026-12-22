// Shared test setup: temp DB + upload dir, in-memory Redis, deterministic env.
// Imported first by every test file (Bun caches the module across files).
import { mock } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "tmp");
// left behind on a failed run, so start every run clean
rmSync(root, { recursive: true, force: true });
mkdirSync(join(root, "files"), { recursive: true });
process.chdir(root);

process.env.DATABASE_URL = `file:${join(root, "test.sqlite")}`;
process.env.JWT_SECRET = "test-secret";
process.env.REDIS_URL = "redis://127.0.0.1:6399";
// keep cookie/env-dependent code in dev mode regardless of the caller's shell
process.env.NODE_ENV = "test";
// the fake Redis doesn't run rate-limit-redis' Lua scripts (rateLimitKey has its own unit test)
process.env.RATE_LIMIT_SKIP = "true";
delete process.env.TRUST_PROXY;
// unlimited defaults; individual tests set per-user quotas/limits
delete process.env.DEFAULT_STORAGE_QUOTA;
delete process.env.MAX_TEXTS_PER_USER;
process.env.MAX_AGE = "1d";
delete process.env.PAGE_SIZE;

// keep tests on local storage even if the developer's .env configures S3
for (const key of [
    "S3_BUCKET",
    "S3_ENDPOINT",
    "S3_REGION",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
    "S3_SESSION_TOKEN",
])
    delete process.env[key];

// captcha only needs get/set/del, so keep the tests hermetic instead of
// requiring a Redis server
export const captchaStore = new Map<string, string>();

class FakeRedis {
    async set(key: string, value: string) {
        captchaStore.set(key, value);
        return "OK";
    }
    async get(key: string) {
        return captchaStore.get(key) ?? null;
    }
    async del(key: string) {
        return captchaStore.delete(key) ? 1 : 0;
    }
    // rate-limit-redis loads its Lua scripts through ioredis' generic call()
    async call(_command: string, ..._args: unknown[]) {
        return "0";
    }
}

mock.module("ioredis", () => ({ default: FakeRedis }));

const schema = await import("../src/db/schema");
const { db } = await import("../src/db/db");
const { pushSQLiteSchema } = await import("drizzle-kit/api");

// build the schema straight from schema.ts, like `drizzle-kit push`
const { apply } = await pushSQLiteSchema(schema, db);
await apply();
