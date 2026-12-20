import "./setup";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { deleteAllFiles, getFile, getFileInfo, saveFile } from "../src/helper";
import { makeUser } from "./util";

const store = new Map<string, Uint8Array<ArrayBuffer>>();
let server: ReturnType<typeof Bun.serve>;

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
            const key = new URL(req.url).pathname;
            if (req.method === "PUT") {
                store.set(key, new Uint8Array(await req.arrayBuffer()));
                return new Response(null, { status: 200 });
            }
            if (req.method === "GET") {
                const body = store.get(key);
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
        expect(new TextDecoder().decode(store.get(key))).toBe("hello s3");

        const { stream } = await getFile(url);
        expect(await new Response(stream).text()).toBe("hello s3");

        expect(await deleteAllFiles(user.id)).toBe(1);
        expect(store.has(key)).toBe(false);
    });
});
