const contentTags = new Set([
    "article", "section", "main", "header", "footer", "aside", "figure", "figcaption", "div", "span", "p", "h1", "h2", "h3", "h4",
    "strong", "em", "small", "blockquote", "pre", "code", "br", "hr",
    "ul", "ol", "li", "dl", "dt", "dd", "table", "caption", "thead", "tbody", "tr", "th", "td",
]);

/** Project the model's markup into static elements inside an inert template. */
export function questionPreviewDocument(html: string): string {
    const source = document.createElement("template");
    source.innerHTML = html;
    const output = document.createElement("template");

    function appendContent(source: ParentNode, destination: ParentNode): void {
        // Iterative traversal keeps deeply nested markup from exhausting the call stack.
        const pending: { source: ParentNode; destination: ParentNode }[] = [{ source, destination }];
        while (pending.length) {
            const pair = pending.pop();
            if (!pair) break;
            for (const child of pair.source.childNodes) {
                if (child.nodeType === Node.TEXT_NODE) {
                    pair.destination.append(document.createTextNode(child.textContent ?? ""));
                } else if (child instanceof HTMLElement && contentTags.has(child.localName)) {
                    const element = document.createElement(child.localName);
                    const style = child.getAttribute("style");
                    if (style) element.setAttribute("style", style);
                    pair.destination.append(element);
                    pending.push({ source: child, destination: element });
                }
            }
        }
    }
    appendContent(source.content, output.content);

    return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
        + '<meta name="color-scheme" content="light dark"><body style="font: 14px system-ui; margin: 12px; overflow-wrap: anywhere">'
        + output.innerHTML + "</body>";
}
