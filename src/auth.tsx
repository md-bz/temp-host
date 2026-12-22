import { Hono } from "hono";
import { verify } from "hono/jwt";
import { eq, sql } from "drizzle-orm";
import * as argon2 from "argon2";
import { db } from "./db/db";
import { users } from "./db/schema";
import { HttpError, signupsRestricted } from "./helper";
import { setCookie, deleteCookie } from "hono/cookie";
import { sessionCookieOptions } from "./cookies";
import { createMiddleware } from "hono/factory";
import { generateCaptcha } from "./captcha";
import { CsrfInput, csrfCheck, csrfToken } from "./csrf";
import {
    jwtSecret,
    loginUser,
    normalizeEmail,
    registerUser,
    sessionSeconds,
    signToken,
} from "./account";
import { htmlForm, loginSchema, signupSchema } from "./validation";
import { ipLimiter } from "./ratelimter";

export const authRouter = new Hono();

authRouter.use(csrfCheck);

// Signup form
authRouter.get("/signup", ipLimiter(), async (c) => {
    const { id, buffer } = await generateCaptcha();
    const restricted = await signupsRestricted();

    return c.render(
        <article class="card">
            <header style="text-align:center">
                <h4>Welcome, signup</h4>
            </header>
            <form action="/auth/signup" method="post">
                <CsrfInput token={csrfToken(c)} />
                {restricted && (
                    <label>
                        Invite code{" "}
                        <input type="text" name="inviteCode" required />
                    </label>
                )}
                <label>
                    Name <input type="text" name="name" required />
                </label>
                <label>
                    Email <input type="email" name="email" required />
                </label>
                <label>
                    Password <input type="password" name="password" required />
                </label>
                <input type="hidden" name="captchaId" value={id} />
                <img
                    class="captcha"
                    src={`data:image/png;base64,${buffer.toString("base64")}`}
                    alt="captcha"
                />
                <label>
                    Enter Captcha{" "}
                    <input
                        type="text"
                        name="captchaText"
                        required
                        autoComplete="off"
                    />
                </label>
                <button type="submit" class="btn">
                    Signup
                </button>
            </form>
            <div style="text-align:center">
                <small>
                    already have an account? <a href="/auth/login">login</a>
                </small>
            </div>
        </article>,
    );
});

// Signup handler
authRouter.post("/signup", ipLimiter(), htmlForm(signupSchema), async (c) => {
    const body = await c.req.parseBody();

    try {
        await registerUser(body);
    } catch (error) {
        if (error instanceof HttpError) {
            return c.render(
                <article>
                    <h2>{error.message}</h2>
                    <a href="/auth/signup">Try again</a>
                </article>,
                error.status,
            );
        }
        throw error;
    }

    return c.render(
        <article>
            <h2>User created successfully</h2>
            <a href="/auth/login">Login now</a>
        </article>,
        201,
    );
});

// Login form
authRouter.get("/login", ipLimiter(), async (c) => {
    const { id, buffer } = await generateCaptcha();

    return c.render(
        <article class="card">
            <header style="text-align:center">
                <h4>Welcome back, Login</h4>
            </header>
            <form action="/auth/login" method="post">
                <CsrfInput token={csrfToken(c)} />
                <label>
                    Email <input type="email" name="email" required />
                </label>
                <label>
                    Password <input type="password" name="password" required />
                </label>
                <input type="hidden" name="captchaId" value={id} />
                <img
                    class="captcha"
                    src={`data:image/png;base64,${buffer.toString("base64")}`}
                    alt="captcha"
                />
                <label>
                    Enter Captcha{" "}
                    <input
                        type="text"
                        name="captchaText"
                        required
                        autoComplete="off"
                    />
                </label>
                <button type="submit" class="btn">
                    Login
                </button>
            </form>
            <div style="text-align:center">
                <small>
                    don't have an account? <a href="/auth/signup">signup</a>
                </small>
            </div>
        </article>,
    );
});

