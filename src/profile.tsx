import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db } from "./db/db";
import { users } from "./db/schema";
import { htmlAuth } from "./auth";
import { deleteAllFiles, formatSize, HttpError } from "./helper";
import {
    accountSummary,
    deleteOwnFile,
    deleteOwnText,
    listUserFiles,
    listUserTexts,
    updateAccount,
} from "./account";
import { Pager, pageParam } from "./pagination";
import { CsrfInput, csrfCheck, csrfToken } from "./csrf";
import {
    filesQuery,
    htmlForm,
    htmlParam,
    htmlQuery,
    idParam,
    profileSchema,
} from "./validation";
//@ts-ignore
import { formatDatetime } from "../static/helper";

export const profileRouter = new Hono();

profileRouter.use("*", htmlAuth);
profileRouter.use("*", csrfCheck);

const ShareButton = (props: { path: string }) => (
    <a href={props.path} class="btn btn-sm">
        Share
    </a>
);

const ProfileForm = (props: {
    name: string;
    email: string;
    error?: string;
    csrf: string;
}) => (
    <article class="card">
        <h4>Profile</h4>
        {props.error && <p class="result">{props.error}</p>}
        <form method="post">
            <CsrfInput token={props.csrf} />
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
                <form action="/auth/logout" method="post" class="inline">
                    <CsrfInput token={props.csrf} />
                    <button type="submit" class="btn btn-sm">
                        logout
                    </button>
                </form>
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

profileRouter.get("/files", htmlQuery(filesQuery), async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    const summary = await accountSummary(user);
    const q = c.req.query("q")?.trim() || undefined;
    const csrf = csrfToken(c);

    const {
        rows,
        owned: filesOwned,
        page: filesPage,
        pages: filesPages,
    } = await listUserFiles(user.id, pageParam(c, "page"), q);
    const {
        rows: savedTexts,
        total: textsTotal,
        page: textsPage,
        pages: textsPages,
    } = await listUserTexts(user.id, pageParam(c, "tpage"));

    return c.render(
        <>
            <article class="card wide">
                <h4>My files</h4>
                <p>
                    <strong>
                        Storage: {formatSize(summary.storageUsed)} of{" "}
                        {summary.storageQuota === Infinity
                            ? "unlimited"
                            : formatSize(summary.storageQuota)}{" "}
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
                                    <th>Share</th>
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
                                            <td data-label="Share">
                                                <ShareButton
                                                    path={`/file/${f.url}`}
                                                />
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
                                                <span>
                                                    {expired
                                                        ? "expired"
                                                        : "active"}
                                                    {f.password && (
                                                        <span class="badge">
                                                            locked
                                                        </span>
                                                    )}
                                                </span>
                                            </td>
                                            <td>
                                                <form
                                                    action={`/profile/files/${f.id}/delete`}
                                                    method="post"
                                                    data-confirm="Delete this file?"
                                                >
                                                    <CsrfInput token={csrf} />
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
                        <CsrfInput token={csrf} />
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
                        {summary.textLimit === Infinity
                            ? "unlimited"
                            : summary.textLimit}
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
                                    <th>Share</th>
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
                                            <td data-label="Share">
                                                <ShareButton
                                                    path={`/text/${t.url}`}
                                                />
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
                                                <span>
                                                    {expired
                                                        ? "expired"
                                                        : "active"}
                                                    {t.password && (
                                                        <span class="badge">
                                                            locked
                                                        </span>
                                                    )}
                                                </span>
                                            </td>
                                            <td>
                                                <form
                                                    action={`/profile/texts/${t.id}/delete`}
                                                    method="post"
                                                    data-confirm="Delete this text?"
                                                >
                                                    <CsrfInput token={csrf} />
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

profileRouter.post("/texts/:id/delete", htmlParam(idParam), async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    await deleteOwnText(user.id, Number(c.req.param("id")));

    return c.redirect("/profile/files", 303);
});

profileRouter.post("/files/:id/delete", htmlParam(idParam), async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    try {
        await deleteOwnFile(user.id, Number(c.req.param("id")));
    } catch (error) {
        if (error instanceof HttpError) {
            return c.render(
                <article class="card">
                    <h4>Could not delete file</h4>
                    <p>{error.message}, nothing was deleted.</p>
                    <a href="/profile/files">Back to files</a>
                </article>,
                500,
            );
        }
        throw error;
    }

    return c.redirect("/profile/files", 303);
});

profileRouter.get("/", async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    return c.render(
        <ProfileForm name={user.name} email={user.email} csrf={csrfToken(c)} />,
    );
});

profileRouter.post("/", htmlForm(profileSchema), async (c) => {
    const user = await currentUser(c);
    if (!user) return c.redirect("/auth/login", 302);

    const body = (await c.req.parseBody()) as Record<string, string>;

    try {
        await updateAccount(user, body);
    } catch (error) {
        if (error instanceof HttpError) {
            return c.render(
                <ProfileForm
                    name={body.name?.trim() || user.name}
                    email={body.email?.trim() || user.email}
                    error={error.message}
                    csrf={csrfToken(c)}
                />,
                error.status,
            );
        }
        throw error;
    }

    return c.render(
        <p class="result">
            Profile updated. <a href="/">Back to home</a>
        </p>,
    );
});
