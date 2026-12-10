/** What the final-review card shows beside the previews: the asked-for items and how long it took. */

export interface ReviewRequirement {
    tag: string;
    text: string;
}

export interface ReviewDuration {
    label: "design" | "build" | "total";
    ms: number;
}

const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const LIST_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*(?:```|~~~)/;

function plainText(markdown: string): string {
    // Code spans are set aside so their underscores and asterisks aren't read as emphasis.
    const code: string[] = [];
    return markdown
        .replace(/`+([^`]+)`+/g, (_, inner: string) => `\u0000${code.push(inner) - 1}\u0000`)
        .replace(/(\*\*\*|\*\*|\*|~~)(?=\S)(.*?\S)\1/g, "$2")
        .replace(/(?<![\p{L}\p{N}])(___|__|_)(?=\S)(.*?\S)\1(?![\p{L}\p{N}])/gu, "$2")
        .replace(/\u0000(\d+)\u0000/g, (_, index: string) => code[Number(index)] ?? "")
        .replace(/^\s*\[[ xX]\]\s+/, "")
        .replace(/^\s*\d+[.)]\s+/, "")
        .trim();
}

/** The top-level list items under the first heading called `name`, subsections included. */
function itemsUnder(lines: readonly string[], name: string): string[] {
    const items: string[] = [];
    let level = 0;
    let indent: number | null = null;
    let open = false;
    let fenced = false;
    for (const line of lines) {
        if (FENCE.test(line)) {
            fenced = !fenced;
            open = false;
            continue;
        }
        if (fenced) continue;
        const heading = HEADING.exec(line);
        if (heading) {
            const depth = heading[1]!.length;
            if (level && depth <= level) {
                if (items.length) break;
                level = 0;
            }
            if (!level && plainText(heading[2]!).replace(/:$/, "").toLowerCase() === name) level = depth;
            indent = null;
            open = false;
            continue;
        }
        if (!level) continue;
        const item = LIST_ITEM.exec(line);
        if (item) {
            indent ??= item[1]!.length;
            // Nested bullets elaborate on their parent; they aren't requirements of their own.
            open = item[1]!.length <= indent;
            if (open) items.push(item[2]!.trim());
        } else if (open && /^\s+\S/.test(line)) {
            items[items.length - 1] += ` ${line.trim()}`;
        } else {
            open = false;
        }
    }
    return items.map(plainText).filter(Boolean);
}

export function extractRequirements(specMarkdown: string | undefined): ReviewRequirement[] {
    const lines = (specMarkdown ?? "").split(/\r?\n/);
    const accepted = itemsUnder(lines, "acceptance criteria");
    const items = accepted.length ? accepted : itemsUnder(lines, "requirements");
    return items.map((text, index) => ({ tag: `R${index + 1}`, text }));
}

export function reviewDurations(runs: ReadonlyArray<{ stage: string; activeMs: number | null }>): ReviewDuration[] {
    const sum = (...stages: string[]) => runs
        .filter((run) => !stages.length || stages.includes(run.stage))
        .reduce((ms, run) => ms + (run.activeMs ?? 0), 0);
    const staged: ReviewDuration[] = [
        { label: "design", ms: sum("design") },
        { label: "build", ms: sum("parallel", "build") },
    ];
    return [...staged.filter((duration) => duration.ms > 0), { label: "total", ms: sum() }];
}