// Login handler
authRouter.post("/login", ipLimiter(), htmlForm(loginSchema), async (c) => {
    const body = await c.req.parseBody();

    try {
        const user = await loginUser(body);

        setCookie(c, "token", await signToken(user.id), {
            expires: new Date(Date.now() + sessionSeconds * 1000),
            ...sessionCookieOptions,
        });
        return c.redirect("/", 301);
    } catch (error) {
        if (error instanceof HttpError) {
            return c.render(
                <article>
                    <h2>{error.message}</h2>
                    {error.status !== 403 && (
                        <a href="/auth/login">Try again</a>
                    )}
                </article>,
                error.status,
            );
        }
        throw error;
    }
});

authRouter.post("/logout", (c) => {
    deleteCookie(c, "token");
    return c.redirect("/auth/login", 302);
});

const skipAuth = process.env.SKIP_AUTH === "true";

const cookieToken = (c: any) =>
    c.req
        .header("Cookie")
        ?.split(";")
        .find((x: string) => x.trim().startsWith("token="))
        ?.split("=")[1];

async function userFromToken(token?: string) {
    if (!token) return;
    try {
        const payload = await verify(token, jwtSecret);
        // tokens issued before expiry existed stay valid forever, so reject them
        if (!payload.exp) return;
        return await db
            .select()
            .from(users)
            .where(eq(users.id, payload.id as number))
            .get();
    } catch {
        return;
    }
}

export const htmlAuth = createMiddleware(async (c, next) => {
    if (skipAuth) return await next();

    const user = await userFromToken(cookieToken(c));
    if (!user || user.blockedAt) {
        return c.redirect("/auth/login", 302);
    }

    c.set("jwtPayload", { id: user.id });
    await next();
});

const jsonSession = async (c: any) => {
    const token = c.req.header("Authorization")?.split("Bearer ")[1];
    if (!token) return c.json({ error: "No token" }, 401);

    const user = await userFromToken(token);
    if (!user) return c.json({ error: "Invalid token" }, 401);
    if (user.blockedAt) return c.json({ error: "Account blocked" }, 403);

    return user;
};

export const jsonAuth = createMiddleware(async (c, next) => {
    if (skipAuth) return await next();

    const session = await jsonSession(c);
    if (session instanceof Response) return session;

    c.set("jwtPayload", { id: session.id });
    await next();
});

export const adminJson = createMiddleware(async (c, next) => {
    if (skipAuth) return await next();

    const session = await jsonSession(c);
    if (session instanceof Response) return session;
    if (session.role !== "admin") {
        return c.json({ error: "Forbidden" }, 403);
    }

    c.set("jwtPayload", { id: session.id });
    await next();
});

export const adminAuth = createMiddleware(async (c, next) => {
    if (skipAuth) return await next();

    const user = await userFromToken(cookieToken(c));
    if (!user || user.blockedAt) {
        return c.redirect("/auth/login", 302);
    }
    if (user.role !== "admin") {
        return c.render(<h2>Forbidden</h2>, 403);
    }

    c.set("jwtPayload", { id: user.id });
    await next();
});

// promotes ADMIN_EMAIL to admin, creating the account if it doesn't exist
const adminEmail = normalizeEmail(process.env.ADMIN_EMAIL);
if (adminEmail) {
    const existing = await db
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${adminEmail}`)
        .get();

    if (!existing) {
        const adminPassword = process.env.ADMIN_PASSWORD;
        if (!adminPassword) {
            throw new Error("ADMIN_PASSWORD is not set");
        }
        await db.insert(users).values({
            name: "Admin",
            email: adminEmail,
            password: await argon2.hash(adminPassword),
            role: "admin",
        });
    } else if (existing.role !== "admin") {
        await db
            .update(users)
            .set({ role: "admin" })
            .where(eq(users.id, existing.id));
    }
}
