import "./setup";
import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { profileRouter } from "../src/profile";
import { signToken } from "../src/account";
import { saveFile, saveText } from "../src/helper";
import { makeUser } from "./util";

declare module "hono" {
    interface ContextRenderer {
        (content: string | Promise<string>, status?: ContentfulStatusCode):
            | Response
            | Promise<Response>;
    }
}

const app = new Hono();
app.use(async (c, next) => {
    c.setRenderer((content, status) => c.html(<>{content}</>, status));
    await next();
});
app.route("/profile", profileRouter);

describe("profile files", () => {
    test("shows a locked badge for password-protected files and texts", async () => {
        const user = await makeUser();
        const token = await signToken(user.id);

        const publicUrl = await saveFile(
            { file: new File(["a"], "public.txt"), age: "1h" },
            user.id,
        );
        const lockedUrl = await saveFile(
            {
                file: new File(["b"], "secret.txt"),
                age: "1h",
                password: "pw",
            },
            user.id,
        );
        const textUrl = await saveText({ content: "public", age: "1h" }, user.id);
        await saveText(
            { content: "secret", age: "1h", password: "pw" },
            user.id,
        );

        const res = await app.request("/profile/files", {
            headers: { cookie: `token=${token}` },
        });
        expect(res.status).toBe(200);
        const html = await res.text();

        expect(html.match(/class="badge">locked/g)?.length).toBe(2);
        expect(html).toContain(`href="/file/${publicUrl}"`);
        expect(html).toContain(`href="/file/${lockedUrl}"`);
        expect(html).toContain(`href="/text/${textUrl}"`);
        expect(html.match(/>Share<\/a>/g)?.length).toBe(4);
    });
});
