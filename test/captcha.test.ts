import "./setup";
import { captchaStore } from "./setup";
import { describe, expect, test } from "bun:test";
import { generateCaptcha, isCaptchaValid } from "../src/captcha";

//the 8-byte file signature every png starts with
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe("captcha", () => {
    test("generates a PNG and accepts the answer once, case-insensitively", async () => {
        const { id, buffer } = await generateCaptcha();

        expect(id.length).toBeGreaterThan(0);
        expect(Array.from(buffer.subarray(0, 8))).toEqual(PNG_MAGIC);

        const answer = captchaStore.get(`captcha:${id}`)!;
        expect(answer.length).toBeGreaterThan(0);

        expect(await isCaptchaValid(id, answer.toLowerCase())).toBe(true);
        // the answer is consumed, so it can't be replayed
        expect(await isCaptchaValid(id, answer)).toBe(false);
    });

    test("a wrong answer is rejected and consumes the captcha", async () => {
        const { id } = await generateCaptcha();
        const answer = captchaStore.get(`captcha:${id}`)!;

        expect(await isCaptchaValid(id, `${answer}-wrong`)).toBe(false);
        expect(await isCaptchaValid(id, answer)).toBe(false);
    });

    test("an unknown id is rejected", async () => {
        expect(await isCaptchaValid("no-such-captcha", "whatever")).toBe(false);
    });
});
