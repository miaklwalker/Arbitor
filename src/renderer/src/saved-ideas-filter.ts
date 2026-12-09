export function filterSavedIdeas<T extends { id: string; title: string; prompt: string }>(
    ideas: readonly T[],
    query: string,
    keepId?: string,
): T[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [...ideas];

    return ideas.filter((idea) =>
        idea.id === keepId || idea.title.toLowerCase().includes(needle) || idea.prompt.toLowerCase().includes(needle),
    );
}

export function highlightMatches(text: string, query: string): { text: string; match: boolean }[] {
    if (!text) return [];
    const needle = query.trim().toLowerCase();
    if (!needle) return [{ text, match: false }];

    // Keep offsets in the original text: lowercasing a character can change its length.
    const characters = [...text];
    const offsets = [0];
    let offset = 0;
    for (const character of characters) {
        offset += character.length;
        offsets.push(offset);
    }

    const segments: { text: string; match: boolean }[] = [];
    let cursor = 0;
    let unmatchedStart = 0;
    while (cursor < characters.length) {
        let lowered = "";
        let end = cursor;
        while (end < characters.length && lowered.length < needle.length) {
            lowered += characters[end]!.toLowerCase();
            end++;
            if (!needle.startsWith(lowered)) break;
        }

        if (lowered === needle) {
            if (unmatchedStart < cursor) {
                segments.push({ text: text.slice(offsets[unmatchedStart], offsets[cursor]), match: false });
            }
            segments.push({ text: text.slice(offsets[cursor], offsets[end]), match: true });
            cursor = end;
            unmatchedStart = end;
        } else {
            cursor++;
        }
    }
    if (unmatchedStart < characters.length) {
        segments.push({ text: text.slice(offsets[unmatchedStart]), match: false });
    }
    return segments;
}
