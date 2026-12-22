import "./setup";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
    deleteAllFiles,
    getFile,
    getFileInfo,
    saveFile,
    sweepOrphans,
} from "../src/helper";
import { newStoragePath } from "../src/storage";
import { makeUser } from "./util";

type Stored = { body: Uint8Array<ArrayBuffer>; lastModified: Date };

const store = new Map<string, Stored>();
const BUCKET_PATH = "/test-bucket/";
let server: ReturnType<typeof Bun.serve>;

const xml = (value: string) =>
    value.replace(
        /[<>&'"]/g,
        (ch) =>
            ({
                "<": "&lt;",
                ">": "&gt;",
                "&": "&amp;",
                "'": "&apos;",
                '"': "&quot;",
            })[ch]!,
    );

const S3_VARS = [
    "S3_BUCKET",
    "S3_ENDPOINT",
    "S3_REGION",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
];
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
    for (const key of S3_VARS) savedEnv[key] = process.env[key];

    server = Bun.serve({
        port: 0,
        async fetch(req) {
            const url = new URL(req.url);
            const key = url.pathname;

            if (req.method === "PUT") {
                store.set(key, {
                    body: new Uint8Array(await req.arrayBuffer()),
                    lastModified: new Date(),
                });
                return new Response(null, { status: 200 });
            }

            if (req.method === "GET" && url.searchParams.has("list-type")) {
                const prefix = url.searchParams.get("prefix") ?? "";
                const contents = [...store.entries()]
                    .filter(([path]) => path.startsWith(BUCKET_PATH))
                    .map(([path, object]) => ({
                        key: path.slice(BUCKET_PATH.length),
                        ...object,
                    }))
                    .filter((object) => object.key.startsWith(prefix))
                    .sort((a, b) => a.key.localeCompare(b.key))
                    .map(
                        (object) =>
                            `<Contents><Key>${xml(object.key)}</Key>` +
                            `<LastModified>${object.lastModified.toISOString()}</LastModified>` +
                            `<Size>${object.body.length}</Size></Contents>`,
                    )
                    .join("");

                return new Response(
                    `<?xml version="1.0" encoding="UTF-8"?>` +
                        `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
                        `<Name>test-bucket</Name><Prefix>${xml(prefix)}</Prefix>` +
                        `<KeyCount>${store.size}</KeyCount><MaxKeys>1000</MaxKeys>` +
                        `<IsTruncated>false</IsTruncated>${contents}` +
                        `</ListBucketResult>`,
                    {
                        status: 200,
                        headers: { "content-type": "application/xml" },
                    },
                );
            }

            if (req.method === "GET") {
                const body = store.get(key)?.body;
                return body
                    ? new Response(body, { status: 200 })
                    : new Response(null, { status: 404 });
            }
            if (req.method === "HEAD") {
                return new Response(null, {
                    status: store.has(key) ? 200 : 404,
                });
            }
            if (req.method === "DELETE") {
                store.delete(key);
                return new Response(null, { status: 204 });
            }
            return new Response(null, { status: 405 });
        },
    });

    process.env.S3_BUCKET = "test-bucket";
    process.env.S3_ENDPOINT = `http://127.0.0.1:${server.port}`;
    process.env.S3_REGION = "us-east-1";
    process.env.S3_ACCESS_KEY_ID = "test-key";
    process.env.S3_SECRET_ACCESS_KEY = "test-secret";
});

afterAll(() => {
    server.stop(true);
    for (const key of S3_VARS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
    }
});

describe("storage paths", () => {
    test("same-name uploads in the same millisecond don't collide", () => {
        const originalNow = Date.now;
        Date.now = () => 1_700_000_000_000;
        try {
            const first = newStoragePath("same.txt");
            const second = newStoragePath("same.txt");
            expect(first).not.toBe(second);
            expect(first).toContain("same.txt");
        } finally {
            Date.now = originalNow;
        }
    });
});

describe("s3 storage", () => {
    test("uploads, streams and deletes files through S3", async () => {
        const user = await makeUser();
        const url = await saveFile(
            { file: new File(["hello s3"], "hello.txt"), age: "1h" },
            user.id,
        );

        const info = await getFileInfo(url);
        expect(info.storagePath).toStartWith("s3://files/");

        const key = `/test-bucket/${info.storagePath.slice("s3://".length)}`;
        expect(new TextDecoder().decode(store.get(key)!.body)).toBe("hello s3");

        const { stream } = await getFile(url);
        expect(await new Response(stream).text()).toBe("hello s3");

        expect(await deleteAllFiles(user.id)).toBe(1);
        expect(store.has(key)).toBe(false);
    });

    test("sweeps old S3 objects that no DB row points at", async () => {
        store.clear();

        const user = await makeUser();
        const url = await saveFile(
            { file: new File(["keep"], "keep.txt"), age: "1h" },
            user.id,
        );
        const info = await getFileInfo(url);
        const keep = `/test-bucket/${info.storagePath.slice("s3://".length)}`;
        const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
        // old, but still referenced by a DB row
        store.get(keep)!.lastModified = old;

        const body = new TextEncoder().encode("x");
        store.set("/test-bucket/files/orphan-old", {
            body,
            lastModified: old,
        });
        store.set("/test-bucket/files/orphan-fresh", {
            body,
            lastModified: new Date(),
        });
        store.set("/test-bucket/other/keep", { body, lastModified: old });

        expect(await sweepOrphans()).toBeGreaterThanOrEqual(1);

        expect(store.has(keep)).toBe(true);
        expect(store.has("/test-bucket/files/orphan-old")).toBe(false);
        expect(store.has("/test-bucket/files/orphan-fresh")).toBe(true);
        expect(store.has("/test-bucket/other/keep")).toBe(true);
    });
});
