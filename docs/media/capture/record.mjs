import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";

const captureDir = import.meta.dirname;
const mediaDir = resolve(captureDir, "..");
const repoRoot = resolve(captureDir, "../../..");

const toolsDir = process.env.CAPTURE_TOOLS_DIR || "/tmp/arbitor-capture-tools";
const requireFromTools = createRequire(join(toolsDir, "package.json"));

let chromium;
let ffmpegPath;
try {
    ({ chromium } = requireFromTools("playwright-core"));
    ffmpegPath = process.env.FFMPEG_PATH || requireFromTools("ffmpeg-static");
} catch (err) {
    console.error(
        `Could not load playwright-core / ffmpeg-static from ${toolsDir}.\n` +
        `Run: mkdir -p ${toolsDir} && npm --prefix ${toolsDir} install playwright-core ffmpeg-static`,
    );
    throw err;
}

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
};

function findCachedChromium() {
    if (process.env.PLAYWRIGHT_CHROMIUM_PATH && existsSync(process.env.PLAYWRIGHT_CHROMIUM_PATH)) {
        return process.env.PLAYWRIGHT_CHROMIUM_PATH;
    }
    const cacheDir = join(process.env.HOME || "", "Library/Caches/ms-playwright");
    if (!existsSync(cacheDir)) return undefined;
    const dirs = readdirSync(cacheDir).filter((d) => d.startsWith("chromium-")).sort().reverse();
    for (const dir of dirs) {
        const candidates = [
            join(cacheDir, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
            join(cacheDir, dir, "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
            join(cacheDir, dir, "chrome-mac/Chromium.app/Contents/MacOS/Chromium"),
        ];
        for (const candidate of candidates) {
            if (existsSync(candidate)) return candidate;
        }
    }
    return undefined;
}

function runCommand(cmd, args, cwd = repoRoot) {
    return new Promise((resolveCmd, reject) => {
        const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
        child.on("error", reject);
        child.on("close", (code) => {
            if (code === 0) resolveCmd();
            else reject(new Error(`${cmd} exited with ${code}:\n${stderr}`));
        });
    });
}

function probeDuration(ffmpeg, filePath) {
    return new Promise((resolveDur) => {
        const child = spawn(ffmpeg, ["-i", filePath], { stdio: ["ignore", "pipe", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (d) => { stderr += d.toString(); });
        child.on("close", () => {
            const match = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
            if (!match) return resolveDur(0);
            const secs = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
            resolveDur(secs);
        });
    });
}

async function wait(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

async function smoothMove(page, x, y, steps = 22) {
    await page.mouse.move(x, y, { steps });
}

async function moveAndClick(page, locator, { steps = 20, pauseBefore = 200, pauseAfter = 180 } = {}) {
    try {
        await locator.waitFor({ state: "visible", timeout: 10_000 });
        await locator.scrollIntoViewIfNeeded();
        const box = await locator.boundingBox();
        if (!box) throw new Error("Target element has no bounding box.");
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await smoothMove(page, x, y, steps);
        if (pauseBefore > 0) await wait(pauseBefore);
        await page.mouse.down();
        await wait(65);
        await page.mouse.up();
        if (pauseAfter > 0) await wait(pauseAfter);
        return { x, y };
    } catch (err) {
        await page.screenshot({ path: "/tmp/arbitor-fail.png" }).catch(() => {});
        throw err;
    }
}

async function setCaption(page, text) {
    await page.evaluate((t) => window.__capture?.setCaption(t), text);
}

async function startScreencast(page, framesDir) {
    const cdp = await page.context().newCDPSession(page);
    const frames = [];
    let recording = true;

    cdp.on("Page.screencastFrame", async (event) => {
        if (!recording) return;
        const idx = frames.length;
        const filePath = join(framesDir, `frame_${String(idx).padStart(5, "0")}.png`);
        writeFileSync(filePath, Buffer.from(event.data, "base64"));
        const ts = event.metadata?.timestamp ?? Date.now() / 1000;
        frames.push({ filePath, ts });
        try {
            await cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId });
        } catch {
            // Ignore ack errors if closing.
        }
    });

    await cdp.send("Page.startScreencast", {
        format: "png",
        maxWidth: 1920,
        maxHeight: 1200,
        everyNthFrame: 1,
    });

    return {
        async stop() {
            const endWallSec = Date.now() / 1000;
            recording = false;
            try {
                await cdp.send("Page.stopScreencast");
            } catch {
                // Ignore if already closed.
            }
            return { frames, endWallSec };
        },
    };
}

function writeConcatManifest(frames, manifestPath) {
    if (frames.length === 0) throw new Error("No screencast frames were captured.");
    const lines = ["ffconcat version 1.0"];
    for (let i = 0; i < frames.length; i++) {
        const cur = frames[i];
        const nextTs = i + 1 < frames.length ? frames[i + 1].ts : cur.ts + 0.04;
        const dur = Math.max(0.016, nextTs - cur.ts);
        lines.push(`file '${cur.filePath.replace(/'/g, "'\\''")}'`);
        lines.push(`duration ${dur.toFixed(4)}`);
    }
    lines.push(`file '${frames[frames.length - 1].filePath.replace(/'/g, "'\\''")}'`);
    writeFileSync(manifestPath, lines.join("\n") + "\n");
}

async function main() {
    const workDir = mkdtempSync(join(tmpdir(), "arbitor-demo-"));
    const distDir = join(workDir, "dist");
    const framesDir = join(workDir, "frames");
    mkdirSync(framesDir, { recursive: true });

    const executablePath = findCachedChromium();
    let browser;

    try {
        console.log("Building capture bundle with Vite...");
        const viteBin = join(repoRoot, "node_modules/vite/bin/vite.js");
        await runCommand(process.execPath, [
            viteBin,
            "build",
            "--config", join(captureDir, "vite.config.ts"),
            "--outDir", distDir,
            "--emptyOutDir",
        ]);

        console.log(`Using Chromium: ${executablePath ?? "default"}`);
        browser = await chromium.launch({
            headless: true,
            ...(executablePath ? { executablePath } : {}),
            args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl"],
        });

        // 1344x840 CSS pixels (16:10) gives tall modals breathing room below the header and space at the bottom for captions;
        // 1.35x DPI produces ~1814x1134 crisp pixels (1080p-class MP4, scaled cleanly to <=1280px GIF).
        const context = await browser.newContext({
            viewport: { width: 1344, height: 840 },
            deviceScaleFactor: 1.35,
            colorScheme: "dark",
        });

        await context.route("http://arbitor.local/**", (route) => {
            const url = new URL(route.request().url());
            const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
            const filePath = resolve(distDir, rel);
            if (!filePath.startsWith(distDir) || !existsSync(filePath)) {
                return route.fulfill({ status: 404, body: "Not found" });
            }
            const contentType = MIME_TYPES[extname(filePath)] || "application/octet-stream";
            return route.fulfill({ status: 200, contentType, body: readFileSync(filePath) });
        });

        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
        page.on("console", (msg) => {
            if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
        });

        await page.goto("http://arbitor.local/", { waitUntil: "networkidle" });
        await page.evaluate(() => document.fonts.ready);

        // Open the Idea modal immediately if App started tucked away on the canvas.
        const showModalBtn = page.getByRole("button", { name: "Show modal" });
        if (await showModalBtn.isVisible().catch(() => false)) {
            await showModalBtn.click();
            await wait(450);
        }

        await page.mouse.move(400, 300);
        await wait(120);

        await setCaption(page, "1/6 · Describe a feature at Idea");
        await wait(80);

        const screencast = await startScreencast(page, framesDir);

        // ── Beat 1: Type a request at Idea and start ─────────────────────────────
        const promptText = "Let me pin or unpin a reading list article without opening it, with keyboard support.";
        const textarea = page.getByRole("textbox", { name: "Intent" });
        await moveAndClick(page, textarea, { steps: 16, pauseBefore: 140, pauseAfter: 140 });
        await page.keyboard.type(promptText, { delay: 28 });
        if ((await textarea.inputValue()) !== promptText) {
            await textarea.fill(promptText);
        }
        await wait(350);

        const startBtn = page.getByRole("button", { name: /Start/ });
        await moveAndClick(page, startBtn, { steps: 18, pauseBefore: 200, pauseAfter: 300 });

        // ── Beat 2: Design Arena — competing prototypes side by side; pick one ──
        await setCaption(page, "2/6 · Competing prototypes — pick one");
        const filmstripBtn = page.getByRole("button", { name: /Filmstrip/ });
        if (await filmstripBtn.isVisible().catch(() => false)) {
            await filmstripBtn.click();
            await wait(280);
        }
        await wait(800);
        const middleCardBtn = page.getByRole("button", { name: "Select B →" });
        if (await middleCardBtn.isVisible().catch(() => false)) {
            const box = await middleCardBtn.boundingBox();
            if (box) await smoothMove(page, box.x + box.width / 2, box.y - 90, 16);
            await wait(320);
        }
        const selectABtn = page.getByRole("button", { name: "Select A →" });
        await moveAndClick(page, selectABtn, { steps: 18, pauseBefore: 220, pauseAfter: 340 });

        // ── Beat 3: Behavior — confirm ───────────────────────────────────────────
        await setCaption(page, "3/6 · Confirm the behavior spec");
        await wait(480);
        const agreeBtn = page.getByRole("button", { name: "Agree / True", exact: true });
        await moveAndClick(page, agreeBtn, { steps: 16, pauseBefore: 180, pauseAfter: 380 });
        const importantBtn = page.getByRole("button", { name: "Important", exact: true });
        await moveAndClick(page, importantBtn, { steps: 14, pauseBefore: 160, pauseAfter: 220 });
        const sendBtn = page.getByRole("button", { name: "Send answers", exact: true });
        await moveAndClick(page, sendBtn, { steps: 16, pauseBefore: 180, pauseAfter: 260 });

        // ── Beat 4: Build & Test / Verify — agents working on the canvas ─────────
        await setCaption(page, "4/6 · Parallel agents build & verify");
        await smoothMove(page, 180, 620, 16);
        await wait(2700);
        await page.evaluate(() => window.__capture?.advanceToVerify());
        await wait(2100);
        await page.evaluate(() => window.__capture?.advanceToReview());
        await wait(350);

        // ── Beat 5: Final Review — diff and live preview; Pass ───────────────────
        await setCaption(page, "5/6 · Inspect diff & preview, then Pass");
        await wait(550);
        // Click Pin inside the live preview iframe to show the working toggle.
        const livePinBtn = page.frameLocator('iframe[title="The feature branch running"]').getByRole("button", { name: "Pin" });
        await moveAndClick(page, livePinBtn, { steps: 18, pauseBefore: 160, pauseAfter: 350 });

        const inspectDiffBtn = page.getByRole("button", { name: "Inspect diff" });
        await moveAndClick(page, inspectDiffBtn, { steps: 16, pauseBefore: 160, pauseAfter: 180 });
        const articleFileBtn = page.getByRole("button", { name: /src\/Article\.tsx/ });
        await moveAndClick(page, articleFileBtn, { steps: 16, pauseBefore: 160, pauseAfter: 200 });

        const passBtn = page.getByRole("button", { name: /Pass ✓/ });
        await passBtn.scrollIntoViewIfNeeded();
        await wait(1150);
        await moveAndClick(page, passBtn, { steps: 18, pauseBefore: 220, pauseAfter: 650 });

        // ── Beat 6: Flow suggests a new stage; Accept & save; nodes make room ────
        await setCaption(page, "6/6 · Accept suggested stage");
        const viewFlowBtn = page.getByRole("button", { name: "View flow" });
        await moveAndClick(page, viewFlowBtn, { steps: 18, pauseBefore: 180, pauseAfter: 800 });

        const acceptBtn = page.getByRole("button", { name: "Accept & save" });
        await moveAndClick(page, acceptBtn, { steps: 18, pauseBefore: 260, pauseAfter: 2500 });

        const { frames } = await screencast.stop();
        console.log(`Captured ${frames.length} screencast frames.`);
        if (errors.length) {
            console.warn("Browser errors observed:\n" + errors.join("\n"));
        }

        await context.close();

        const manifestPath = join(workDir, "frames.txt");
        writeConcatManifest(frames, manifestPath);

        mkdirSync(mediaDir, { recursive: true });
        const mp4Path = join(mediaDir, "demo.mp4");
        const gifPath = join(mediaDir, "demo.gif");
        const palettePath = join(workDir, "palette.png");

        // 1. Encode 1080p-class H.264 MP4 (24 fps CFR, 1728x1080 exact 16:10)
        await runCommand(ffmpegPath, [
            "-y",
            "-f", "concat",
            "-safe", "0",
            "-i", manifestPath,
            "-fps_mode", "cfr",
            "-r", "24",
            "-vf", "scale=1728:1080:flags=lanczos",
            "-c:v", "libx264",
            "-preset", "slow",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            "-an",
            mp4Path,
        ]);

        // 2. Encode looping GIF <= 1280px wide, < 10 MB, readable at 900px
        const gifFilters = "fps=14,scale=1152:-1:flags=lanczos";
        await runCommand(ffmpegPath, [
            "-y",
            "-i", mp4Path,
            "-vf", `${gifFilters},palettegen=max_colors=192:stats_mode=diff`,
            palettePath,
        ]);
        await runCommand(ffmpegPath, [
            "-y",
            "-i", mp4Path,
            "-i", palettePath,
            "-lavfi", `${gifFilters} [x]; [x][1:v] paletteuse=dither=sierra2_4a:diff_mode=rectangle`,
            "-loop", "0",
            gifPath,
        ]);

        const mp4Duration = await probeDuration(ffmpegPath, mp4Path);
        const gifDuration = await probeDuration(ffmpegPath, gifPath);
        const mp4Size = statSync(mp4Path).size;
        const gifSize = statSync(gifPath).size;
        console.log(`Created ${mp4Path}: ${(mp4Size / 1024 / 1024).toFixed(2)} MB (${mp4Duration.toFixed(2)}s)`);
        console.log(`Created ${gifPath}: ${(gifSize / 1024 / 1024).toFixed(2)} MB (${gifDuration.toFixed(2)}s)`);
    } finally {
        if (browser) await browser.close();
        rmSync(workDir, { recursive: true, force: true });
    }
}

await main();
