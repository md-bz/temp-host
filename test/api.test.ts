import "./setup";
import { describe, expect, test } from "bun:test";
import { api } from "../src/api";
import { saveFile } from "../src/helper";

describe("api downloads", () => {
    test("a hostile filename can't break or inject the download header", async () => {
        const url = await saveFile({
            file: new File(["payload"], 'bad"name\r\nX-Evil: 1.txt'),
        });

        const res = await api.request(`/file/${url}`);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("payload");

        const header = res.headers.get("content-disposition")!;
        expect(header).toBe(
            "attachment; filename=\"bad_name__X-Evil: 1.txt\"; " +
                "filename*=UTF-8''bad%22name%0D%0AX-Evil%3A%201.txt",
        );
        expect(res.headers.get("x-evil")).toBeNull();
    });
});
