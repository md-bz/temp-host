import { Hono } from "hono";
import { adminAuth } from "./auth";
import {
    HttpError,
    defaultStorageQuota,
    defaultTextLimit,
    formatSize,
    signupsRestricted,
} from "./helper";
import {
    createInvite,
    deleteUserContent,
    listInvites,
    listUsers,
    revokeInvite,
    setQuota,
    setTextLimit,
    toggleBlock,
    toggleSignups,
} from "./account";
import { Pager, pageParam } from "./pagination";
import { CsrfInput, csrfCheck, csrfToken } from "./csrf";
import {
    backForm,
    htmlForm,
    htmlParam,
    htmlQuery,
    idParam,
    kindParam,
    searchQuery,
    textLimitForm,
    quotaForm,
} from "./validation";

export const adminRouter = new Hono();

adminRouter.use("*", adminAuth);
adminRouter.use("*", csrfCheck);

adminRouter.get("/", htmlQuery(searchQuery), async (c) => {
    const csrf = csrfToken(c);
    const q = c.req.query("q")?.trim() || undefined;
    const { rows, page, pages } = await listUsers(q, pageParam(c, "page"));

    const me = c.get("jwtPayload")?.id as number | undefined;
    const restricted = await signupsRestricted();
    const codes = restricted ? await listInvites() : [];

    return c.render(
        <>
            <article class="card wide">
                <h2>Users</h2>
                <form method="get" class="search">
                    <input
                        type="search"
                        name="q"
                        value={q}
                        placeholder="Search name or email"
                    />
                    <button type="submit" class="btn btn-sm">
                        Search
                    </button>
                    {q && (
                        <a href="/admin" class="btn btn-sm">
                            Clear
                        </a>
                    )}
                </form>
                <p>
                    <small>
                        Default storage quota:{" "}
                        {defaultStorageQuota === Infinity
                            ? "unlimited"
                            : formatSize(defaultStorageQuota)}{" "}
                        (DEFAULT_STORAGE_QUOTA), default text limit:{" "}
                        {defaultTextLimit === Infinity
                            ? "unlimited"
                            : defaultTextLimit}{" "}
                        (MAX_TEXTS_PER_USER). Leave a field empty to use it.
                    </small>
                </p>
                {rows.length === 0 ? (
                    <p>No users match “{q}”.</p>
                ) : (
                <div style="overflow-x:auto">
                    <table>
                        <thead>
                            <tr>
                                <th>Name</th>
                                <th>Email</th>
                                <th>Role</th>
                                <th>Files</th>
                                <th>Texts</th>
                                <th>Storage</th>
                                <th>Status</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((u) => (
                                <tr>
                                    <td data-label="Name">{u.name}</td>
                                    <td data-label="Email">{u.email}</td>
                                    <td data-label="Role">{u.role}</td>
                                    <td data-label="Files">{u.uploads}</td>
                                    <td data-label="Texts">
                                        <small>
                                            {u.texts} /{" "}
                                            {u.textLimit ?? "default"}
                                        </small>
                                        <form
                                            action={`/admin/text-limit/${u.id}`}
                                            method="post"
                                            class="quota"
                                        >
                                            <CsrfInput token={csrf} />
                                            <input
                                                type="hidden"
                                                name="back"
                                                value={new URL(c.req.url).search}
                                            />
                                            <input
                                                type="number"
                                                name="limit"
                                                min="1"
                                                step="1"
                                                value={u.textLimit ?? ""}
                                                aria-label="Text limit, empty uses the default"
                                            />
                                            <button
                                                type="submit"
                                                class="btn btn-sm"
                                            >
                                                Save
                                            </button>
                                        </form>
                                    </td>
                                    <td data-label="Storage">
                                        <small>
                                            {formatSize(u.used)} /{" "}
                                            {u.storageQuota
                                                ? formatSize(u.storageQuota)
                                                : "default"}
                                        </small>
                                        <form
                                            action={`/admin/quota/${u.id}`}
                                            method="post"
                                            class="quota"
                                        >
                                            <CsrfInput token={csrf} />
                                            <input
                                                type="hidden"
                                                name="back"
                                                value={new URL(c.req.url).search}
                                            />
                                            <input
                                                type="number"
                                                name="quota"
                                                min="1"
                                                step="1"
                                                value={
                                                    u.storageQuota
                                                        ? Math.round(
                                                              u.storageQuota /
                                                                  1024 /
                                                                  1024
                                                          )
                                                        : ""
                                                }
                                                aria-label="Storage quota in MB, empty uses the default"
                                            />
                                            <button
                                                type="submit"
                                                class="btn btn-sm"
                                            >
                                                Save
                                            </button>
                                        </form>
                                    </td>
                                    <td data-label="Status">
                                        {u.blockedAt ? "blocked" : "active"}
                                    </td>
                                    <td>
                                        <div class="actions">
                                            {u.id !== me && (
                                                <form
                                                    action={`/admin/block/${u.id}`}
                                                    method="post"
                                                >
                                                    <CsrfInput token={csrf} />
                                                    <input
                                                        type="hidden"
                                                        name="back"
                                                        value={
                                                            new URL(c.req.url)
                                                                .search
                                                        }
                                                    />
                                                    <button
                                                        type="submit"
                                                        class="btn btn-xs"
                                                    >
                                                        {u.blockedAt
                                                            ? "Unblock"
                                                            : "Block"}
                                                    </button>
                                                </form>
                                            )}
                                            {u.uploads > 0 && (
                                                <form
                                                    action={`/admin/delete-all/files/${u.id}`}
                                                    method="post"
                                                    data-confirm="Delete all files of this user?"
                                                >
                                                    <CsrfInput token={csrf} />
                                                    <input
                                                        type="hidden"
                                                        name="back"
                                                        value={
                                                            new URL(c.req.url)
                                                                .search
                                                        }
                                                    />
                                                    <button
                                                        type="submit"
                                                        class="btn btn-xs"
                                                    >
                                                        Delete files
                                                    </button>
                                                </form>
                                            )}
                                            {u.texts > 0 && (
                                                <form
                                                    action={`/admin/delete-all/texts/${u.id}`}
                                                    method="post"
                                                    data-confirm="Delete all texts of this user?"
                                                >
                                                    <CsrfInput token={csrf} />
                                                    <input
                                                        type="hidden"
                                                        name="back"
                                                        value={
                                                            new URL(c.req.url)
                                                                .search
                                                        }
                                                    />
                                                    <button
                                                        type="submit"
                                                        class="btn btn-xs"
                                                    >
                                                        Delete texts
                                                    </button>
                                                </form>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                )}
                <Pager
                    url={c.req.url}
                    param="page"
                    page={page}
                    pages={pages}
                />
            </article>
            <article class="card wide">
                <h4>Signups</h4>
                <p>
                    Signups are{" "}
                    {restricted
                        ? "restricted to one-time invite codes"
                        : "open to everyone"}
                    .
                </p>
                <form action="/admin/signups" method="post">
                    <CsrfInput token={csrf} />
                    <button type="submit" class="btn btn-sm">
                        {restricted ? "Allow open signups" : "Restrict signups"}
                    </button>
                </form>

                {restricted && (
                    <>
                        <form action="/admin/invites" method="post">
                            <CsrfInput token={csrf} />
                            <button
                                type="submit"
                                class="btn btn-sm"
                                style="margin-top:1rem"
                            >
                                Create invite code
                            </button>
                        </form>
                        {codes.length > 0 && (
                            <ul style="margin-top:1rem">
                                {codes.map((code) => (
                                    <li>
                                        <code>{code.code}</code>{" "}
                                        <form
                                            action={`/admin/invites/${code.id}/revoke`}
                                            method="post"
                                            class="inline"
                                        >
                                            <CsrfInput token={csrf} />
                                            <button
                                                type="submit"
                                                class="btn btn-sm"
                                            >
                                                Revoke
                                            </button>
                                        </form>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </>
                )}
            </article>
        </>,
    );
});

const backParam = (body: Record<string, unknown>) =>
    typeof body.back === "string" && body.back.startsWith("?") ? body.back : "";

adminRouter.post("/signups", async (c) => {
    await toggleSignups();
    return c.redirect("/admin", 303);
});

adminRouter.post("/invites", async (c) => {
    await createInvite();
    return c.redirect("/admin", 303);
});

adminRouter.post("/invites/:id/revoke", htmlParam(idParam), async (c) => {
    await revokeInvite(Number(c.req.param("id")));
    return c.redirect("/admin", 303);
});

adminRouter.post(
    "/quota/:id",
    htmlParam(idParam),
    htmlForm(quotaForm),
    async (c) => {
    const body = await c.req.parseBody();
    await setQuota(Number(c.req.param("id")), body.quota);

    return c.redirect(`/admin${backParam(body)}`, 303);
});

adminRouter.post(
    "/text-limit/:id",
    htmlParam(idParam),
    htmlForm(textLimitForm),
    async (c) => {
    const body = await c.req.parseBody();
    await setTextLimit(Number(c.req.param("id")), body.limit);

    return c.redirect(`/admin${backParam(body)}`, 303);
});

adminRouter.post(
    "/delete-all/:kind/:id",
    htmlParam(kindParam),
    htmlForm(backForm),
    async (c) => {
    const body = await c.req.parseBody();
    const back = backParam(body);

    try {
        await deleteUserContent(c.req.param("kind"), Number(c.req.param("id")));
    } catch (error) {
        if (error instanceof HttpError) {
            return c.render(
                <article class="card">
                    <h4>Could not delete</h4>
                    <p>{error.message}, the remaining items were kept.</p>
                    <a href={`/admin${back}`}>Back</a>
                </article>,
                500,
            );
        }
        throw error;
    }

    return c.redirect(`/admin${back}`, 303);
});

adminRouter.post(
    "/block/:id",
    htmlParam(idParam),
    htmlForm(backForm),
    async (c) => {
    const body = await c.req.parseBody();
    await toggleBlock(
        c.get("jwtPayload")!.id,
        Number(c.req.param("id")),
    );

    // stay on the same search/page after the action
    return c.redirect(`/admin${backParam(body)}`, 303);
});
