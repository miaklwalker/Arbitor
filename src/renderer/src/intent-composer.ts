/** Pure logic behind the intent modal's paragraph composer and its suggestions shelf. */

export type ShelfItem = {
    id: string;
    kind: "suggestion" | "saved";
    badge: "Suggested follow-up" | "Review proposal" | "Saved idea";
    meta: string;
    text: string;
};

export type ShelfTab = "suggestions" | "saved" | "all";

export function composerMetrics(text: string): string {
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const paragraphs = trimmed ? text.split("\n").length : 0;
    return `${words} ${words === 1 ? "word" : "words"} · ${paragraphs} ${paragraphs === 1 ? "paragraph" : "paragraphs"}`;
}

export function appendParagraph(current: string, addition: string): string {
    const base = current.trim();
    return base ? `${base}\n\n${addition}` : addition;
}

export function filterShelf(items: readonly ShelfItem[], tab: ShelfTab, query: string): ShelfItem[] {
    const needle = query.trim().toLowerCase();
    return items.filter((item) =>
        (tab === "all" || item.kind === (tab === "saved" ? "saved" : "suggestion"))
        && (!needle || item.text.toLowerCase().includes(needle) || item.badge.toLowerCase().includes(needle)),
    );
}

export function isStartShortcut(e: { key: string; metaKey: boolean; ctrlKey: boolean }): boolean {
    return e.key === "Enter" && (e.metaKey || e.ctrlKey);
}
