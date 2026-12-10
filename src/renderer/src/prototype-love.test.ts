import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Action, ModalView, Prototype } from "#shared/contract.ts";
import { ModalBody } from "./modal.tsx";
import { designStatusLine, shouldToggleLove } from "./prototype-love.ts";

type DesignModal = Extract<ModalView, { kind: "design" }>;

function proto(id: string, name: string, over: Partial<Prototype> = {}): Prototype {
    const tag = over.tag ?? id.padStart(2, "0");
    return {
        id,
        tag,
        name,
        pitch: `${name} pitch`,
        html: `<div>${name}</div>`,
        modelKey: "Opus",
        ...over,
    };
}

function designModal(prototypes: Prototype[], over: Partial<DesignModal> = {}): DesignModal {
    return {
        kind: "design",
        prototypes,
        modelCount: new Set(prototypes.map((p) => p.modelKey)).size,
        revisionFeedback: "",
        ...over,
    };
}

function renderDesign(modal: DesignModal): string {
    return renderToStaticMarkup(
        createElement(ModalBody, {
            modal,
            permission: null,
            specGap: null,
            act: () => {},
        }),
    );
}

interface ElementLike {
    type?: unknown;
    props?: { children?: unknown; onClick?: () => void; [key: string]: unknown };
}

function textContent(node: unknown): string {
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textContent).join("");
    if (node && typeof node === "object" && "props" in node) {
        return textContent((node as ElementLike).props?.children);
    }
    return "";
}

function collectButtons(node: unknown, out: ElementLike[] = []): ElementLike[] {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
        for (const child of node) collectButtons(child, out);
        return out;
    }
    const el = node as ElementLike;
    if (typeof el.type === "function") {
        const rendered = (el.type as (props: unknown) => unknown)(el.props);
        return collectButtons(rendered, out);
    }
    if (el.type === "button") {
        out.push(el);
    }
    if (el.props?.children !== undefined) {
        collectButtons(el.props.children, out);
    }
    return out;
}

describe("designStatusLine", () => {
    it("returns the default prompt when nothing is loved, hidden, or picked", () => {
        expect(
            designStatusLine({
                prototypes: [proto("1", "Alpha"), proto("2", "Beta")],
                hiddenIds: [],
            }),
        ).toBe("Love as many as you like. It doesn't select anything.");

        expect(designStatusLine({ prototypes: [], hiddenIds: [] })).toBe(
            "Love as many as you like. It doesn't select anything.",
        );
    });

    it("counts loved prototypes when none is picked, including loving one or all", () => {
        expect(
            designStatusLine({
                prototypes: [proto("1", "Alpha", { loved: true }), proto("2", "Beta")],
                hiddenIds: [],
            }),
        ).toBe("1 loved. Nothing selected yet.");

        expect(
            designStatusLine({
                prototypes: [
                    proto("1", "Alpha", { loved: true }),
                    proto("2", "Beta", { loved: true }),
                    proto("3", "Gamma"),
                ],
                hiddenIds: [],
            }),
        ).toBe("2 loved. Nothing selected yet.");

        expect(
            designStatusLine({
                prototypes: [
                    proto("1", "Alpha", { loved: true }),
                    proto("2", "Beta", { loved: true }),
                    proto("3", "Gamma", { loved: true }),
                ],
                hiddenIds: [],
            }),
        ).toBe("3 loved. Nothing selected yet.");
    });

    it("shows Building from [name] when picked and lists only other loved prototypes", () => {
        expect(
            designStatusLine({
                prototypes: [proto("1", "A"), proto("2", "B")],
                hiddenIds: [],
                pickedId: "1",
            }),
        ).toBe("Building from A.");

        // Loving the picked prototype itself does not repeat it as unused.
        expect(
            designStatusLine({
                prototypes: [proto("1", "A", { loved: true }), proto("2", "B")],
                hiddenIds: [],
                pickedId: "1",
            }),
        ).toBe("Building from A.");

        expect(
            designStatusLine({
                prototypes: [
                    proto("1", "A", { loved: true }),
                    proto("2", "B", { loved: true }),
                    proto("3", "C", { loved: true }),
                ],
                hiddenIds: [],
                pickedId: "1",
            }),
        ).toBe("Building from A. Also loved, not used to build: B, C.");
    });

    it("gives Building from precedence over hidden cards", () => {
        expect(
            designStatusLine({
                prototypes: [proto("1", "A"), proto("2", "X")],
                hiddenIds: ["2"],
                pickedId: "1",
            }),
        ).toBe("Building from A.");

        expect(
            designStatusLine({
                prototypes: [proto("1", "A"), proto("2", "X"), proto("3", "B", { loved: true })],
                hiddenIds: ["2"],
                pickedId: "1",
            }),
        ).toBe("Building from A. Also loved, not used to build: B.");
    });

    it("lists hidden cards and appends still-loved suffix for any loved hidden card when nothing is picked", () => {
        expect(
            designStatusLine({
                prototypes: [proto("1", "X"), proto("2", "Y")],
                hiddenIds: ["1", "2"],
            }),
        ).toBe("Hidden: X, Y");

        expect(
            designStatusLine({
                prototypes: [proto("1", "X"), proto("2", "Y", { loved: true })],
                hiddenIds: ["1", "2"],
            }),
        ).toBe("Hidden: X, Y (still loved ♥)");

        expect(
            designStatusLine({
                prototypes: [proto("1", "X", { loved: true }), proto("2", "Y", { loved: true })],
                hiddenIds: ["1", "2"],
            }),
        ).toBe("Hidden: X (still loved ♥), Y (still loved ♥)");
    });
});

