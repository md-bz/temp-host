import "./setup";
import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import * as argon2 from "argon2";
import { eq } from "drizzle-orm";
import {
    accountSummary,
    createInvite,
    deleteOwnFile,
    deleteOwnText,
    deleteUserContent,
    listUserFiles,
    listUserTexts,
    listUsers,
    loginUser,
    registerUser,
    revokeInvite,
    setQuota,
    setTextLimit,
    toggleBlock,
    toggleSignups,
    unlockFile,
    unlockText,
    updateAccount,
} from "../src/account";
import { canAccessFile, saveFile, saveText, setSignupsRestricted } from "../src/helper";
import { db } from "../src/db/db";
import { files, invites, texts, users } from "../src/db/schema";
import {
    captcha,
    expectHttpError,
    makeUser,
    signupUser,
} from "./util";

beforeAll(async () => {
    await setSignupsRestricted(false);
});

describe("registration", () => {
    test("requires fields and a valid captcha", async () => {
        await expectHttpError(
            registerUser({}),
            400,
            "Name, email and password are required",
        );

        const cap = await captcha();
        await expectHttpError(
            registerUser({
                name: "A",
                email: "a@test.local",
                password: "pw",
                ...cap,
                captchaText: "wrong",
            }),
            400,
            "Invalid or expired captcha",
        );
    });

    test("creates a user with a hashed password and rejects duplicate emails", async () => {
        const user = await signupUser({ password: "secret" });

        expect(user.password).not.toBe("secret");
        expect(await argon2.verify(user.password, "secret")).toBe(true);

        await expectHttpError(
            registerUser({
                name: "Dup",
                email: user.email,
                password: "secret",
                ...(await captcha()),
            }),
            400,
            "Email already exists",
        );
    });

    test("normalizes emails to lowercase and rejects case-variant duplicates", async () => {
        const typed = `Mixed-${Date.now()}@Test.Local`;
        const user = await signupUser({ email: `  ${typed}  ` });
        expect(user.email).toBe(typed.toLowerCase());

        await expectHttpError(
            registerUser({
                name: "Dup",
                email: typed.toUpperCase(),
                password: "secret",
                ...(await captcha()),
            }),
            400,
            "Email already exists",
        );
    });

    test("restricted signups need a fresh one-time invite", async () => {
        await setSignupsRestricted(true);
        try {
            const { code } = await createInvite();
            const email = `invited-${Date.now()}@test.local`;
            const body = { name: "Invited", email, password: "pw" };

            await expectHttpError(
                registerUser({ ...body, ...(await captcha()) }),
                400,
                "Invalid or used invite code",
            );

            const user = await registerUser({
                ...body,
                inviteCode: code,
                ...(await captcha()),
            });
            const invite = await db
                .select()
                .from(invites)
                .where(eq(invites.code, code))
                .get();
            expect(invite?.usedAt).toBeTruthy();
            expect(invite?.usedBy).toBe(user.id);

            // a used code can't be reused
            await expectHttpError(
                registerUser({
                    name: "Again",
                    email: `again-${Date.now()}@test.local`,
                    password: "pw",
                    inviteCode: code,
                    ...(await captcha()),
                }),
                400,
                "Invalid or used invite code",
            );
        } finally {
            await setSignupsRestricted(false);
        }
    });
});

describe("login", () => {
    test("rejects a wrong password and accepts the right one", async () => {
        const user = await signupUser({ password: "right" });

        await expectHttpError(
            loginUser({
                email: user.email,
                password: "wrong",
                ...(await captcha()),
            }),
            401,
            "Invalid email or password",
        );

        const loggedIn = await loginUser({
            email: user.email,
            password: "right",
            ...(await captcha()),
        });
        expect(loggedIn.id).toBe(user.id);
    });

    test("matches emails case-insensitively", async () => {
        const user = await signupUser({
            email: `Case-${Date.now()}@Test.Local`,
            password: "secret",
        });

        const loggedIn = await loginUser({
            email: user.email.toUpperCase(),
            password: "secret",
            ...(await captcha()),
        });
        expect(loggedIn.id).toBe(user.id);
    });

    test("blocks users with a blocked_at timestamp", async () => {
        const user = await signupUser();
        await db
            .update(users)
            .set({ blockedAt: Date.now() })
            .where(eq(users.id, user.id));

        await expectHttpError(
            loginUser({
                email: user.email,
                password: "secret",
                ...(await captcha()),
            }),
            403,
            "Your account has been blocked",
        );
    });
});

