/** Splits a unified diff into per-file sections keyed by path. */
export function splitPatch(patch: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const section of patch.split(/^(?=diff --git )/m)) {
        const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(section);
        if (m?.[2]) out.set(m[2], section);
    }
    return out;
}
