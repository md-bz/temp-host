import * as fs from "fs/promises";
import { S3Client } from "bun";
import { basename, join } from "path";

const S3_PREFIX = "s3://";

function s3Client() {
    const {
        S3_BUCKET,
        S3_ENDPOINT,
        S3_REGION,
        S3_ACCESS_KEY_ID,
        S3_SECRET_ACCESS_KEY,
        S3_SESSION_TOKEN,
    } = process.env;
    if (!S3_BUCKET) throw new Error("S3 storage is not configured");

    return new S3Client({
        bucket: S3_BUCKET,
        endpoint: S3_ENDPOINT,
        region: S3_REGION,
        accessKeyId: S3_ACCESS_KEY_ID,
        secretAccessKey: S3_SECRET_ACCESS_KEY,
        sessionToken: S3_SESSION_TOKEN,
    });
}

export function newStoragePath(filename: string) {
    const key = join("files", basename(filename) + Date.now());
    return process.env.S3_BUCKET ? `${S3_PREFIX}${key}` : key;
}

export async function writeStorage(storagePath: string, data: Uint8Array) {
    if (storagePath.startsWith(S3_PREFIX)) {
        await s3Client().write(storagePath.slice(S3_PREFIX.length), data);
        return;
    }
    await fs.writeFile(storagePath, data);
}

export function storageFile(storagePath: string) {
    if (storagePath.startsWith(S3_PREFIX)) {
        return s3Client().file(storagePath.slice(S3_PREFIX.length));
    }
    return Bun.file(storagePath);
}

export async function deleteStorage(storagePath: string) {
    if (storagePath.startsWith(S3_PREFIX)) {
        await s3Client().delete(storagePath.slice(S3_PREFIX.length));
        return;
    }

    try {
        await fs.unlink(storagePath);
    } catch (error) {
        // already gone from disk: safe to drop the row
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
}
