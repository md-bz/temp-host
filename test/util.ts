// Small helpers shared by the test files.
import { expect } from "bun:test";
import { db } from "../src/db/db";
import { users } from "../src/db/schema";
import { generateCaptcha } from "../src/captcha";
import { registerUser } from "../src/account";
import { HttpError } from "../src/helper";
import { captchaStore } from "./setup";
import { ContentfulStatusCode } from "hono/utils/http-status";

let seq = 0;
const uniqueEmail = () => `user${++seq}-${Date.now()}@test.local`;

export async function makeUser(extra: Partial<typeof users.$inferInsert> = {}) {
    const [user] = await db
        .insert(users)
        .values({
            name: "Test User",
            email: uniqueEmail(),
            password: "hash",
            ...extra,
        })
        .returning();
    return user;
}

// the captcha answer the fake Redis stored
export async function captcha() {
    const { id } = await generateCaptcha();
    return {
        captchaId: id,
        captchaText: captchaStore.get(`captcha:${id}`)!,
    };
}

export async function signupUser(
    extra: { name?: string; email?: string; password?: string } = {},
) {
    return await registerUser({
        name: "Test User",
        email: uniqueEmail(),
        password: "secret",
        ...(await captcha()),
        ...extra,
    });
}

export async function expectHttpError(
    promise: Promise<unknown>,
    status: ContentfulStatusCode,
    message?: string,
) {
    try {
        await promise;
    } catch (error) {
        expect(error).toBeInstanceOf(HttpError);
        expect((error as HttpError).status).toBe(status);
        if (message) expect((error as HttpError).message).toBe(message);
        return;
    }
    throw new Error(`expected an HttpError (${status})`);
}
