// Request schemas (valibot) shared by the HTML routes and the JSON API.
import { createMiddleware } from "hono/factory";
import { vValidator } from "@hono/valibot-validator";
import * as v from "valibot";

const text = v.optional(v.string());
const digits = v.pipe(v.string(), v.regex(/^\d+$/, "Invalid id"));
const page = v.optional(v.pipe(v.string(), v.regex(/^\d+$/, "Invalid page")));
const search = v.optional(v.pipe(v.string(), v.maxLength(200, "Search is too long")));
const captcha = {
    captchaId: v.pipe(v.string(), v.minLength(1, "Captcha is required")),
    captchaText: v.pipe(v.string(), v.minLength(1, "Captcha is required")),
};

// --- bodies -------------------------------------------------------------

export const signupSchema = v.object({
    name: v.pipe(v.string(), v.minLength(1, "Name is required")),
    email: v.pipe(v.string(), v.email("Invalid email")),
    password: v.pipe(v.string(), v.minLength(1, "Password is required")),
    inviteCode: text,
    ...captcha,
});

export const loginSchema = v.object({
    email: v.pipe(v.string(), v.email("Invalid email")),
    password: v.pipe(v.string(), v.minLength(1, "Password is required")),
    ...captcha,
});

export const unlockSchema = v.object({
    password: v.pipe(v.string(), v.minLength(1, "Password is required")),
    ...captcha,
});

export const shareFileSchema = v.object({
    file: v.instance(File, "No file sent"),
    age: text,
    downloadCount: v.optional(
        v.union([
            v.literal(""),
            v.pipe(v.string(), v.regex(/^\d+$/, "Invalid download count")),
        ]),
    ),
    password: text,
});

export const shareTextSchema = v.object({
    content: v.pipe(v.string(), v.minLength(1, "no content sent")),
    age: text,
    password: text,
});

export const profileSchema = v.object({
    name: text,
    email: v.optional(
        v.union([v.literal(""), v.pipe(v.string(), v.email("Invalid email"))]),
    ),
    newPassword: text,
    currentPassword: text,
});

// empty means "use the default"
const amount = v.optional(
    v.union([
        v.number(),
        v.pipe(v.string(), v.regex(/^\d*$/, "Expected a number")),
    ]),
);

export const quotaForm = v.object({ quota: amount, back: text });
export const quotaJson = v.object({ mb: amount });
export const textLimitForm = v.object({ limit: amount, back: text });
export const textLimitJson = v.object({ limit: amount });
export const backForm = v.object({ back: text });

// --- query and params ---------------------------------------------------

export const searchQuery = v.object({ q: search, page });
export const filesQuery = v.object({ q: search, page, tpage: page });
export const textPageQuery = v.object({ page });
export const accessQuery = v.object({ access: text });

export const idParam = v.object({ id: digits });
export const shareParam = v.object({
    id: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]+$/, "Invalid id")),
});
export const kindParam = v.object({
    kind: v.picklist(["files", "texts"], "Invalid kind"),
    id: digits,
});

// --- route helpers ------------------------------------------------------

// the hook also runs on success, where there are no issues to report
const htmlError = (result: any, c: any) =>
    result.success
        ? undefined
        : c.render(<p>{v.summarize(result.issues)}</p>, 400);

const jsonError = (result: any, c: any) =>
    result.success
        ? undefined
        : c.json({ error: v.summarize(result.issues) }, 400);

// valibot's object schema quietly treats a JSON array as an empty object
const objectInput = (schema: any) =>
    v.pipe(
        v.custom(
            (input) =>
                typeof input === "object" &&
                input !== null &&
                !Array.isArray(input),
            "Invalid body",
        ),
        schema,
    );

export const htmlForm = (schema: any) =>
    vValidator("form", objectInput(schema), htmlError);
export const htmlQuery = (schema: any) =>
    vValidator("query", schema, htmlError);
export const htmlParam = (schema: any) =>
    vValidator("param", schema, htmlError);

const isJson = (c: any) =>
    !!c.req.header("Content-Type")?.includes("application/json");

// the API accepts JSON and form data on the same route
export const apiBody = (schema: any) =>
    createMiddleware(async (c, next) =>
        vValidator(
            isJson(c) ? "json" : "form",
            objectInput(schema),
            jsonError,
        )(c, next),
    );

export const apiQuery = (schema: any) =>
    vValidator("query", schema, jsonError);
export const apiParam = (schema: any) =>
    vValidator("param", schema, jsonError);

export const validBody = (c: any) =>
    isJson(c) ? c.req.valid("json") : c.req.valid("form");
