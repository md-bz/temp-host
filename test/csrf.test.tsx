import "./setup";
import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { CsrfInput, csrfCheck, csrfToken } from "../src/csrf";
import { authRouter } from "../src/auth";

const app = new Hono();
app.use(async (c, next) => {
    c.setRenderer((content, status) => c.html(<>{content}</>, status));
    await next();
});
app.get("/form", (c) =>
    c.render(
        <form method="post">
            <CsrfInput token={csrfToken(c)} />
        </form>,
    ),
);
app.post("/submit", csrfCheck, async (c) =>
    c.text(String((await c.req.parseBody()).csrf)),
);

// the real auth router needs the app's renderer to render 403 pages
const authApp = () => {
    const base = new Hono();
    base.use(async (c, next) => {
        c.setRenderer((content, status) => c.html(<>{content}</>, status));
        await next();
    });
    base.route("/auth", authRouter);
    return base;
};

const csrfCookie = (res: Response) =>
    res.headers.get("set-cookie")?.match(/csrf=([^;]+)/)?.[1];

describe("csrf", () => {
    test("a GET renders a hidden field matching a fresh httpOnly cookie", async () => {
        const res = await app.request("/form");
        const token = csrfCookie(res);

        expect(res.status).toBe(200);
        expect(token).toBeTruthy();
        expect(res.headers.get("set-cookie")).toContain("HttpOnly");
        expect(await res.text()).toContain(`value="${token}"`);
    });

    test("the existing cookie is reused instead of replaced", async () => {
        const token = csrfCookie(await app.request("/form"))!;
        const res = await app.request("/form", {
            headers: { cookie: `csrf=${token}` },
        });

        expect(csrfCookie(res)).toBeUndefined();
        expect(await res.text()).toContain(`value="${token}"`);
    });

    test("a matching cookie and field pass and leave the body readable", async () => {
        const token = csrfCookie(await app.request("/form"))!;
        const res = await app.request("/submit", {
            method: "POST",
            headers: { cookie: `csrf=${token}` },
            body: new URLSearchParams({ csrf: token }),
        });

        expect(res.status).toBe(200);
        expect(await res.text()).toBe(token);
    });

    test("a missing cookie or a wrong field is 403", async () => {
        const token = csrfCookie(await app.request("/form"))!;

        const noCookie = await app.request("/submit", {
            method: "POST",
            body: new URLSearchParams({ csrf: token }),
        });
        expect(noCookie.status).toBe(403);

        const wrong = await app.request("/submit", {
            method: "POST",
            headers: { cookie: `csrf=${token}` },
            body: new URLSearchParams({ csrf: `${token}-wrong` }),
        });
        expect(wrong.status).toBe(403);

        const none = await app.request("/submit", { method: "POST" });
        expect(none.status).toBe(403);
    });

    test("the auth router is protected but still serves its forms", async () => {
        const base = authApp();

        const form = await base.request("/auth/login");
        const token = csrfCookie(form)!;
        expect(form.status).toBe(200);
        expect(await form.text()).toContain('name="csrf"');

        const blocked = await base.request("/auth/login", {
            method: "POST",
            headers: { cookie: `csrf=${token}` },
            body: new URLSearchParams({ email: "a@b.c", password: "x" }),
        });
        expect(blocked.status).toBe(403);

        // passes the csrf gate, then fails normal validation
        const allowed = await base.request("/auth/login", {
            method: "POST",
            headers: { cookie: `csrf=${token}` },
            body: new URLSearchParams({ csrf: token, email: "a@b.c" }),
        });
        expect(allowed.status).toBe(400);
    });

    test("logout is POST-only and needs the token", async () => {
        const base = authApp();
        const token = csrfCookie(await base.request("/auth/login"))!;

        expect((await base.request("/auth/logout")).status).toBe(404);

        const noToken = await base.request("/auth/logout", {
            method: "POST",
        });
        expect(noToken.status).toBe(403);

        const ok = await base.request("/auth/logout", {
            method: "POST",
            headers: { cookie: `csrf=${token}` },
            body: new URLSearchParams({ csrf: token }),
        });
        expect(ok.status).toBe(302);
        expect(ok.headers.get("location")).toBe("/auth/login");
        expect(ok.headers.get("set-cookie")).toContain("token=");
    });
});