describe("shouldToggleLove (L-key guard)", () => {
    const plain = { metaKey: false, ctrlKey: false, altKey: false, targetIsTextField: false };

    it("returns true only for l or L without modifiers, outside text fields, over a non-hidden card", () => {
        expect(shouldToggleLove({ key: "l", ...plain }, "p1", [])).toBe(true);
        expect(shouldToggleLove({ key: "L", ...plain }, "p1", [])).toBe(true);
        expect(shouldToggleLove({ key: "l", ...plain }, "p2", ["p1"])).toBe(true);
    });

    it("ignores other keys", () => {
        for (const key of ["a", "k", "Enter", " ", "Escape", ""]) {
            expect(shouldToggleLove({ key, ...plain }, "p1", [])).toBe(false);
        }
    });

    it("ignores L when Meta, Ctrl, or Alt is held", () => {
        expect(shouldToggleLove({ key: "l", ...plain, metaKey: true }, "p1", [])).toBe(false);
        expect(shouldToggleLove({ key: "l", ...plain, ctrlKey: true }, "p1", [])).toBe(false);
        expect(shouldToggleLove({ key: "l", ...plain, altKey: true }, "p1", [])).toBe(false);
        expect(shouldToggleLove({ key: "L", ...plain, metaKey: true }, "p1", [])).toBe(false);
        expect(shouldToggleLove({ key: "L", ...plain, ctrlKey: true }, "p1", [])).toBe(false);
        expect(shouldToggleLove({ key: "L", ...plain, altKey: true }, "p1", [])).toBe(false);
    });

    it("ignores L when focus is in an input/textarea/contenteditable, no card is hovered, or the hovered card is hidden", () => {
        expect(shouldToggleLove({ key: "l", ...plain, targetIsTextField: true }, "p1", [])).toBe(false);
        expect(shouldToggleLove({ key: "L", ...plain, targetIsTextField: true }, "p1", [])).toBe(false);
        expect(shouldToggleLove({ key: "l", ...plain }, null, [])).toBe(false);
        expect(shouldToggleLove({ key: "L", ...plain }, null, [])).toBe(false);
        expect(shouldToggleLove({ key: "l", ...plain }, "p1", ["p1"])).toBe(false);
        expect(shouldToggleLove({ key: "L", ...plain }, "p1", ["p1"])).toBe(false);
    });
});

