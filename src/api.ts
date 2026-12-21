import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { deleteCookie } from "hono/cookie";
import {
    accountSummary,
    createInvite,
    deleteOwnFile,
    deleteOwnText,
    deleteUserContent,
    getUser,
    listInvites,
    listUserFiles,
    listUsers,
    listUserTexts,
    loginUser,
    registerUser,
    revokeInvite,
    setQuota,
    setTextLimit,
    signToken,
    toggleBlock,
    toggleSignups,
    unlockFile,
    unlockText,
    updateAccount,
} from "./account";
import { adminJson, jsonAuth } from "./auth";
import { generateCaptcha } from "./captcha";
import {
    defaultStorageQuota,
    defaultTextLimit,
    deleteAllFiles,
    getFile,
    getFileInfo,
    getText,
    HttpError,
    saveFile,
    saveText,
    signupsRestricted,
} from "./helper";
import { pageParam } from "./pagination";
import { limiter, ipLimiter } from "./ratelimter";
import {
    accessQuery,
    apiBody,
    apiParam,
    apiQuery,
    idParam,
    loginSchema,
    profileSchema,
    quotaJson,
    searchQuery,
    shareFileSchema,
    shareParam,
    shareTextSchema,
    signupSchema,
    textLimitJson,
    textPageQuery,
    unlockSchema,
    validBody,
} from "./validation";

export const api = new Hono();

// validation failures (e.g. malformed JSON) are thrown before the route handler
api.onError((error, c) => {
    if (error instanceof HTTPException) {
        return c.json({ error: error.message }, error.status);
    }
    console.error(error);
    return c.json({ error: "something went wrong" }, 500);
});

const json =
    (handler: (c: any) => Promise<Response>) => async (c: any) => {
        try {
            return await handler(c);
        } catch (error) {
            if (error instanceof HttpError) {
                return c.json({ error: error.message }, error.status);
            }
            console.error(error);
            return c.json({ error: "something went wrong" }, 500);
        }
    };

const userJson = (user: {
    id: number;
    name: string;
    email: string;
    role: string;
}) => ({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
});

// --- auth ---------------------------------------------------------------

api.get(
    "/auth/captcha",
    ipLimiter("json"),
    json(async (c) => {
        const { id, buffer } = await generateCaptcha();
        return c.json({
            id,
            image: `data:image/png;base64,${buffer.toString("base64")}`,
        });
    }),
);

api.post(
    "/auth/signup",
    ipLimiter("json"),
    apiBody(signupSchema),
    json(async (c) => {
        const user = await registerUser(validBody(c));
        return c.json({ user: userJson(user) }, 201);
    }),
);

api.post(
    "/auth/login",
    ipLimiter("json"),
    apiBody(loginSchema),
    json(async (c) => {
        const user = await loginUser(validBody(c));
        return c.json({ token: await signToken(user.id), user: userJson(user) });
    }),
);

api.post(
    "/auth/logout",
    json(async (c) => {
        deleteCookie(c, "token");
        return c.json({ ok: true });
    }),
);

// --- files --------------------------------------------------------------

api.post(
    "/file",
    jsonAuth,
    limiter("json"),
    apiBody(shareFileSchema),
    json(async (c) => {
        const url = await saveFile(
            validBody(c) as Record<string, string | File>,
            c.get("jwtPayload")?.id,
        );
        return c.json({ url });
    }),
);

api.get(
    "/file/:id/info",
    apiParam(shareParam),
    json(async (c) => {
        const file = await getFileInfo(c.req.param("id"));
        return c.json({
            filename: file.filename,
            size: file.size,
            downloadCount: file.downloadCount,
            maxDownloadCount: file.maxDownloadCount,
            expiresAt: file.expiresAt,
            locked: !!file.password,
        });
    }),
);

// the password-protected counterpart of GET /file/:id
api.post(
    "/file/:id",
    ipLimiter("json"),
    apiParam(shareParam),
    apiBody(unlockSchema),
    json(async (c) => {
        const { access } = await unlockFile(
            c.req.param("id"),
            validBody(c),
        );
        return c.json({ access });
    }),
);

