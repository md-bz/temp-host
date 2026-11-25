import { Hono } from "hono";
import { eq, ne, and, sql, desc, count, like } from "drizzle-orm";
import * as fs from "fs/promises";
import * as argon2 from "argon2";
import { db } from "./db/db";
import { files, texts, users } from "./db/schema";
import { htmlAuth } from "./auth";
import {
    defaultStorageQuota,
    defaultTextLimit,
    deleteAllFiles,
    formatSize,
    HttpError,
    storageUsed,
} from "./helper";
import { ContentfulStatusCode } from "hono/utils/http-status";
import { PAGE_SIZE, Pager, pageCount, pageParam } from "./pagination";
//@ts-ignore
import { formatDatetime } from "../static/helper";

export const profileRouter = new Hono();

profileRouter.use("*", htmlAuth);

const ProfileForm = (props: {
    name: string;
    email: string;
    error?: string;
}) => (
    <article class="card">
        <h4>Profile</h4>
        {props.error && <p class="result">{props.error}</p>}
        <form method="post">
            <label>
                Name
                <input
                    type="text"
                    name="name"
                    value={props.name}
                    placeholder="leave empty to keep current"
                />
            </label>
            <label>
                Email
                <input
                    type="email"
                    name="email"
                    value={props.email}
                    placeholder="leave empty to keep current"
                />
            </label>
            <label>
                New password
                <input
                    type="password"
                    name="newPassword"
                    placeholder="leave empty to keep current"
                />
            </label>
            <label>
                Current password
                <input
                    type="password"
                    name="currentPassword"
                    placeholder="needed to change email or password"
                />
            </label>
            <button type="submit" class="btn">
                Save
            </button>
        </form>
        <div style="text-align:center">
            <small>
                <a href="/auth/logout">logout</a>
            </small>
        </div>
    </article>
);

async function currentUser(c: any) {
    return await db
        .select()
        .from(users)
        .where(eq(users.id, c.get("jwtPayload")!.id))
        .get();
}

