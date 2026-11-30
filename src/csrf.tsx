// CSRF protection for the HTML forms: double-submit cookie + hidden field.
import { createMiddleware } from "hono/factory";
import { getCookie, setCookie } from "hono/cookie";
import { nanoid } from "nanoid";
import type { Context } from "hono";

const COOKIE = "csrf";

// one token per browser; httpOnly because only the server needs to render it
export function csrfToken(c: Context) {
    let token = getCookie(c, COOKIE);
    if (!token) {
        token = nanoid();
        setCookie(c, COOKIE, token, {
            httpOnly: true,
            sameSite: "Lax",
            path: "/",
        });
    }
    return token;
}

export const CsrfInput = (props: { token: string }) => (
    <input type="hidden" name="csrf" value={props.token} />
);

// mounted on the HTML routers; the API uses Bearer tokens, which CSRF can't ride
export const csrfCheck = createMiddleware(async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") {
        return await next();
    }

    const token = getCookie(c, COOKIE);
    const body = await c.req.parseBody();

    if (!token || body.csrf !== token) {
        return c.render(
            <p>Invalid or missing CSRF token. Go back and try again.</p>,
            403,
        );
    }

    await next();
});
