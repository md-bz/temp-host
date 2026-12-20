import { CronJob } from "cron";
import { db } from "./db/db";
import { files, texts } from "./db/schema";
import { gte, lte, or } from "drizzle-orm";
import { sweepOrphans } from "./helper";
import { deleteStorage } from "./storage";

new CronJob(
    "0 0 5 * * *", // 5:00:00 am
    async function () {
        const cleaned = await db
            .delete(files)
            .where(
                or(
                    lte(files.expiresAt, Date.now()),
                    gte(files.downloadCount, files.maxDownloadCount)
                )
            )
            .returning();

        const results = await Promise.allSettled(
            cleaned.map((c) => deleteStorage(c.storagePath))
        );

        results.forEach((result, index) => {
            if (result.status === "rejected") {
                console.error(
                    `Failed to delete ${cleaned[index].storagePath}`,
                    result.reason
                );
            }
        });

        const cleanedTexts = await db
            .delete(texts)
            .where(lte(texts.expiresAt, Date.now()))
            .returning();

        console.info(
            `cleaned files ${JSON.stringify(
                cleaned.map((c) => ({
                    id: c.id,
                    expiresAt: c.expiresAt,
                    downloadCount: c.downloadCount,
                    maxDownloadCount: c.maxDownloadCount,
                    url: c.url,
                }))
            )}`
        );

        const orphans = await sweepOrphans();
        if (orphans > 0) {
            console.info(`swept ${orphans} orphaned files`);
        }

        if (cleanedTexts.length > 0) {
            console.info(
                `cleaned texts ${JSON.stringify(
                    cleanedTexts.map((t) => ({
                        id: t.id,
                        expiresAt: t.expiresAt,
                        url: t.url,
                    }))
                )}`
            );
        }
    },
    null, // onComplete
    true // start
);