profileRouter.get("/files", async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    const used = await storageUsed(user.id);
    const quota = user.storageQuota ?? defaultStorageQuota;
    const textLimit = user.textLimit ?? defaultTextLimit;

    const q = c.req.query("q")?.trim() || undefined;
    const filesFilter = and(
        eq(files.userId, user.id),
        q ? like(files.filename, `%${q}%`) : undefined,
    );

    const filesTotal = Number(
        (
            await db
                .select({ n: count() })
                .from(files)
                .where(filesFilter)
        ).at(0)?.n ?? 0,
    );
    const filesPages = pageCount(filesTotal);
    const filesPage = Math.min(pageParam(c, "page"), filesPages);

    // delete-all is page-level, so it shouldn't disappear while searching
    const filesOwned = q
        ? Number(
              (
                  await db
                      .select({ n: count() })
                      .from(files)
                      .where(eq(files.userId, user.id))
              ).at(0)?.n ?? 0,
          )
        : filesTotal;

    const rows = await db
        .select()
        .from(files)
        .where(filesFilter)
        .orderBy(desc(files.uploadedAt))
        .limit(PAGE_SIZE)
        .offset((filesPage - 1) * PAGE_SIZE);

    const textsTotal = Number(
        (
            await db
                .select({ n: count() })
                .from(texts)
                .where(eq(texts.userId, user.id))
        ).at(0)?.n ?? 0,
    );
    const textsPages = pageCount(textsTotal);
    const textsPage = Math.min(pageParam(c, "tpage"), textsPages);

    const savedTexts = await db
        .select()
        .from(texts)
        .where(eq(texts.userId, user.id))
        .orderBy(desc(texts.createdAt))
        .limit(PAGE_SIZE)
        .offset((textsPage - 1) * PAGE_SIZE);

    return c.render(
        <>
            <article class="card wide">
                <h4>My files</h4>
                <p>
                    <strong>
                        Storage: {formatSize(used)} of{" "}
                        {quota === Infinity ? "unlimited" : formatSize(quota)}{" "}
                        used
                    </strong>
                </p>
                <form method="get" class="search">
                    <input
                        type="search"
                        name="q"
                        value={q}
                        placeholder="Search by filename"
                    />
                    <button type="submit" class="btn btn-sm">
                        Search
                    </button>
                    {q && (
                        <a href="/profile/files" class="btn btn-sm">
                            Clear
                        </a>
                    )}
                </form>
                {rows.length === 0 ? (
                    q ? (
                        <p>No files match “{q}”.</p>
                    ) : (
                        <p>No files uploaded yet.</p>
                    )
                ) : (
                    <div style="overflow-x:auto">
                        <table>
                            <thead>
                                <tr>
                                    <th>File</th>
                                    <th>Size</th>
                                    <th>Downloads</th>
                                    <th>Expires</th>
                                    <th>Status</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((f) => {
                                    const expired =
                                        f.expiresAt < Date.now() ||
                                        f.downloadCount >= f.maxDownloadCount;
                                    return (
                                        <tr>
                                            <td data-label="File">
                                                <a href={`/file/${f.url}`}>
                                                    {f.filename}
                                                </a>
                                            </td>
                                            <td data-label="Size">
                                                {formatSize(f.size)}
                                            </td>
                                            <td data-label="Downloads">
                                                {f.downloadCount}/
                                                {f.maxDownloadCount}
                                            </td>
                                            <td data-label="Expires">
                                                {formatDatetime(f.expiresAt)}
                                            </td>
                                            <td data-label="Status">
                                                {expired ? "expired" : "active"}
                                            </td>
                                            <td>
                                                <form
                                                    action={`/profile/files/${f.id}/delete`}
                                                    method="post"
                                                    data-confirm="Delete this file?"
                                                >
                                                    <button
                                                        type="submit"
                                                        class="btn btn-sm"
                                                    >
                                                        Delete
                                                    </button>
                                                </form>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager
                    url={c.req.url}
                    param="page"
                    page={filesPage}
                    pages={filesPages}
                />
                {filesOwned > 0 && (
                    <form
                        action="/profile/files/delete-all"
                        method="post"
                        data-confirm="Delete all your files? This cannot be undone."
                    >
                        <button
                            type="submit"
                            class="btn btn-sm"
                            style="margin-top:1rem"
                        >
                            Delete all files
                        </button>
                    </form>
                )}
            </article>
            <article class="card wide">
                <h4>My texts</h4>
                <p>
                    <strong>
                        Texts: {textsTotal} of{" "}
                        {textLimit === Infinity ? "unlimited" : textLimit}
                    </strong>
                </p>
                {savedTexts.length === 0 ? (
                    <p>No texts saved yet.</p>
                ) : (
                    <div style="overflow-x:auto">
                        <table>
                            <thead>
                                <tr>
                                    <th>Text</th>
                                    <th>Created</th>
                                    <th>Expires</th>
                                    <th>Status</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {savedTexts.map((t) => {
                                    const expired = t.expiresAt < Date.now();
                                    return (
                                        <tr>
                                            <td data-label="Text">
                                                <a href={`/text/${t.url}`}>
                                                    {t.content.slice(0, 60)}
                                                    {t.content.length > 60 &&
                                                        "…"}
                                                </a>
                                            </td>
                                            <td data-label="Created">
                                                {formatDatetime(
                                                    t.createdAt * 1000,
                                                )}
                                            </td>
                                            <td data-label="Expires">
                                                {formatDatetime(t.expiresAt)}
                                            </td>
                                            <td data-label="Status">
                                                {expired ? "expired" : "active"}
                                            </td>
                                            <td>
                                                <form
                                                    action={`/profile/texts/${t.id}/delete`}
                                                    method="post"
                                                    data-confirm="Delete this text?"
                                                >
                                                    <button
                                                        type="submit"
                                                        class="btn btn-sm"
                                                    >
                                                        Delete
                                                    </button>
                                                </form>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager
                    url={c.req.url}
                    param="tpage"
                    page={textsPage}
                    pages={textsPages}
                />
            </article>
        </>,
    );
});

profileRouter.post("/files/delete-all", async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    try {
        await deleteAllFiles(user.id);
    } catch (error) {
        if (error instanceof HttpError) {
            return c.render(
                <article class="card">
                    <h4>Could not delete files</h4>
                    <p>{error.message}, the remaining files were kept.</p>
                    <a href="/profile/files">Back to files</a>
                </article>,
                500,
            );
        }
        throw error;
    }

    return c.redirect("/profile/files", 303);
});

profileRouter.post("/texts/:id/delete", async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    const id = Number(c.req.param("id"));
    await db
        .delete(texts)
        .where(and(eq(texts.id, id), eq(texts.userId, user.id)));

    return c.redirect("/profile/files", 303);
});

profileRouter.post("/files/:id/delete", async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    const id = Number(c.req.param("id"));
    const file = await db
        .select()
        .from(files)
        .where(and(eq(files.id, id), eq(files.userId, user.id)))
        .get();

    if (file) {
        try {
            await fs.unlink(file.storagePath);
        } catch (error) {
            // already gone from disk: safe to drop the row
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                console.error(error);
                return c.render(
                    <article class="card">
                        <h4>Could not delete file</h4>
                        <p>
                            {file.filename} could not be removed, nothing was
                            deleted.
                        </p>
                        <a href="/profile/files">Back to files</a>
                    </article>,
                    500,
                );
            }
        }

        await db.delete(files).where(eq(files.id, file.id));
    }

    return c.redirect("/profile/files", 303);
});

profileRouter.get("/", async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    return c.render(<ProfileForm name={user.name} email={user.email} />);
});

profileRouter.post("/", async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    const body = (await c.req.parseBody()) as Record<string, string>;
    const name = body.name?.trim() || user.name;
    const typedEmail = body.email?.trim() || user.email;
    // same email (any casing) or empty = not changed
    const changingEmail = typedEmail.toLowerCase() !== user.email.toLowerCase();
    const email = changingEmail ? typedEmail : user.email;
    const newPassword = body.newPassword ?? "";
    const currentPassword = body.currentPassword ?? "";

    const fail = (error: string, status: ContentfulStatusCode = 400) =>
        c.render(
            <ProfileForm name={name} email={email} error={error} />,
            status,
        );

    const changingPassword = newPassword.length > 0;

    if (changingEmail || changingPassword) {
        if (!(await argon2.verify(user.password, currentPassword))) {
            return fail("Current password is incorrect", 403);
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
            return fail("Email already exists");
        }
    }

    await db
        .update(users)
        .set({
            name,
            email,
            ...(changingPassword && {
                password: await argon2.hash(newPassword),
            }),
        })
        .where(eq(users.id, user.id));

    return c.render(
        <p class="result">
            Profile updated. <a href="/">Back to home</a>
        </p>,
    );
});