describe("updateAccount", () => {
    test("name-only change needs no password", async () => {
        const user = await signupUser();
        const updated = await updateAccount(user, { name: "Renamed" });
        expect(updated.name).toBe("Renamed");
    });

    test("email and password changes require the current password", async () => {
        const user = await signupUser({ password: "current" });
        const email = `Changed-${Date.now()}@Test.Local`;

        await expectHttpError(
            updateAccount(user, { email, currentPassword: "wrong" }),
            403,
            "Current password is incorrect",
        );

        const updated = await updateAccount(user, {
            email,
            currentPassword: "current",
        });
        expect(updated.email).toBe(email.toLowerCase());

        const withPassword = await updateAccount(
            (await db.select().from(users).where(eq(users.id, user.id)).get())!,
            { newPassword: "newpass", currentPassword: "current" },
        );
        expect(
            await argon2.verify(withPassword.password, "newpass"),
        ).toBe(true);

        const loggedIn = await loginUser({
            email: email.toUpperCase(),
            password: "newpass",
            ...(await captcha()),
        });
        expect(loggedIn.id).toBe(user.id);
    });

    test("rejects an email another user already has", async () => {
        const [first, second] = [await signupUser(), await signupUser()];

        await expectHttpError(
            updateAccount(second, {
                email: first.email.toUpperCase(),
                currentPassword: "secret",
            }),
            400,
            "Email already exists",
        );
    });
});

describe("admin limits", () => {
    test("setQuota stores bytes and clears to the default", async () => {
        const user = await makeUser();

        expect(await setQuota(user.id, "50")).toBe(50 * 1024 * 1024);
        expect(await setQuota(user.id, 2)).toBe(2 * 1024 * 1024);
        expect(await setQuota(user.id, "")).toBeNull();
        expect(await setQuota(user.id, "junk")).toBeNull();
    });

    test("setTextLimit stores a rounded count and clears to the default", async () => {
        const user = await makeUser();

        expect(await setTextLimit(user.id, "7")).toBe(7);
        expect(await setTextLimit(user.id, 2.6)).toBe(3);
        expect(await setTextLimit(user.id, "")).toBeNull();
    });

    test("toggleBlock ignores self and missing users", async () => {
        const [admin, target] = [await makeUser(), await makeUser()];

        expect(await toggleBlock(admin.id, admin.id)).toBeUndefined();
        expect(await toggleBlock(admin.id, 999_999)).toBeUndefined();
        expect(await toggleBlock(admin.id, target.id)).toBe(true);
        expect(await toggleBlock(admin.id, target.id)).toBe(false);
    });

    test("listUsers filters by name/email and paginates", async () => {
        const user = await makeUser({ name: "Findable Person" });

        const found = await listUsers("Findable", 1);
        expect(found.rows.some((row) => row.id === user.id)).toBe(true);
        expect(found.total).toBeGreaterThanOrEqual(1);

        const nothing = await listUsers("no-such-user-anywhere", 1);
        expect(nothing.total).toBe(0);
        expect(nothing.pages).toBe(1);
    });

    test("deleteUserContent removes files and texts", async () => {
        const user = await makeUser();
        await saveFile({ file: new File(["x"], "bulk.txt") }, user.id);
        await saveText({ content: "bulk text" }, user.id);

        expect(await deleteUserContent("files", user.id)).toBe(1);
        expect(await deleteUserContent("texts", user.id)).toBe(1);
        expect(await deleteUserContent("nope", user.id)).toBeUndefined();
    });

    test("revokeInvite only removes unused codes", async () => {
        const { id } = await createInvite();
        expect(await revokeInvite(id)).toBe(true);
        expect(await revokeInvite(id)).toBe(false);
    });

    test("toggleSignups flips the setting", async () => {
        const before = await toggleSignups();
        expect(await toggleSignups()).toBe(!before);
    });
});

