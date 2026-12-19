import "./setup";
import { beforeAll, describe, expect, test } from "bun:test";
import * as argon2 from "argon2";
import { api } from "../src/api";
import { signToken } from "../src/account";
import { setSignupsRestricted, signupsRestricted } from "../src/helper";
import { users } from "../src/db/schema";
import { captcha, makeUser } from "./util";

beforeAll(async () => {
    await setSignupsRestricted(false);
});

const auth = (token?: string): Record<string, string> => ({
    "content-type": "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
});

async function call(
    path: string,
    init: RequestInit = {},
): Promise<{ status: number; body: any; res: Response }> {
    const res = await api.request(path, init);
    const text = await res.text();
    let body = text;
    try {
        body = JSON.parse(text);
    } catch {}
    return { status: res.status, body, res };
}

const get = (path: string, token?: string) =>
    call(path, { headers: auth(token) });

const post = (path: string, body: unknown, token?: string) =>
    call(path, {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify(body),
    });

const del = (path: string, token?: string) =>
    call(path, { method: "DELETE", headers: auth(token) });

async function authedUser(extra: Partial<typeof users.$inferInsert> = {}) {
    const user = await makeUser(extra);
    return { user, token: await signToken(user.id) };
}

async function uploadFile(
    token: string,
    name = "hello.txt",
    content = "payload",
    password?: string,
) {
    const form = new FormData();
    form.append("file", new File([content], name));
    form.append("age", "1h");
    if (password) form.append("password", password);
    return call("/file", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form,
    });
}

const unlock = async (path: string) => {
    const cap = await captcha();
    return post(path, { password: "pw", ...cap });
};

describe("api auth", () => {
    test("captcha returns a usable PNG data URL", async () => {
        const { status, body } = await get("/auth/captcha");
        expect(status).toBe(200);
        expect(body.id).toBeString();
        expect(body.image).toStartWith("data:image/png;base64,");
    });

    test("signup creates a user and rejects duplicates and bad input", async () => {
        const email = `api-${Date.now()}@test.local`;
        const body = { name: "Api", email, password: "pw" };

        const created = await post("/auth/signup", {
            ...body,
            ...(await captcha()),
        });
        expect(created.status).toBe(201);
        expect(created.body.user.email).toBe(email);
        expect(created.body.user.password).toBeUndefined();

        const dup = await post("/auth/signup", {
            ...body,
            ...(await captcha()),
        });
        expect(dup.status).toBe(400);
        expect(dup.body.error).toBe("Email already exists");

        const invalid = await post("/auth/signup", { email: "nope" });
        expect(invalid.status).toBe(400);
        expect(invalid.body.error).toBeString();
    });

    test("login returns a token that works on /me", async () => {
        const { user } = await authedUser({
            password: await argon2.hash("secret"),
        });

        const wrong = await post("/auth/login", {
            email: user.email,
            password: "nope",
            ...(await captcha()),
        });
        expect(wrong.status).toBe(401);
        expect(wrong.body.error).toBe("Invalid email or password");

        const ok = await post("/auth/login", {
            email: user.email,
            password: "secret",
            ...(await captcha()),
        });
        expect(ok.status).toBe(200);
        expect(ok.body.token).toBeString();
        expect(ok.body.user.id).toBe(user.id);

        const me = await get("/me", ok.body.token);
        expect(me.status).toBe(200);
        expect(me.body.email).toBe(user.email);
    });

    test("malformed or non-object JSON is a JSON 400", async () => {
        const malformed = await call("/auth/login", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{",
        });
        expect(malformed.status).toBe(400);
        expect(malformed.body.error).toBeString();

        const array = await post("/auth/login", []);
        expect(array.status).toBe(400);
        expect(array.body.error).toContain("Invalid body");
    });

    test("logout answers ok and clears the cookie", async () => {
        const { status, body, res } = await post("/auth/logout", {});
        expect(status).toBe(200);
        expect(body).toEqual({ ok: true });
        expect(res.headers.get("set-cookie")).toContain("token=");
    });
});

