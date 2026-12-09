import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

export default defineConfig({
    main: {
        resolve: { alias: { "#shared": resolve("src/shared") } },
        build: { rollupOptions: { input: { index: resolve("src/main/index.ts") } } },
    },
    preload: {
        resolve: { alias: { "#shared": resolve("src/shared") } },
        build: {
            rollupOptions: {
                input: { index: resolve("src/preload/index.ts") },
                // A sandboxed preload must be CommonJS.
                output: { format: "cjs", entryFileNames: "[name].cjs" },
            },
        },
    },
    renderer: {
        resolve: { alias: { "#shared": resolve("src/shared") } },
        plugins: [react(), tailwindcss()],
    },
});
