// Business logic shared by the HTML routes and the JSON API.
import { and, count, desc, eq, isNull, like, ne, or, sql } from "drizzle-orm";
import * as argon2 from "argon2";
import * as fs from "fs/promises";
import { sign } from "hono/jwt";
import { nanoid } from "nanoid";
import { db } from "./db/db";
import { files, invites, texts, users } from "./db/schema";
import {
    defaultStorageQuota,
    defaultTextLimit,
    deleteAllFiles,
    deleteAllTexts,
    fileAccessToken,
    getFileInfo,
    getText,
    HttpError,
    setSignupsRestricted,
    signupsRestricted,
    storageUsed,
} from "./helper";
import { isCaptchaValid } from "./captcha";
import { PAGE_SIZE, pageCount } from "./pagination";

export type Body = Record<string, unknown>;

const str = (value: unknown) => (typeof value === "string" ? value : undefined);

if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not set");
}
export const jwtSecret = process.env.JWT_SECRET;

// token and cookie expire together
export const sessionSeconds = 60 * 60 * 24 * 7;

export const signToken = (id: number) =>
    sign({ id, exp: Math.floor(Date.now() / 1000) + sessionSeconds }, jwtSecret);

const captchaOk = async (body: Body) =>
    isCaptchaValid(str(body.captchaId) ?? "", str(body.captchaText) ?? "");

async function countRows(table: any, filter?: any) {
    return Number(
        (await db.select({ n: count() }).from(table).where(filter)).at(0)?.n ??
            0,
    );
}

// --- auth ---------------------------------------------------------------

export async function registerUser(body: Body) {
    const name = str(body.name)?.trim();
    const email = str(body.email)?.trim();
    const password = str(body.password);

    if (!name || !email || !password) {
        throw new HttpError("Name, email and password are required", 400);
    }

    if (!(await captchaOk(body))) {
        throw new HttpError("Invalid or expired captcha", 400);
    }

    const existingUser = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .get();
    if (existingUser) {
        throw new HttpError("Email already exists", 400);
    }

    let invite: typeof invites.$inferSelect | undefined;
    if (await signupsRestricted()) {
        const code = str(body.inviteCode)?.trim();
        invite = code
            ? await db
                  .select()
                  .from(invites)
                  .where(eq(invites.code, code))
                  .get()
            : undefined;

        if (!invite || invite.usedAt) {
            throw new HttpError("Invalid or used invite code", 400);
        }
    }

    const [created] = await db
        .insert(users)
        .values({ name, email, password: await argon2.hash(password) })
        .returning();

    if (invite) {
        // mark atomically so the same code can't be used twice concurrently
        const marked = await db
            .update(invites)
            .set({ usedAt: Date.now(), usedBy: created.id })
            .where(and(eq(invites.id, invite.id), isNull(invites.usedAt)))
            .returning();

        if (marked.length === 0) {
            await db.delete(users).where(eq(users.id, created.id));
            throw new HttpError("Invalid or used invite code", 400);
        }
    }

    return created;
}

export async function loginUser(body: Body) {
    if (!(await captchaOk(body))) {
        throw new HttpError("Invalid or expired captcha", 400);
    }

    const email = str(body.email)?.trim() ?? "";
    const user = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .get();

    if (!user || !(await argon2.verify(user.password, str(body.password) ?? ""))) {
        throw new HttpError("Invalid email or password", 401);
    }

    if (user.blockedAt) {
        throw new HttpError("Your account has been blocked", 403);
    }

    return user;
}

export const getUser = (id: number) =>
    db.select().from(users).where(eq(users.id, id)).get();