describe("api files", () => {
    test("upload requires auth and returns a public share", async () => {
        const noAuth = await uploadFile("");
        expect(noAuth.status).toBe(401);
        expect(noAuth.body.error).toBe("No token");

        const { token } = await authedUser();
        const uploaded = await uploadFile(token, "hello.txt", "payload");
        expect(uploaded.status).toBe(200);
        expect(uploaded.body.url).toBeString();

        const info = await get(`/file/${uploaded.body.url}/info`);
        expect(info.status).toBe(200);
        expect(info.body.filename).toBe("hello.txt");
        expect(info.body.size).toBe(7);
        expect(info.body.locked).toBe(false);

        const download = await api.request(`/file/${uploaded.body.url}`);
        expect(download.status).toBe(200);
        expect(download.headers.get("content-length")).toBe("7");
        // avoid double-consuming in call(); read directly here
        expect(await download.text()).toBe("payload");
    });

    test("a hostile filename can't break or inject the download header", async () => {
        const { token } = await authedUser();
        const { body } = await uploadFile(
            token,
            'bad"name\r\nX-Evil: 1.txt',
            "payload",
        );

        const res = await api.request(`/file/${body.url}`);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("payload");

        // FormData percent-encodes the quote/CRLF in the multipart filename, and
        // the API re-encodes that for filename*, so nothing raw reaches the header
        expect(res.headers.get("content-disposition")).toBe(
            'attachment; filename="bad%22name%0D%0AX-Evil: 1.txt"; ' +
                "filename*=UTF-8''bad%2522name%250D%250AX-Evil%3A%201.txt",
        );
        expect(res.headers.get("x-evil")).toBeNull();
    });

    test("upload validation and quota errors are JSON", async () => {
        const { token } = await authedUser();

        const noFile = await call("/file", {
            method: "POST",
            headers: auth(token),
            body: new URLSearchParams({ age: "1h" }),
        });
        expect(noFile.status).toBe(400);
        expect(noFile.body.error).toBeString();

        const asJson = await post("/file", { age: "1h" }, token);
        expect(asJson.status).toBe(400);

        const { token: secondToken } = await authedUser({ storageQuota: 4 });
        const tooBig = await uploadFile(secondToken, "big.txt", "0123456789");
        expect(tooBig.status).toBe(413);
        expect(tooBig.body.error).toContain("storage quota exceeded");
    });

    test("locked files need password + captcha and an access token to download", async () => {
        const { token } = await authedUser();
        const { body } = await uploadFile(token, "secret.txt", "hidden", "pw");

        const info = await get(`/file/${body.url}/info`);
        expect(info.body.locked).toBe(true);

        const denied = await get(`/file/${body.url}`);
        expect(denied.status).toBe(401);
        expect(denied.body.error).toBe("password required");

        const badCaptcha = await post(`/file/${body.url}`, {
            password: "pw",
            ...(await captcha()),
            captchaText: "wrong",
        });
        expect(badCaptcha.status).toBe(403);
        expect(badCaptcha.body.error).toBe("Wrong captcha");

        const wrongPassword = await post(`/file/${body.url}`, {
            password: "nope",
            ...(await captcha()),
        });
        expect(wrongPassword.status).toBe(403);
        expect(wrongPassword.body.error).toBe("Wrong password");

        const unlocked = await unlock(`/file/${body.url}`);
        expect(unlocked.status).toBe(200);
        expect(unlocked.body.access).toBeString();

        const download = await api.request(
            `/file/${body.url}?access=${unlocked.body.access}`,
        );
        expect(download.status).toBe(200);
        expect(await download.text()).toBe("hidden");
    });

    test("only the owner can delete a file", async () => {
        const owner = await authedUser();
        const other = await authedUser();
        const { body } = await uploadFile(owner.token);

        const forbidden = await del(`/file/${body.url}`, other.token);
        expect(forbidden.status).toBe(404);
        expect(forbidden.body.error).toBe("file not found");

        const deleted = await del(`/file/${body.url}`, owner.token);
        expect(deleted.status).toBe(200);
        expect(deleted.body).toEqual({ deleted: true });

        const gone = await get(`/file/${body.url}/info`);
        expect(gone.status).toBe(404);
    });

    test("invalid ids are JSON 400s", async () => {
        const bad = await get("/file/bad!/info");
        expect(bad.status).toBe(400);
        expect(bad.body.error).toContain("Invalid id");

        const missing = await get("/file/missing-id/info");
        expect(missing.status).toBe(404);
        expect(missing.body.error).toBe("file not found or expired");
    });
});

