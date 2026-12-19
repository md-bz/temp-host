import { createCanvas } from "@napi-rs/canvas";
import { Captcha } from "captcha-canvas";
import { nanoid } from "nanoid";
import { toUnixDate } from "./helper";
import { redisClient } from "./db/redis";

const WIDTH = 320;
const HEIGHT = 110;
const COLORS = ["#f8fafc", "#93c5fd", "#f9a8d4", "#fde68a", "#86efac"];

// shift pixels along sine waves so lines/letters ripple without needing fonts
function warp(ctx: any) {
    const img = ctx.getImageData(0, 0, WIDTH, HEIGHT);
    const src = new Uint8ClampedArray(img.data);
    const out = ctx.createImageData(WIDTH, HEIGHT);
    const phase = Math.random() * Math.PI * 2;

    for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
            const sx = Math.round(
                x +
                    Math.sin(y * 0.12 + phase) * 5 +
                    Math.sin(x * 0.07 + y * 0.05) * 1.75,
            );
            const sy = Math.round(
                y + Math.sin(x * 0.09 + phase) * 3 + Math.cos(y * 0.09) * 1.2,
            );
            const oi = (y * WIDTH + x) * 4;
            if (sx >= 0 && sx < WIDTH && sy >= 0 && sy < HEIGHT) {
                const si = (sy * WIDTH + sx) * 4;
                out.data[oi] = src[si];
                out.data[oi + 1] = src[si + 1];
                out.data[oi + 2] = src[si + 2];
                out.data[oi + 3] = src[si + 3];
            } else {
                out.data[oi] = 11;
                out.data[oi + 1] = 15;
                out.data[oi + 2] = 22;
                out.data[oi + 3] = 255;
            }
        }
    }
    ctx.putImageData(out, 0, 0);
}

export async function generateCaptcha() {
    const canvas = createCanvas(WIDTH, HEIGHT);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#0b0f16";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    //@ts-ignore @napi-rs/canvas context is compatible but not the DOM type
    const captcha = new Captcha({ ctx });
    captcha.addDecoy({ total: 28, size: 18, color: "#64748b", opacity: 0.8 });
    captcha.drawCaptcha({
        size: 44,
        font: "bold Sans",
        skew: true,
        rotate: 22,
        colors: COLORS,
        opacity: 1,
    });
    captcha.drawTrace({ color: "#7aa2f7", size: 2, opacity: 0.7 });
    captcha.addDecoy({ total: 12, size: 18, color: "#94a3b8", opacity: 0.6 });
    const text = captcha.text;

    for (let i = 0; i < 140; i++) {
        ctx.globalAlpha = 0.25 + Math.random() * 0.4;
        ctx.fillStyle = ["#94a3b8", "#7aa2f7", "#f472b6"][i % 3];
        ctx.fillRect(Math.random() * WIDTH, Math.random() * HEIGHT, 2, 2);
    }

    warp(ctx);

    const id = nanoid();

    await redisClient.set(
        `captcha:${id}`,
        text,
        "EX",
        toUnixDate("10m") / 1000,
    );

    return { id, buffer: canvas.toBuffer("image/png") };
}

export async function isCaptchaValid(id: string, text: string) {
    const captcha = await redisClient.get(`captcha:${id}`);
    if (!captcha) return false;

    await redisClient.del(`captcha:${id}`);

    if (!captcha || captcha.toLowerCase() !== text.toLowerCase()) {
        return false;
    }
    return true;
}