describe("DesignCard heart-beside-select rendering and interactions", () => {
    it("renders stage header hint, action row order (No, Love, Select), aria-pressed, and default status line", () => {
        const html = renderDesign(
            designModal([
                proto("1", "Alpha", { tag: "01" }),
                proto("2", "Beta", { tag: "02" }),
            ]),
        );

        expect(html).toContain("2 of 2 prototypes");
        expect(html).toContain("L loves the card under your pointer");
        expect(html).toContain("♡ Love");
        expect(html).not.toContain("♥ Loved");
        expect(html).toContain('aria-pressed="false"');
        expect(html).toContain("Select 01 →");
        expect(html).toContain("Select 02 →");
        expect(html).not.toContain('placeholder="What do you love? (optional)"');
        expect(html).toContain('role="status"');
        expect(html).toContain("Love as many as you like. It doesn&#x27;t select anything.");

        // Action row order inside the first card: No -> ♡ Love -> Select 01 →
        const noIdx = html.search(/>\s*No\s*<\/button>/);
        const loveIdx = html.indexOf("♡ Love");
        const selectIdx = html.indexOf("Select 01 →");
        expect(noIdx).toBeGreaterThan(-1);
        expect(loveIdx).toBeGreaterThan(noIdx);
        expect(selectIdx).toBeGreaterThan(loveIdx);
    });

    it("shows filled ♥ Loved state, optional single-line note input only when loved, and N loved status", () => {
        const html = renderDesign(
            designModal([
                proto("1", "Alpha", { tag: "01", loved: true, loveNote: "Airy spacing" }),
                proto("2", "Beta", { tag: "02", loved: true }),
                proto("3", "Gamma", { tag: "03", loved: false, loveNote: "Kept hidden note" }),
            ]),
        );

        expect(html).toContain("♥ Loved");
        expect(html).toContain('aria-pressed="true"');
        expect(html).toContain("♡ Love");
        expect(html).toContain('aria-pressed="false"');

        const placeholders = html.match(/placeholder="What do you love\? \(optional\)"/g) ?? [];
        expect(placeholders).toHaveLength(2);
        expect(html).not.toContain("<textarea");
        expect(html).toContain("Airy spacing");
        expect(html).not.toContain("Kept hidden note");
        expect(html).not.toMatch(/<input[^>]*placeholder="What do you love\? \(optional\)"[^>]*required/);

        expect(html).toContain("2 loved. Nothing selected yet.");
    });

    it("keeps love usable after a pick and displays Building from status with unused loved names", () => {
        const html = renderDesign(
            designModal(
                [
                    proto("1", "Alpha", { tag: "01" }),
                    proto("2", "Beta", { tag: "02", loved: true }),
                ],
                { pickedProtoId: "1" },
            ),
        );

        expect(html).toContain("Building from Alpha. Also loved, not used to build: Beta.");
        expect(html).toContain("♡ Love");
        expect(html).toContain("♥ Loved");
        expect(html).not.toMatch(/<button[^>]*disabled[^>]*>[^<]*(?:♡ Love|♥ Loved)/);
    });

    it("renders loveError while preserving the last saved loved state", () => {
        const html = renderDesign(
            designModal(
                [
                    proto("1", "Alpha", { tag: "01", loved: false }),
                    proto("2", "Beta", { tag: "02", loved: true, loveNote: "Saved note" }),
                ],
                { loveError: "Could not save love" },
            ),
        );

        expect(html).toContain("Could not save love");
        expect(html).toContain("♡ Love");
        expect(html).toContain("♥ Loved");
        expect(html).toContain("Saved note");
    });

    it("sends lovePrototype with loved:false when clicking No on a loved card, and toggles love from the Love button", async () => {
        vi.resetModules();
        vi.doMock("react", async () => {
            const actual = await vi.importActual<typeof import("react")>("react");
            return {
                ...actual,
                useState: <T>(init: T | (() => T)) => [typeof init === "function" ? (init as () => T)() : init, () => {}] as const,
                useReducer: <S, A>(_: (s: S, a: A) => S, init: S, initFn?: (x: S) => S) =>
                    [initFn ? initFn(init) : init, () => {}] as const,
                useEffect: () => {},
                useLayoutEffect: () => {},
                useRef: <T>(init: T) => ({ current: init }),
                useMemo: <T>(fn: () => T) => fn(),
                useCallback: <T>(fn: T) => fn,
                useId: () => ":r0:",
            };
        });

        try {
            const { ModalBody: MockedModalBody } = await import("./modal.tsx");
            const actions: Action[] = [];
            const modal = designModal([
                proto("p-loved", "LovedCard", { tag: "01", loved: true, loveNote: "Keep this note" }),
                proto("p-plain", "PlainCard", { tag: "02", loved: false }),
            ]);
            const root = MockedModalBody({
                modal,
                permission: null,
                specGap: null,
                act: (action) => {
                    actions.push(action);
                },
            });
            const buttons = collectButtons(root);
            const noButtons = buttons.filter((b) => textContent(b).trim() === "No");
            expect(noButtons).toHaveLength(2);

            // Clicking No on the loved card triggers lovePrototype with loved:false.
            noButtons[0]!.props?.onClick?.();
            expect(actions).toContainEqual(
                expect.objectContaining({ type: "lovePrototype", id: "p-loved", loved: false }),
            );

            // Clicking No on an unloved card does not emit lovePrototype.
            actions.length = 0;
            noButtons[1]!.props?.onClick?.();
            expect(actions.filter((a) => a.type === "lovePrototype")).toEqual([]);

            // Clicking the love buttons toggles loved state.
            const loveButtons = buttons.filter((b) => {
                const label = textContent(b);
                return label.includes("♡ Love") || label.includes("♥ Loved");
            });
            expect(loveButtons).toHaveLength(2);

            loveButtons[0]!.props?.onClick?.();
            expect(actions).toContainEqual(
                expect.objectContaining({ type: "lovePrototype", id: "p-loved", loved: false }),
            );

            actions.length = 0;
            loveButtons[1]!.props?.onClick?.();
            expect(actions).toContainEqual(
                expect.objectContaining({ type: "lovePrototype", id: "p-plain", loved: true }),
            );
        } finally {
            vi.doUnmock("react");
            vi.resetModules();
        }
    });
});
