import "./setup";
import { describe, expect, test } from "bun:test";
import { ipRateLimitKey, rateLimitKey } from "../src/ratelimter";

const ctx = (payload?: { id: number }) =>
    ({
        get: () => payload,
        env: {},
        req: { raw: new Request("http://localhost/") },
    }) as any;

describe("rateLimitKey", () => {
    test("authenticated requests are keyed by user id", () => {
        expect(rateLimitKey(ctx({ id: 7 }))).toBe(7);
    });

    test("anonymous requests fall back when there is no client IP", () => {
        expect(rateLimitKey(ctx())).toBe("unknown");
    });

    test("ip key ignores an authenticated payload", () => {
        expect(ipRateLimitKey(ctx({ id: 7 }))).toBe("unknown");
    });
});
