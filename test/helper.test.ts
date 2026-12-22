import "./setup";
import { describe, expect, test } from "bun:test";
import { existsSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import { sign } from "hono/jwt";
import { eq } from "drizzle-orm";
import {
    canAccessFile,
    deleteAllFiles,
    fileAccessToken,
    formatSize,
    getFile,
    getFileInfo,
    getText,
    HttpError,
    saveFile,
    saveText,
    setSignupsRestricted,
    signupsRestricted,
    sweepOrphans,
    toUnixDate,
} from "../src/helper";
import { db } from "../src/db/db";
import { files, texts, users } from "../src/db/schema";
import { expectHttpError, makeUser } from "./util";

describe("toUnixDate", () => {
    test("keeps numbers and converts units", () => {
        expect(toUnixDate(1234)).toBe(1234);
        expect(toUnixDate("1234")).toBe(1234);
        expect(toUnixDate("1s")).toBe(1_000);
        expect(toUnixDate("30m")).toBe(30 * 60_000);
        expect(toUnixDate("2h")).toBe(2 * 3_600_000);
        expect(toUnixDate("3d")).toBe(3 * 86_400_000);
    });

    test("falls back on empty or junk input", () => {
        expect(toUnixDate(undefined, 7)).toBe(7);
        expect(toUnixDate("", 7)).toBe(7);
        expect(toUnixDate("abc", 7)).toBe(7);
        expect(toUnixDate("1x", 7)).toBe(7);
    });
});

describe("formatSize", () => {
    test("picks B, KB or MB", () => {
        expect(formatSize(0)).toBe("0 B");
        expect(formatSize(512)).toBe("0.5 KB");
        expect(formatSize(1536)).toBe("1.5 KB");
        expect(formatSize(1024 * 1024)).toBe("1.0 MB");
        expect(formatSize(2.5 * 1024 * 1024)).toBe("2.5 MB");
    });
});

describe("file access tokens", () => {
    const locked = { url: "target", password: "hash" };

    test("a token only opens its own file", async () => {
        const token = await fileAccessToken(locked.url);
        expect(await canAccessFile(locked, token)).toBe(true);
        expect(await canAccessFile({ ...locked, url: "other" }, token)).toBe(
            false,
        );
    });

    test("public files need no token, locked files reject junk", async () => {
        expect(
            await canAccessFile({ url: "target", password: null }, undefined),
        ).toBe(true);
        expect(await canAccessFile(locked, undefined)).toBe(false);
        expect(await canAccessFile(locked, "not-a-token")).toBe(false);
    });

    test("expired tokens are rejected", async () => {
        const token = await sign(
            { file: locked.url, exp: Math.floor(Date.now() / 1000) - 10 },
            process.env.JWT_SECRET!,
        );
        expect(await canAccessFile(locked, token)).toBe(false);
    });
});

describe("texts", () => {
    test("saveText stores content with a future expiry", async () => {
        const url = await saveText({ content: "hello", age: "1h" });
        const text = await getText(url);

        expect(text.content).toBe("hello");
        expect(text.expiresAt).toBeGreaterThan(Date.now());
    });

    test("missing and expired texts are 404", async () => {
        await expectHttpError(getText("missing"), 404);

        const url = await saveText({ content: "old" });
        await db
            .update(texts)
            .set({ expiresAt: Date.now() - 1 })
            .where(eq(texts.url, url));
        await expectHttpError(getText(url), 404, "text not found or expired");
    });

    test("per-user text limit rejects extra saves", async () => {
        const user = await makeUser({ textLimit: 1 });
        await saveText({ content: "first" }, user.id);
        await expectHttpError(
            saveText({ content: "second" }, user.id),
            413,
            "text limit reached (1 of 1 texts)",
        );
    });
});

describe("files", () => {
    test("saveFile writes the file and download counts expire it", async () => {
        const url = await saveFile({
            file: new File(["payload"], "hello.txt"),
            downloadCount: "1",
        });

        const info = await getFileInfo(url);
        expect(info.filename).toBe("hello.txt");
        expect(existsSync(info.storagePath)).toBe(true);

        const { stream } = await getFile(url);
        expect(await new Response(stream).text()).toBe("payload");

        // maxDownloadCount was 1
        await expectHttpError(getFile(url), 404);
    });

    test("missing files are 404", async () => {
        await expectHttpError(getFileInfo("missing"), 404);
    });

    test("concurrent downloads can't exceed maxDownloadCount", async () => {
        const url = await saveFile({
            file: new File(["payload"], "race.txt"),
            downloadCount: "2",
        });

        const results = await Promise.allSettled(
            Array.from({ length: 5 }, () => getFile(url)),
        );
        const ok = results.filter((r) => r.status === "fulfilled");
        const failed = results.filter(
            (r): r is PromiseRejectedResult => r.status === "rejected",
        );

        expect(ok.length).toBe(2);
        expect(failed.length).toBe(3);
        for (const result of failed) {
            expect(result.reason).toBeInstanceOf(HttpError);
            expect(result.reason.status).toBe(404);
        }

        const row = await db
            .select()
            .from(files)
            .where(eq(files.url, url))
            .get();
        expect(row?.downloadCount).toBe(2);
    });

    test("upload names can't escape the files dir", async () => {
        const url = await saveFile({
            file: new File(["x"], "../../escape.txt"),
        });
        const { storagePath } = await getFileInfo(url);

        expect(dirname(storagePath)).toBe("files");
        expect(storagePath).toContain("escape.txt");
        expect(existsSync(join("..", "escape.txt"))).toBe(false);
        expect(existsSync(join("..", "..", "escape.txt"))).toBe(false);
    });

    test("per-user storage quota rejects uploads", async () => {
        const user = await makeUser();
        await db.update(users).set({ storageQuota: 4 }).where(eq(users.id, user.id));

        await expectHttpError(
            saveFile({ file: new File(["0123456789"], "big.txt") }, user.id),
            413,
        );
    });

    test("deleteAllFiles removes rows and disk files", async () => {
        const user = await makeUser();
        const url = await saveFile(
            { file: new File(["x"], "gone.txt") },
            user.id,
        );
        const path = (await getFileInfo(url)).storagePath;

        expect(await deleteAllFiles(user.id)).toBe(1);
        expect(existsSync(path)).toBe(false);
        expect(await db.select().from(files).where(eq(files.url, url)).all()).toEqual([]);
    });
});

describe("sweepOrphans", () => {
    test("removes old unreferenced files, keeps fresh and referenced ones", async () => {
        const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
        const orphan = join("files", "orphan-test");
        const fresh = join("files", "fresh-test");
        await Bun.write(orphan, "x");
        await Bun.write(fresh, "x");
        utimesSync(orphan, old, old);

        const url = await saveFile({ file: new File(["ref"], "ref.txt") });
        const referenced = (await getFileInfo(url)).storagePath;
        utimesSync(referenced, old, old);

        const removed = await sweepOrphans();

        expect(removed).toBeGreaterThanOrEqual(1);
        expect(existsSync(orphan)).toBe(false);
        expect(existsSync(fresh)).toBe(true);
        expect(existsSync(referenced)).toBe(true);
    });
});

describe("signup restriction", () => {
    test("round-trips the setting", async () => {
        await setSignupsRestricted(true);
        expect(await signupsRestricted()).toBe(true);
        await setSignupsRestricted(false);
        expect(await signupsRestricted()).toBe(false);
    });
});