describe("api texts", () => {
    test("create, read, lock and delete texts", async () => {
        const { token } = await authedUser();

        const noAuth = await post("/text", { content: "x" });
        expect(noAuth.status).toBe(401);

        const empty = await post("/text", { content: "" }, token);
        expect(empty.status).toBe(400);

        const created = await post("/text", { content: "hello" }, token);
        expect(created.status).toBe(200);
        expect(created.body.url).toBeString();

        const read = await get(`/text/${created.body.url}`);
        expect(read.status).toBe(200);
        expect(read.body.content).toBe("hello");
        expect(read.body.expiresAt).toBeNumber();

        const locked = await post(
            "/text",
            { content: "secret", password: "pw" },
            token,
        );
        const lockedRead = await get(`/text/${locked.body.url}`);
        expect(lockedRead.status).toBe(401);
        expect(lockedRead.body.error).toBe("password required");

        const unlocked = await unlock(`/text/${locked.body.url}`);
        expect(unlocked.status).toBe(200);
        expect(unlocked.body.content).toBe("secret");

        const other = await authedUser();
        const notOwner = await del(`/text/${created.body.url}`, other.token);
        expect(notOwner.status).toBe(404);

        const deleted = await del(`/text/${created.body.url}`, token);
        expect(deleted.body).toEqual({ deleted: true });

        const gone = await get(`/text/${created.body.url}`);
        expect(gone.status).toBe(404);
        expect(gone.body.error).toBe("text not found or expired");
    });
});

describe("api account", () => {
    test("requires a valid token and rejects blocked users", async () => {
        const noToken = await get("/me");
        expect(noToken.status).toBe(401);
        expect(noToken.body.error).toBe("No token");

        const bad = await get("/me", "not-a-token");
        expect(bad.status).toBe(401);
        expect(bad.body.error).toBe("Invalid token");

        const { token } = await authedUser({ blockedAt: Date.now() });
        const blocked = await get("/me", token);
        expect(blocked.status).toBe(403);
        expect(blocked.body.error).toBe("Account blocked");
    });

    test("/me summarises the account and /me POST edits it", async () => {
        const { token } = await authedUser({
            password: await argon2.hash("current"),
        });
        await uploadFile(token, "sum.txt", "12345");
        await post("/text", { content: "a" }, token);

        const me = await get("/me", token);
        expect(me.status).toBe(200);
        expect(me.body.storage).toEqual({ used: 5, quota: null });
        expect(me.body.texts).toEqual({ count: 1, limit: null });

        const renamed = await post("/me", { name: "Renamed" }, token);
        expect(renamed.status).toBe(200);
        expect(renamed.body.user.name).toBe("Renamed");

        const wrong = await post(
            "/me",
            { email: "new@test.local", currentPassword: "wrong" },
            token,
        );
        expect(wrong.status).toBe(403);
        expect(wrong.body.error).toBe("Current password is incorrect");

        const email = `changed-${Date.now()}@test.local`;
        const changed = await post(
            "/me",
            { email, currentPassword: "current" },
            token,
        );
        expect(changed.status).toBe(200);
        expect(changed.body.user.email).toBe(email);
    });

    test("lists own files and texts with search and validation", async () => {
        const { token } = await authedUser();
        await uploadFile(token, "alpha.txt");
        await uploadFile(token, "beta.txt", "payload", "pw");
        await post("/text", { content: "one", password: "pw" }, token);

        const files = await get("/me/files", token);
        expect(files.status).toBe(200);
        expect(files.body.total).toBe(2);
        expect(files.body.owned).toBe(2);
        const beta = files.body.files.find(
            (f: any) => f.filename === "beta.txt",
        );
        expect(beta.locked).toBe(true);

        const search = await get("/me/files?q=alpha", token);
        expect(search.body.files.map((f: any) => f.filename)).toEqual([
            "alpha.txt",
        ]);

        const texts = await get("/me/texts", token);
        expect(texts.status).toBe(200);
        expect(texts.body.total).toBe(1);
        expect(texts.body.texts[0].locked).toBe(true);

        expect((await get("/me/files?page=nope", token)).status).toBe(400);
        expect((await get("/me/texts?page=x", token)).status).toBe(400);
    });

    test("DELETE /me/files removes all of the user's files", async () => {
        const { token } = await authedUser();
        await uploadFile(token, "one.txt");
        await uploadFile(token, "two.txt");

        const res = await del("/me/files", token);
        expect(res.status).toBe(200);
        expect(res.body.deleted).toBe(2);

        const after = await get("/me/files", token);
        expect(after.body.total).toBe(0);
    });
});