export async function updateAccount(
    user: typeof users.$inferSelect,
    body: Body,
) {
    const name = str(body.name)?.trim() || user.name;
    const typedEmail = str(body.email)?.trim() || user.email;
    // same email (any casing) or empty = not changed
    const changingEmail = typedEmail.toLowerCase() !== user.email.toLowerCase();
    const email = changingEmail ? typedEmail : user.email;
    const newPassword = str(body.newPassword) ?? "";
    const currentPassword = str(body.currentPassword) ?? "";
    const changingPassword = newPassword.length > 0;

    if (changingEmail || changingPassword) {
        if (!(await argon2.verify(user.password, currentPassword))) {
            throw new HttpError("Current password is incorrect", 403);
        }
    }

    if (changingEmail) {
        const taken = await db
            .select()
            .from(users)
            .where(
                and(
                    sql`lower(${users.email}) = ${email.toLowerCase()}`,
                    ne(users.id, user.id),
                ),
            )
            .get();
        if (taken) {
            throw new HttpError("Email already exists", 400);
        }
    }

    const updated = {
        name,
        email,
        ...(changingPassword && {
            password: await argon2.hash(newPassword),
        }),
    };

    await db.update(users).set(updated).where(eq(users.id, user.id));

    return { ...user, ...updated };
}

// --- files and texts ----------------------------------------------------

const ownFileFilter = (userId: number, ref: string | number) =>
    and(
        eq(files.userId, userId),
        typeof ref === "number" || /^\d+$/.test(ref)
            ? eq(files.id, Number(ref))
            : eq(files.url, String(ref)),
    );

export async function deleteOwnFile(userId: number, ref: string | number) {
    const file = await db
        .select()
        .from(files)
        .where(ownFileFilter(userId, ref))
        .get();
    if (!file) return false;

    try {
        await fs.unlink(file.storagePath);
    } catch (error) {
        // already gone from disk: safe to drop the row
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw new HttpError("file could not be removed", 500);
        }
    }

    await db.delete(files).where(eq(files.id, file.id));
    return true;
}

export async function deleteOwnText(userId: number, ref: string | number) {
    const rows = await db
        .delete(texts)
        .where(
            and(
                eq(texts.userId, userId),
                typeof ref === "number" || /^\d+$/.test(ref)
                    ? eq(texts.id, Number(ref))
                    : eq(texts.url, String(ref)),
            ),
        )
        .returning();

    return rows.length > 0;
}

export async function listUserFiles(
    userId: number,
    requestedPage: number,
    q?: string,
) {
    const filter = and(
        eq(files.userId, userId),
        q ? like(files.filename, `%${q}%`) : undefined,
    );

    const total = await countRows(files, filter);
    // delete-all is page-level, so it uses the unfiltered count
    const owned = q ? await countRows(files, eq(files.userId, userId)) : total;
    const pages = pageCount(total);
    const page = Math.min(requestedPage, pages);

    const rows = await db
        .select()
        .from(files)
        .where(filter)
        .orderBy(desc(files.uploadedAt))
        .limit(PAGE_SIZE)
        .offset((page - 1) * PAGE_SIZE);

    return { rows, total, owned, page, pages };
}

export async function listUserTexts(userId: number, requestedPage: number) {
    const filter = eq(texts.userId, userId);
    const total = await countRows(texts, filter);
    const pages = pageCount(total);
    const page = Math.min(requestedPage, pages);

    const rows = await db
        .select()
        .from(texts)
        .where(filter)
        .orderBy(desc(texts.createdAt))
        .limit(PAGE_SIZE)
        .offset((page - 1) * PAGE_SIZE);

    return { rows, total, page, pages };
}

export async function accountSummary(user: typeof users.$inferSelect) {
    const [used, textCount] = await Promise.all([
        storageUsed(user.id),
        countRows(texts, eq(texts.userId, user.id)),
    ]);

    return {
        storageUsed: used,
        storageQuota: user.storageQuota ?? defaultStorageQuota,
        texts: textCount,
        textLimit: user.textLimit ?? defaultTextLimit,
    };
}

