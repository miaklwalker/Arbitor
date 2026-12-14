import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const repoRoot = resolve(import.meta.dirname, "../../..");

export default defineConfig({
    root: import.meta.dirname,
    resolve: {
        alias: {
            "#shared": resolve(repoRoot, "src/shared"),
        },
    },
    plugins: [react(), tailwindcss()],
    server: {
        fs: {
            allow: [repoRoot],
        },
    },
});
