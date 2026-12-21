import RedisStore, { RedisReply } from "rate-limit-redis";
import { rateLimiter, Store } from "hono-rate-limiter";
import { toUnixDate } from "./helper";
import { createMiddleware } from "hono/factory";
import { redisClient } from "./db/redis";
import { getConnInfo } from "hono/bun";
import { isIP } from "node:net";

const store = new RedisStore({
    sendCommand: (...args) => {
        //@ts-ignore
        return redisClient.call(...args) as Promise<RedisReply>;
    },
}) as unknown as Store;

export const ipRateLimitKey = (c: any) => {
    if (process.env.TRUST_PROXY === "true") {
        // first entry is the client; only trust it when a proxy sets the header
        const forwarded = c.req
            .header("x-forwarded-for")
            ?.split(",")[0]
            ?.trim();
        if (forwarded && isIP(forwarded)) return forwarded;
    }

    try {
        return getConnInfo(c).remote.address ?? "unknown";
    } catch {
        // app.request() in tests has no Bun server behind it
        return "unknown";
    }
};

export const rateLimitKey = (c: any) => {
    const jwt = c.get("jwtPayload");
    if (jwt) {
        return jwt.id;
    }

    // anonymous requests share one bucket per client IP
    return ipRateLimitKey(c);
};

const createLimiter = (
    type: "json" | "html",
    keyGenerator: (c: any) => string,
) =>
    process.env.RATE_LIMIT_SKIP === "true"
        ? createMiddleware((_, next) => next())
        : rateLimiter({
              windowMs: toUnixDate(process.env.RATE_LIMIT_WINDOW || "15m"),
              limit: process.env.RATE_LIMIT_COUNT
                  ? Number(process.env.RATE_LIMIT_COUNT)
                  : 10,
              handler: (c) => {
                  if (type === "html")
                      return c.render(
                          <h2>Too many requests, please try again later.</h2>,
                          429,
                      );
                  return c.json(
                      { error: "Too many requests, please try again later." },
                      429,
                  );
              },
              keyGenerator,
              store,
          });

export const limiter = (type: "json" | "html" = "html") =>
    createLimiter(type, (c) => String(rateLimitKey(c)));

// unauthenticated routes (login, signup, captcha, unlock) key by IP
export const ipLimiter = (type: "json" | "html" = "html") =>
    createLimiter(type, ipRateLimitKey);
