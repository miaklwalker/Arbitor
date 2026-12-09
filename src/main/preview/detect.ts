/**
 * How to run a project's feature branch so you can see it at Review.
 * `{port}` and `{dataDir}` in either field are filled in when it starts.
 * With a URL it's a web app shown inside Review; without one it opens its own window.
 */
export interface PreviewConfig {
    command: string;
    url?: string;
}

interface PackageJson {
    name?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
}

const PORT_AWARE = /\b(vite|next|astro|nuxt|remix|svelte-kit|webpack(-dev-server| serve))\b/;

/** A best guess from package.json; you can edit and save another one per project. */
export function detectPreview(pkg: unknown): PreviewConfig | undefined {
    if (!pkg || typeof pkg !== "object") return undefined;
    const { scripts = {}, dependencies = {}, devDependencies = {} } = pkg as PackageJson;
    if ("electron" in dependencies || "electron" in devDependencies) {
        // A desktop app: build the branch, then open it with a throwaway data folder.
        return { command: `${scripts.build ? "npm run build && " : ""}ARBITER_USER_DATA_DIR={dataDir} npx electron . --user-data-dir={dataDir}` };
    }
    const script = scripts.dev ? "dev" : scripts.start ? "start" : undefined;
    if (!script) return undefined;
    const flag = PORT_AWARE.test(scripts[script] ?? "") ? " -- --port {port}" : "";
    return { command: `npm run ${script}${flag}`, url: "http://localhost:{port}" };
}

/** Fills `{port}` and `{dataDir}`; in a shell command the folder is quoted, since paths like "Application Support" have spaces. */
export function fillPreview(template: string, vars: { port: number; dataDir: string }, shell = true): string {
    const dir = shell ? `'${vars.dataDir.replaceAll("'", `'\\''`)}'` : vars.dataDir;
    return template.replaceAll("{port}", String(vars.port)).replaceAll("{dataDir}", dir);
}

/** Saved preview settings live in the project's `overrides` under `preview`. */
export function savedPreview(overrides: unknown): PreviewConfig | undefined {
    const preview = (overrides as { preview?: unknown } | null)?.preview as { command?: unknown; url?: unknown } | undefined;
    if (!preview || typeof preview.command !== "string" || !preview.command.trim()) return undefined;
    return { command: preview.command.trim(), ...(typeof preview.url === "string" && preview.url.trim() ? { url: preview.url.trim() } : {}) };
}
