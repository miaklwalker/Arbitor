# Demo capture

Re-records `docs/media/demo.gif` and `docs/media/demo.mp4` from the real renderer (`src/renderer/`) using local simulated responses and zero agent quota.

## Prerequisites

Install `playwright-core` and `ffmpeg-static` in a temporary directory outside the repository so `package.json` and `package-lock.json` stay untouched:

```sh
mkdir -p /tmp/arbitor-capture-tools
npm --prefix /tmp/arbitor-capture-tools install playwright-core ffmpeg-static
```

If Playwright Chromium is not already cached under `~/Library/Caches/ms-playwright/`, install it once or point `PLAYWRIGHT_CHROMIUM_PATH` at an existing Chrome/Chromium binary:

```sh
/tmp/arbitor-capture-tools/node_modules/.bin/playwright install chromium
```

## Re-record

Run from the repository root:

```sh
node docs/media/capture/record.mjs
```

Environment overrides (optional):

- `CAPTURE_TOOLS_DIR`: path to the external tools folder (default `/tmp/arbitor-capture-tools`)
- `PLAYWRIGHT_CHROMIUM_PATH`: explicit Chromium binary path
- `FFMPEG_PATH`: explicit `ffmpeg` binary path

## Files

- `capture-entry.tsx` / `index.html` / `capture.css` / `vite.config.ts`: capture-only entry point that stubs `window.arbiter`, wraps `src/renderer/src/simulator.ts` (`createSession`) with scripted `Build & Test` and `Verify` canvas states, hides dev chrome, and renders captions + a visible cursor.
- `record.mjs`: builds the capture bundle with Vite, drives the 6-step story in headless Chromium while capturing screencast frames, and encodes `demo.mp4` (H.264, 1080p-class) and `demo.gif` (looping, <= 1280px wide, < 10 MB).
