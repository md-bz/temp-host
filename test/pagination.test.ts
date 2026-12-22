import "./setup";
import { describe, expect, test } from "bun:test";
import { PAGE_SIZE, pageCount } from "../src/pagination";

describe("pagination", () => {
    test("defaults to 20 items per page", () => {
        expect(PAGE_SIZE).toBe(20);
        expect(pageCount(11)).toBe(1);
        expect(pageCount(21)).toBe(2);
        expect(pageCount(11, 5)).toBe(3);
    });
});