describe("own content", () => {
    test("deleteOwnFile only deletes the owner's file", async () => {
        const [owner, other] = [await makeUser(), await makeUser()];
        const url = await saveFile({ file: new File(["x"], "own.txt") }, owner.id);
        const file = await db.select().from(files).where(eq(files.url, url)).get();

        expect(await deleteOwnFile(other.id, url)).toBe(false);
        expect(existsSync(file!.storagePath)).toBe(true);

        expect(await deleteOwnFile(owner.id, file!.id)).toBe(true);
        expect(existsSync(file!.storagePath)).toBe(false);
    });

    test("deleteOwnText only deletes the owner's text", async () => {
        const [owner, other] = [await makeUser(), await makeUser()];
        const url = await saveText({ content: "mine" }, owner.id);
        const text = await db.select().from(texts).where(eq(texts.url, url)).get();

        expect(await deleteOwnText(other.id, url)).toBe(false);
        expect(await deleteOwnText(owner.id, text!.id)).toBe(true);
        expect(await db.select().from(texts).where(eq(texts.id, text!.id)).all()).toEqual([]);
    });

    test("lists page, clamp and search", async () => {
        const user = await makeUser();
        for (const name of ["alpha.txt", "beta.txt", "gamma.txt"]) {
            await saveFile({ file: new File(["a"], name) }, user.id);
        }
        await db.insert(files).values(
            Array.from({ length: 18 }, (_, i) => ({
                filename: `extra-${i}.txt`,
                size: 1,
                storagePath: `files/extra-${i}`,
                expiresAt: Date.now() + 60_000,
                url: `extra-${i}-${Date.now()}`,
                userId: user.id,
            })),
        );

        const first = await listUserFiles(user.id, 1);
        expect(first.total).toBe(21);
        expect(first.pages).toBe(2);
        expect(first.rows.length).toBe(20);

        const last = await listUserFiles(user.id, 99);
        expect(last.page).toBe(2);
        expect(last.rows.length).toBe(1);

        const search = await listUserFiles(user.id, 1, "beta");
        expect(search.total).toBe(1);
        expect(search.owned).toBe(21);
    });

    test("text lists clamp out-of-range pages", async () => {
        const user = await makeUser();
        await db.insert(texts).values(
            Array.from({ length: 21 }, (_, i) => ({
                content: `text-${i}`,
                url: `text-${i}-${Date.now()}`,
                expiresAt: Date.now() + 60_000,
                userId: user.id,
            })),
        );

        const list = await listUserTexts(user.id, 99);
        expect(list.total).toBe(21);
        expect(list.pages).toBe(2);
        expect(list.page).toBe(2);
        expect(list.rows.length).toBe(1);
    });
});

describe("accountSummary", () => {
    test("sums storage and counts texts, with env defaults", async () => {
        const user = await makeUser();
        await saveFile({ file: new File(["12345"], "sum.txt") }, user.id);
        await saveText({ content: "a" }, user.id);
        await saveText({ content: "b" }, user.id);

        const summary = await accountSummary(user);
        expect(summary.storageUsed).toBe(5);
        expect(summary.texts).toBe(2);
        expect(summary.storageQuota).toBe(Infinity);
        expect(summary.textLimit).toBe(Infinity);
    });
});

describe("unlocking", () => {
    test("a public text needs no captcha", async () => {
        const url = await saveText({ content: "public" });
        expect((await unlockText(url, {})).content).toBe("public");
    });

    test("a locked text checks captcha, then password", async () => {
        const url = await saveText({ content: "locked", password: "pw" });

        await expectHttpError(
            unlockText(url, { password: "pw", ...(await captcha()), captchaText: "wrong" }),
            403,
            "Wrong captcha",
        );
        await expectHttpError(
            unlockText(url, { password: "nope", ...(await captcha()) }),
            403,
            "Wrong password",
        );

        const text = await unlockText(url, {
            password: "pw",
            ...(await captcha()),
        });
        expect(text.content).toBe("locked");
    });

    test("a locked file returns a working access token", async () => {
        const url = await saveFile({
            file: new File(["download"], "locked.txt"),
            password: "pw",
        });

        await expectHttpError(
            unlockFile(url, { password: "pw", ...(await captcha()), captchaText: "wrong" }),
            403,
        );

        const { access } = await unlockFile(url, {
            password: "pw",
            ...(await captcha()),
        });
        expect(access).toBeTruthy();

        const file = await db.select().from(files).where(eq(files.url, url)).get();
        expect(await canAccessFile(file!, access!)).toBe(true);
    });

    test("a public file needs no unlock", async () => {
        const url = await saveFile({ file: new File(["x"], "public.txt") });
        expect((await unlockFile(url, {})).access).toBeNull();
    });
});
