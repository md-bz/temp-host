import "./setup";
import { describe, expect, test } from "bun:test";
import { ipRateLimitKey, rateLimitKey } from "../src/ratelimter";

const ctx = (payload?: { id: number }, headers: Record<string, string> = {}) =>
    ({
        get: () => payload,
        env: {},
        req: {
            raw: new Request("http://localhost/"),
            header: (name: string) => headers[name.toLowerCase()],
        },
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

    test("trusted proxy uses the first X-Forwarded-For IP", () => {
        process.env.TRUST_PROXY = "true";
        try {
            const headers = { "x-forwarded-for": "203.0.113.9, 10.0.0.1" };
            expect(ipRateLimitKey(ctx(undefined, headers))).toBe("203.0.113.9");
            // junk stays out of the Redis key and falls back to the socket
            expect(
                ipRateLimitKey(ctx(undefined, { "x-forwarded-for": "nope" })),
            ).toBe("unknown");
        } finally {
            delete process.env.TRUST_PROXY;
        }
    });

    test("X-Forwarded-For is ignored unless the proxy is trusted", () => {
        const headers = { "x-forwarded-for": "203.0.113.9" };
        expect(ipRateLimitKey(ctx(undefined, headers))).toBe("unknown");
    });
});