api.get(
    "/file/:id",
    apiParam(shareParam),
    apiQuery(accessQuery),
    json(async (c) => {
        const { stream, size, filename } = await getFile(
            c.req.param("id"),
            c.req.query("access"),
        );
        // filenames are user-supplied: keep the quoted fallback header-safe,
        // and send the real name RFC 5987-encoded
        const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
        const encoded = encodeURIComponent(filename).replace(
            /['()*]/g,
            (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
        );

        return c.body(stream, 200, {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(size),
            "Content-Disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
        });
    }),
);

api.delete(
    "/file/:id",
    jsonAuth,
    apiParam(shareParam),
    json(async (c) => {
        const deleted = await deleteOwnFile(
            c.get("jwtPayload")!.id,
            c.req.param("id"),
        );
        if (!deleted) throw new HttpError("file not found", 404);
        return c.json({ deleted: true });
    }),
);

// --- texts --------------------------------------------------------------

api.post(
    "/text",
    jsonAuth,
    limiter("json"),
    apiBody(shareTextSchema),
    json(async (c) => {
        const url = await saveText(
            validBody(c) as Record<string, string | File>,
            c.get("jwtPayload")?.id,
        );
        return c.json({ url });
    }),
);

api.get(
    "/text/:id",
    apiParam(shareParam),
    json(async (c) => {
        const text = await getText(c.req.param("id"));
        if (text.password) throw new HttpError("password required", 401);
        return c.json({ content: text.content, expiresAt: text.expiresAt });
    }),
);

// the password-protected counterpart of GET /text/:id
api.post(
    "/text/:id",
    ipLimiter("json"),
    apiParam(shareParam),
    apiBody(unlockSchema),
    json(async (c) => {
        const text = await unlockText(c.req.param("id"), validBody(c));
        return c.json({ content: text.content, expiresAt: text.expiresAt });
    }),
);

api.delete(
    "/text/:id",
    jsonAuth,
    apiParam(shareParam),
    json(async (c) => {
        const deleted = await deleteOwnText(
            c.get("jwtPayload")!.id,
            c.req.param("id"),
        );
        if (!deleted) throw new HttpError("text not found", 404);
        return c.json({ deleted: true });
    }),
);

// --- account ------------------------------------------------------------

api.get(
    "/me",
    jsonAuth,
    json(async (c) => {
        const user = await getUser(c.get("jwtPayload")!.id);
        if (!user) throw new HttpError("user not found", 404);

        const summary = await accountSummary(user);
        return c.json({
            ...userJson(user),
            createdAt: user.createdAt,
            storage: { used: summary.storageUsed, quota: summary.storageQuota },
            texts: { count: summary.texts, limit: summary.textLimit },
        });
    }),
);

api.post(
    "/me",
    jsonAuth,
    apiBody(profileSchema),
    json(async (c) => {
        const user = await getUser(c.get("jwtPayload")!.id);
        if (!user) throw new HttpError("user not found", 404);

        const updated = await updateAccount(user, validBody(c));
        return c.json({ user: userJson(updated) });
    }),
);

api.get(
    "/me/files",
    jsonAuth,
    apiQuery(searchQuery),
    json(async (c) => {
        const q = c.req.query("q")?.trim() || undefined;
        const { rows, page, pages, total, owned } = await listUserFiles(
            c.get("jwtPayload")!.id,
            pageParam(c, "page"),
            q,
        );

        return c.json({
            page,
            pages,
            total,
            owned,
            files: rows.map((f) => ({
                id: f.id,
                url: f.url,
                filename: f.filename,
                size: f.size,
                downloadCount: f.downloadCount,
                maxDownloadCount: f.maxDownloadCount,
                expiresAt: f.expiresAt,
                locked: !!f.password,
            })),
        });
    }),
);

api.get(
    "/me/texts",
    jsonAuth,
    apiQuery(textPageQuery),
    json(async (c) => {
        const { rows, page, pages, total } = await listUserTexts(
            c.get("jwtPayload")!.id,
            pageParam(c, "page"),
        );

        return c.json({
            page,
            pages,
            total,
            texts: rows.map((t) => ({
                id: t.id,
                url: t.url,
                content: t.content,
                createdAt: t.createdAt,
                expiresAt: t.expiresAt,
                locked: !!t.password,
            })),
        });
    }),
);

api.delete(
    "/me/files",
    jsonAuth,
    json(async (c) => {
        const deleted = await deleteAllFiles(c.get("jwtPayload")!.id);
        return c.json({ deleted });
    }),
);

// --- admin --------------------------------------------------------------

api.get(
    "/admin/users",
    adminJson,
    apiQuery(searchQuery),
    json(async (c) => {
        const q = c.req.query("q")?.trim() || undefined;
        const { rows, page, pages, total } = await listUsers(
            q,
            pageParam(c, "page"),
        );

        return c.json({
            page,
            pages,
            total,
            defaults: {
                storageQuota: defaultStorageQuota,
                textLimit: defaultTextLimit,
            },
            users: rows.map((u) => ({
                id: u.id,
                name: u.name,
                email: u.email,
                role: u.role,
                blocked: !!u.blockedAt,
                files: u.uploads,
                texts: u.texts,
                storageUsed: u.used,
                storageQuota: u.storageQuota,
                textLimit: u.textLimit,
            })),
        });
    }),
);

api.post(
    "/admin/users/:id/block",
    adminJson,
    apiParam(idParam),
    json(async (c) => {
        const actor = c.get("jwtPayload")!.id;
        const id = Number(c.req.param("id"));
        if (id === actor) throw new HttpError("cannot block yourself", 400);

        const blocked = await toggleBlock(actor, id);
        if (blocked === undefined) throw new HttpError("user not found", 404);
        return c.json({ blocked });
    }),
);

api.post(
    "/admin/users/:id/quota",
    adminJson,
    apiParam(idParam),
    apiBody(quotaJson),
    json(async (c) => {
        const { mb } = validBody(c);
        return c.json({
            storageQuota: await setQuota(Number(c.req.param("id")), mb),
        });
    }),
);

api.post(
    "/admin/users/:id/text-limit",
    adminJson,
    apiParam(idParam),
    apiBody(textLimitJson),
    json(async (c) => {
        const { limit } = validBody(c);
        return c.json({
            textLimit: await setTextLimit(Number(c.req.param("id")), limit),
        });
    }),
);

api.delete(
    "/admin/users/:id/files",
    adminJson,
    apiParam(idParam),
    json(async (c) =>
        c.json({
            deleted: await deleteUserContent(
                "files",
                Number(c.req.param("id")),
            ),
        }),
    ),
);

api.delete(
    "/admin/users/:id/texts",
    adminJson,
    apiParam(idParam),
    json(async (c) =>
        c.json({
            deleted: await deleteUserContent(
                "texts",
                Number(c.req.param("id")),
            ),
        }),
    ),
);

api.post(
    "/admin/signups",
    adminJson,
    json(async (c) =>
        c.json({ restricted: await toggleSignups() }),
    ),
);

api.get(
    "/admin/invites",
    adminJson,
    json(async (c) => {
        const codes = await listInvites();
        return c.json({
            restricted: await signupsRestricted(),
            codes: codes.map((invite) => ({
                id: invite.id,
                code: invite.code,
                createdAt: invite.createdAt,
            })),
        });
    }),
);

api.post(
    "/admin/invites",
    adminJson,
    json(async (c) => {
        const invite = await createInvite();
        return c.json({ id: invite.id, code: invite.code }, 201);
    }),
);

api.delete(
    "/admin/invites/:id",
    adminJson,
    apiParam(idParam),
    json(async (c) => {
        const revoked = await revokeInvite(Number(c.req.param("id")));
        if (!revoked) throw new HttpError("unused invite not found", 404);
        return c.json({ revoked: true });
    }),
);
