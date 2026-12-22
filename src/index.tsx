import type { Context } from "hono";
import { Hono } from "hono";
import QRCode from "qrcode";
import { api } from "./api";
import { Layout } from "./components/Layout";
import { serveStatic } from "hono/bun";
import {
    getFileInfo,
    getText,
    HttpError,
    maxAge,
    saveFile,
    saveText,
    toUnixDate,
} from "./helper";
//@ts-ignore
import { formatDatetime } from "../static/helper";
import {} from "./cron";
import { ContentfulStatusCode } from "hono/utils/http-status";
import { authRouter, htmlAuth } from "./auth";
import { adminRouter } from "./admin";
import { profileRouter } from "./profile";
import { ipLimiter, limiter } from "./ratelimter";
import { secureHeaders } from "hono/secure-headers";
import { generateCaptcha } from "./captcha";
import { unlockFile, unlockText } from "./account";
import { CsrfInput, csrfCheck, csrfToken } from "./csrf";
import {
    htmlForm,
    htmlParam,
    shareFileSchema,
    shareParam,
    shareTextSchema,
    unlockSchema,
} from "./validation";

const app = new Hono();

app.use(
    secureHeaders({
        contentSecurityPolicy: {
            defaultSrc: ["'self'"],
            imgSrc: ["'self'", "data:"], // captcha images are data: URIs
            scriptSrc: ["'self'"],
            // shortcut: inline style attributes need this; move them to classes to tighten it
            styleSrc: ["'self'", "'unsafe-inline'"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            frameAncestors: ["'self'"],
        },
    }),
);

declare module "hono" {
    interface ContextRenderer {
        (content: string | Promise<string>, status?: ContentfulStatusCode):
            | Response
            | Promise<Response>;
    }
}

app.route("/api", api);

app.use(async (c, next) => {
    c.setRenderer((content, status) => {
        return c.html(<Layout>{content}</Layout>, status);
    });
    await next();
});

// this is placed here to inherit the layout app router
app.route("/auth", authRouter);
app.route("/admin", adminRouter);
app.route("/profile", profileRouter);

app.use("/static/*", serveStatic({ root: "./" }));

const apiRoutes: [string, [string, string][]][] = [
    [
        "Auth",
        [
            ["GET /api/auth/captcha", "captcha image (data URL) for the flows below"],
            ["POST /api/auth/signup", "name, email, password, captchaId, captchaText (+ inviteCode when restricted)"],
            ["POST /api/auth/login", "returns a token for the Authorization header"],
            ["POST /api/auth/logout", "clears the session cookie"],
        ],
    ],
    [
        "Files",
        [
            ["POST /api/file", "auth + rate limit; file, age, downloadCount, password"],
            ["GET /api/file/:id/info", "filename, size, downloads, expiresAt, locked"],
            ["POST /api/file/:id", "unlock a protected file: password, captchaId, captchaText"],
            ["GET /api/file/:id", "download (add ?access=<token> for protected files)"],
            ["DELETE /api/file/:id", "auth; delete one of your files (share url or id)"],
        ],
    ],
    [
        "Texts",
        [
            ["POST /api/text", "auth + rate limit; content, age, password"],
            ["GET /api/text/:id", "text content, 401 when password protected"],
            ["POST /api/text/:id", "unlock a protected text: password, captchaId, captchaText"],
            ["DELETE /api/text/:id", "auth; delete one of your texts (share url or id)"],
        ],
    ],
    [
        "Account",
        [
            ["GET /api/me", "profile, storage usage/quota, text count/limit"],
            ["POST /api/me", "name, email, newPassword, currentPassword"],
            ["GET /api/me/files?q=&page=", "your files, searchable by filename"],
            ["GET /api/me/texts?page=", "your saved texts"],
            ["DELETE /api/me/files", "delete all your files"],
        ],
    ],
    [
        "Admin",
        [
            ["GET /api/admin/users?q=&page=", "users with usage and limits"],
            ["POST /api/admin/users/:id/block", "toggle block"],
            ["POST /api/admin/users/:id/quota", "storage quota in MB (empty = default)"],
            ["POST /api/admin/users/:id/text-limit", "text limit (empty = default)"],
            ["DELETE /api/admin/users/:id/files", "delete all of a user's files"],
            ["DELETE /api/admin/users/:id/texts", "delete all of a user's texts"],
            ["POST /api/admin/signups", "toggle restricted signups"],
            ["GET /api/admin/invites", "unused invite codes"],
            ["POST /api/admin/invites", "create an invite code"],
            ["DELETE /api/admin/invites/:id", "revoke an unused invite code"],
        ],
    ],
];

// Api docs
app.get("/api", htmlAuth, async (c) => {
    const token = c.req
        .header("Cookie")
        ?.split(";")
        .find((x) => x.startsWith("token="))
        ?.split("=")[1];

    const url = new URL(c.req.url).origin;

    return c.render(
        <article class="card">
            <h2>API</h2>
            <p>you need to set Authorization header with Bearer token:</p>
            <p>Authorization: Bearer {token}</p>
            <p>
                Bodies can be JSON or form data. Errors are{" "}
                <code>{`{ "error": "..." }`}</code> with the matching status.
            </p>
            {apiRoutes.map(([group, routes]) => (
                <>
                    <h3>{group}</h3>
                    <ul>
                        {routes.map(([route, note]) => (
                            <li>
                                <code>{route}</code> — {note}
                            </li>
                        ))}
                    </ul>
                </>
            ))}
            <p>
                <code>
                    curl -X POST "{url}/api/file" --header "Content-Type:
                    multipart/form-data" --header "Authorization: Bearer{" "}
                    {token}" --form "file=@/path/to/file" --form "age=1d"
                </code>
            </p>
            <p>
                <code>
                    wget --content-disposition {url}/api/file/id
                </code>
            </p>
        </article>,
    );
});

// presets longer than MAX_AGE would be silently clamped by the server
const agePresets = ["10m", "1h", "6h", "1d", "7d", "30d"].filter(
    (age) => toUnixDate(age) <= maxAge,
);

const AgeField = () => (
    <div class="age-field">
        <label>
            How long link is Available
            <input
                type="text"
                name="age"
                value="1d"
                placeholder="10,10s,10m,10h,10d"
            />
        </label>
        <div class="age-presets">
            {agePresets.map((age) => (
                <button type="button" class="btn btn-sm" data-age={age}>
                    {age}
                </button>
            ))}
        </div>
    </div>
);

app.on("GET", ["/", "/file"], htmlAuth, async (c) => {
    const csrf = csrfToken(c);

    return c.render(
        <>
            <div class="forms">
                <article class="card">
                    <h4>Share file</h4>
                    <form
                        action="/file"
                        method="post"
                        enctype="multipart/form-data"
                    >
                        <CsrfInput token={csrf} />
                        <AgeField />
                        <label>
                            How many times can the link be downloaded
                            <input
                                type="number"
                                name="downloadCount"
                                defaultValue="100"
                                placeholder="100"
                            />
                        </label>
                        <label>
                            Password (optional)
                            <input
                                type="password"
                                name="password"
                                placeholder="leave empty for a public link"
                            />
                        </label>
                        <input type="file" name="file" required />

                        <button type="submit" class="btn">Upload</button>
                    </form>
                </article>
                <article class="card">
                    <h4>Share text</h4>
                    <form action="/text" method="post">
                        <CsrfInput token={csrf} />
                        <AgeField />
                        <label>
                            Password (optional)
                            <input
                                type="password"
                                name="password"
                                placeholder="leave empty for a public link"
                            />
                        </label>
                        <textarea
                            name="content"
                            required
                            placeholder="Paste your text here..."
                            style="min-height:200px"
                        ></textarea>
                        <button type="submit" class="btn">Share Text</button>
                    </form>
                </article>
            </div>
            <script src="/static/agePresets.js" type="module"></script>
        </>
    );
});

async function shareResult(origin: string, message: string, path: string) {
    const link = new URL(path, origin).toString();
    const qr = await QRCode.toString(link, { type: "svg", margin: 1 });

    return (
        <article class="card">
            <p>{message}</p>
            <div class="share-body">
                <div class="share-link">
                    <input
                        type="text"
                        value={link}
                        readonly
                        aria-label="Share link"
                    />
                    <button type="button" class="btn btn-sm" data-copy={link}>
                        Copy link
                    </button>
                </div>
                <div
                    class="qr"
                    role="img"
                    aria-label={`QR code for ${link}`}
                    dangerouslySetInnerHTML={{ __html: qr }}
                />
            </div>
            <script src="/static/result.js" type="module"></script>
        </article>
    );
}

app.post("/file", htmlAuth, limiter(), csrfCheck, htmlForm(shareFileSchema), async (c) => {
    const body = await c.req.parseBody();
    try {
        const url = await saveFile(body, c.get("jwtPayload")?.id);
        return c.render(
            await shareResult(
                new URL(c.req.url).origin,
                "Your file is ready to download at",
                `/file/${url}`,
            ),
        );
    } catch (e) {
        if (e instanceof HttpError) {
            return c.render(<p>{e.message}</p>, e.status);
        }

        return c.render(<p>Something went wrong</p>, 500);
    }
});

const FileInfo = (props: {
    file: Awaited<ReturnType<typeof getFileInfo>>;
    downloadUrl: string;
}) => (
    <article class="card">
        <header>
            <h4>filename: {props.file.filename}</h4>
        </header>
        <p>Download count: {props.file.downloadCount}</p>
        <p>Max download count: {props.file.maxDownloadCount}</p>
        <p>
            Expires at:{" "}
            <span id="expires-at" data-time={props.file.expiresAt}>
                {/* this will be replaced by client local time if js isn't blocked */}
                {formatDatetime(props.file.expiresAt)}
            </span>
        </p>
        <footer class="card-footer">
            <a href={props.downloadUrl} class="btn">Download</a>
        </footer>
        <script src="/static/clientTimestamp.js" type="module"></script>
    </article>
);

const PasswordForm = (props: {
    error?: string;
    captchaId: string;
    captcha: Buffer;
    csrf: string;
}) => (
    <article class="card">
        <header>
            <h4>Password protected</h4>
        </header>
        {props.error && <p class="result">{props.error}</p>}
        <form method="post">
            <CsrfInput token={props.csrf} />
            <label>
                Password <input type="password" name="password" required />
            </label>
            <input type="hidden" name="captchaId" value={props.captchaId} />
            <img
                class="captcha"
                src={`data:image/png;base64,${props.captcha.toString("base64")}`}
                alt="captcha"
            />
            <label>
                Enter Captcha{" "}
                <input
                    type="text"
                    name="captchaText"
                    required
                    autoComplete="off"
                />
            </label>
            <button type="submit" class="btn">Unlock</button>
        </form>
    </article>
);

async function renderPasswordForm(c: Context, error?: string) {
    const { id, buffer } = await generateCaptcha();

    return c.render(
        <PasswordForm
            error={error}
            captchaId={id}
            captcha={buffer}
            csrf={csrfToken(c)}
        />,
        error ? 403 : 200,
    );
}

app.get("/file/:id", ipLimiter(), htmlParam(shareParam), async (c) => {
    const id = c.req.param("id");

    try {
        const file = await getFileInfo(id);

        if (file.password) {
            return renderPasswordForm(c);
        }

        return c.render(
            <FileInfo file={file} downloadUrl={`/api/file/${id}`} />
        );
    } catch (error) {
        if (error instanceof HttpError) {
            return c.render(<p>{error.message}</p>, error.status);
        }
        return c.render(<p>Something went wrong</p>, 500);
    }
});

app.post("/file/:id", ipLimiter(), htmlParam(shareParam), csrfCheck, htmlForm(unlockSchema), async (c) => {
    const id = c.req.param("id");

    try {
        const { file, access } = await unlockFile(
            id,
            await c.req.parseBody(),
        );
        if (!access) return c.redirect(`/file/${id}`, 303);

        return c.render(
            <FileInfo
                file={file}
                downloadUrl={`/api/file/${id}?access=${access}`}
            />,
        );
    } catch (error) {
        if (error instanceof HttpError) {
            if (error.status === 403) {
                return renderPasswordForm(c, error.message);
            }
            return c.render(<p>{error.message}</p>, error.status);
        }
        return c.render(<p>Something went wrong</p>, 500);
    }
});

app.post("/text", htmlAuth, limiter(), csrfCheck, htmlForm(shareTextSchema), async (c) => {
    const body = await c.req.parseBody();
    try {
        const url = await saveText(body, c.get("jwtPayload")?.id);
        return c.render(
            await shareResult(
                new URL(c.req.url).origin,
                "Your text is available at",
                `/text/${url}`,
            ),
        );
    } catch (e) {
        if (e instanceof HttpError) {
            return c.render(<p>{e.message}</p>, e.status);
        }
        return c.render(<p>Something went wrong</p>, 500);
    }
});

const TextContent = (props: {
    text: Awaited<ReturnType<typeof getText>>;
}) => (
    <article class="card">
        <pre style="white-space:pre-wrap;word-break:break-word;max-width:100%;">
            {props.text.content}
        </pre>
        <p>
            Expires at:{" "}
            <span id="expires-at" data-time={props.text.expiresAt}>
                {formatDatetime(props.text.expiresAt)}
            </span>
        </p>
        <script src="/static/clientTimestamp.js" type="module"></script>
    </article>
);



app.get("/text/:id", ipLimiter(), htmlParam(shareParam), async (c) => {
    const id = c.req.param("id");

    try {
        const text = await getText(id);

        if (text.password) {
            return renderPasswordForm(c);
        }

        return c.render(<TextContent text={text} />);
    } catch (error) {
        if (error instanceof HttpError) {
            return c.render(<p>{error.message}</p>, error.status);
        }
        return c.render(<p>Something went wrong</p>, 500);
    }
});

app.post("/text/:id", ipLimiter(), htmlParam(shareParam), csrfCheck, htmlForm(unlockSchema), async (c) => {
    const id = c.req.param("id");

    try {
        const text = await unlockText(id, await c.req.parseBody());
        if (!text.password) return c.redirect(`/text/${id}`, 303);

        return c.render(<TextContent text={text} />);
    } catch (error) {
        if (error instanceof HttpError) {
            if (error.status === 403) {
                return renderPasswordForm(c, error.message);
            }
            return c.render(<p>{error.message}</p>, error.status);
        }
        return c.render(<p>Something went wrong</p>, 500);
    }
});

export default app;