describe("api admin", () => {
    test("non-admins and anonymous users are rejected", async () => {
        const { token } = await authedUser();

        expect((await get("/admin/users")).status).toBe(401);
        const forbidden = await get("/admin/users", token);
        expect(forbidden.status).toBe(403);
        expect(forbidden.body.error).toBe("Forbidden");
    });

    test("lists users and sets quota and text limit", async () => {
        const { token } = await authedUser({ role: "admin" });
        const target = await authedUser();

        const list = await get("/admin/users?q=Test", token);
        expect(list.status).toBe(200);
        expect(list.body.users.some((u: any) => u.id === target.user.id)).toBe(
            true,
        );

        const quota = await post(
            `/admin/users/${target.user.id}/quota`,
            { mb: 50 },
            token,
        );
        expect(quota.status).toBe(200);
        expect(quota.body.storageQuota).toBe(50 * 1024 * 1024);

        const cleared = await post(
            `/admin/users/${target.user.id}/quota`,
            { mb: "" },
            token,
        );
        expect(cleared.body.storageQuota).toBeNull();

        const bad = await post(
            `/admin/users/${target.user.id}/quota`,
            { mb: "junk" },
            token,
        );
        expect(bad.status).toBe(400);

        const limit = await post(
            `/admin/users/${target.user.id}/text-limit`,
            { limit: 3 },
            token,
        );
        expect(limit.body.textLimit).toBe(3);
    });

    test("blocking a user invalidates their token, with self/missing guards", async () => {
        const { user: admin, token } = await authedUser({ role: "admin" });
        const target = await authedUser();

        const blocked = await post(
            `/admin/users/${target.user.id}/block`,
            {},
            token,
        );
        expect(blocked.body).toEqual({ blocked: true });

        const denied = await get("/me", target.token);
        expect(denied.status).toBe(403);
        expect(denied.body.error).toBe("Account blocked");

        const self = await post(`/admin/users/${admin.id}/block`, {}, token);
        expect(self.status).toBe(400);
        expect(self.body.error).toBe("cannot block yourself");

        const missing = await post("/admin/users/999999/block", {}, token);
        expect(missing.status).toBe(404);
        expect(missing.body.error).toBe("user not found");

        const unblocked = await post(
            `/admin/users/${target.user.id}/block`,
            {},
            token,
        );
        expect(unblocked.body).toEqual({ blocked: false });
    });

    test("deletes a user's files and texts", async () => {
        const { token } = await authedUser({ role: "admin" });
        const target = await authedUser();
        await uploadFile(target.token);
        await post("/text", { content: "bye" }, target.token);

        const files = await del(`/admin/users/${target.user.id}/files`, token);
        expect(files.body.deleted).toBe(1);

        const texts = await del(`/admin/users/${target.user.id}/texts`, token);
        expect(texts.body.deleted).toBe(1);

        const after = await get("/me/files", target.token);
        expect(after.body.total).toBe(0);
    });

    test("toggles signups and manages invites", async () => {
        const { token } = await authedUser({ role: "admin" });
        const before = await signupsRestricted();

        const toggled = await post("/admin/signups", {}, token);
        expect(toggled.status).toBe(200);
        expect(toggled.body.restricted).toBe(!before);

        // restore for the rest of the suite
        await post("/admin/signups", {}, token);
        expect(await signupsRestricted()).toBe(before);

        const created = await post("/admin/invites", {}, token);
        expect(created.status).toBe(201);
        expect(created.body.code).toBeString();

        const invites = await get("/admin/invites", token);
        expect(
            invites.body.codes.some((c: any) => c.id === created.body.id),
        ).toBe(true);

        const revoked = await del(`/admin/invites/${created.body.id}`, token);
        expect(revoked.body).toEqual({ revoked: true });

        const again = await del(`/admin/invites/${created.body.id}`, token);
        expect(again.status).toBe(404);
    });
});