export async function unlockFile(id: string, body: Body) {
    const file = await getFileInfo(id);
    if (!file.password) return { file, access: null };

    // captcha first: every attempt needs a fresh one, so guessing can't be scripted
    if (!(await captchaOk(body))) {
        throw new HttpError("Wrong captcha", 403);
    }
    if (!(await argon2.verify(file.password, str(body.password) ?? ""))) {
        throw new HttpError("Wrong password", 403);
    }

    return { file, access: await fileAccessToken(file.url) };
}

export async function unlockText(id: string, body: Body) {
    const text = await getText(id);
    if (!text.password) return text;

    if (!(await captchaOk(body))) {
        throw new HttpError("Wrong captcha", 403);
    }
    if (!(await argon2.verify(text.password, str(body.password) ?? ""))) {
        throw new HttpError("Wrong password", 403);
    }

    return text;
}

// --- admin --------------------------------------------------------------

export async function listUsers(
    q: string | undefined,
    requestedPage: number,
) {
    const filter = q
        ? or(like(users.name, `%${q}%`), like(users.email, `%${q}%`))
        : undefined;

    const total = await countRows(users, filter);
    const pages = pageCount(total);
    const page = Math.min(requestedPage, pages);

    const rows = await db
        .select({
            id: users.id,
            name: users.name,
            email: users.email,
            role: users.role,
            blockedAt: users.blockedAt,
            uploads: sql<number>`cast(count(distinct ${files.id}) as integer)`,
            texts: sql<number>`cast(count(distinct ${texts.id}) as integer)`,
            used: sql<number>`cast((select coalesce(sum(size), 0) from files where files.user_id = users.id) as integer)`,
            storageQuota: users.storageQuota,
            textLimit: users.textLimit,
        })
        .from(users)
        .leftJoin(files, eq(files.userId, users.id))
        .leftJoin(texts, eq(texts.userId, users.id))
        .where(filter)
        .groupBy(users.id)
        .orderBy(desc(users.id))
        .limit(PAGE_SIZE)
        .offset((page - 1) * PAGE_SIZE);

    return { rows, total, page, pages };
}

// empty/junk/negative = null, meaning "use the env default"
const positive = (raw: unknown) => {
    const n = Number(raw);
    const filled = typeof raw === "string" ? raw.trim() !== "" : raw != null;

    return filled && Number.isFinite(n) && n > 0 ? n : null;
};

export async function setQuota(id: number, raw: unknown) {
    const mb = positive(raw);
    const storageQuota = mb === null ? null : Math.round(mb * 1024 * 1024);

    await db.update(users).set({ storageQuota }).where(eq(users.id, id));
    return storageQuota;
}

export async function setTextLimit(id: number, raw: unknown) {
    const limit = positive(raw);
    const textLimit = limit === null ? null : Math.round(limit);

    await db.update(users).set({ textLimit }).where(eq(users.id, id));
    return textLimit;
}

// undefined = nothing changed (self or missing user)
export async function toggleBlock(actorId: number, id: number) {
    if (id === actorId) return undefined;

    const user = await getUser(id);
    if (!user) return undefined;

    const blockedAt = user.blockedAt ? null : Date.now();
    await db.update(users).set({ blockedAt }).where(eq(users.id, id));

    return !!blockedAt;
}

export async function deleteUserContent(kind: string, id: number) {
    if (kind === "files") return deleteAllFiles(id);
    if (kind === "texts") return deleteAllTexts(id);
    return undefined;
}

export async function toggleSignups() {
    await setSignupsRestricted(!(await signupsRestricted()));
    return await signupsRestricted();
}

export const listInvites = () =>
    db
        .select()
        .from(invites)
        .where(isNull(invites.usedAt))
        .orderBy(desc(invites.id));

export async function createInvite() {
    const [created] = await db
        .insert(invites)
        .values({ code: nanoid(10) })
        .returning();

    return created;
}

// only unused codes: a used one keeps its usedBy history
export async function revokeInvite(id: number) {
    const rows = await db
        .delete(invites)
        .where(and(eq(invites.id, id), isNull(invites.usedAt)))
        .returning();

    return rows.length > 0;
}
