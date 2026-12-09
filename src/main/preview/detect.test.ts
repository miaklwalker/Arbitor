import { describe, expect, it } from "vitest";
import { detectPreview, fillPreview, savedPreview } from "./detect.ts";

describe("guessing how to preview a project", () => {
    it("builds a desktop app and opens it with its own data folder", () => {
        expect(detectPreview({ name: "arbiter", scripts: { build: "electron-vite build" }, devDependencies: { electron: "39" } }))
            .toEqual({ command: "npm run build && ARBITER_USER_DATA_DIR={dataDir} npx electron . --user-data-dir={dataDir}" });
    });

    it("runs a web dev server on a free port and shows its URL", () => {
        expect(detectPreview({ scripts: { dev: "vite" } })).toEqual({ command: "npm run dev -- --port {port}", url: "http://localhost:{port}" });
    });

    it("falls back to start, leaving the port to the PORT variable when the tool is unknown", () => {
        expect(detectPreview({ scripts: { start: "node server.js" } })).toEqual({ command: "npm run start", url: "http://localhost:{port}" });
    });

    it("gives up without a runnable script", () => {
        expect(detectPreview({ scripts: { test: "vitest" } })).toBeUndefined();
        expect(detectPreview(undefined)).toBeUndefined();
    });
});

describe("filling in a preview command", () => {
    it("quotes the data folder for the shell, since macOS paths have spaces", () => {
        const filled = fillPreview("app --data={dataDir} --port {port}", { port: 4173, dataDir: "/Users/me/Library/Application Support/it's" });
        expect(filled).toBe("app --data='/Users/me/Library/Application Support/it'\\''s' --port 4173");
    });

    it("leaves a URL unquoted", () => {
        expect(fillPreview("http://localhost:{port}", { port: 9, dataDir: "/x" }, false)).toBe("http://localhost:9");
    });
});

describe("a saved preview command", () => {
    it("reads it from the project's overrides", () => {
        expect(savedPreview({ preview: { command: " npm run dev ", url: "" } })).toEqual({ command: "npm run dev" });
        expect(savedPreview({ preview: { command: "" } })).toBeUndefined();
        expect(savedPreview(null)).toBeUndefined();
    });
});
