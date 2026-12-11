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

function threeModelPrototypes(): Prototype[] {
    return [
        proto("p1", "Alpha", { tag: "claude", modelKey: "claude" }),
        proto("p2", "Beta", { tag: "codex", modelKey: "codex" }),
        proto("p3", "Gamma", { tag: "gemini", modelKey: "gemini" }),
    ];
}

function threeModelDesignModal(over: Partial<DesignModal> = {}): DesignModal {
    const prototypes = threeModelPrototypes();
    return designModal(prototypes, {
        round: 1,
        designModels: ["claude", "codex", "gemini"],
        modelCount: 3,
        ...over,
    });
}

interface MountedModalHarness {
    getTree: () => unknown;
    update: (nextModal: DesignModal) => void;
    findButtons: (predicate: (label: string, el: ElementLike) => boolean) => ElementLike[];
    findButton: (label: string | RegExp) => ElementLike;
    findInputs: () => ElementLike[];
    findByRole: (role: string) => ElementLike[];
    isCardStaged: (protoName: string) => boolean;
    click: (btn: ElementLike) => void;
    type: (input: ElementLike, value: string) => void;
    pressEnter: (input: ElementLike) => void;
    unmount: () => void;
}

async function mountDesignModal(
    initialModal: DesignModal,
    act: (action: Action) => void,
): Promise<MountedModalHarness> {
    vi.resetModules();

    const listeners = new Map<string, Set<(e: unknown) => void>>();
    const hadWindow = "window" in globalThis;
    const hadRaf = "requestAnimationFrame" in globalThis;
    if (!hadWindow) {
        vi.stubGlobal("window", {
            addEventListener: (type: string, fn: (e: unknown) => void) => {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type)!.add(fn);
            },
            removeEventListener: (type: string, fn: (e: unknown) => void) => {
                listeners.get(type)?.delete(fn);
            },
        });
    }
    if (!hadRaf) {
        vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
            cb();
            return 0;
        });
    }

    interface HookSlot {
        kind: "state" | "ref" | "memo" | "effect" | "id";
        value?: unknown;
        deps?: readonly unknown[] | undefined;
        cleanup?: (() => void) | void;
    }

    interface PendingEffect {
        path: string;
        idx: number;
        fn: () => (() => void) | void;
        deps: readonly unknown[] | undefined;
    }

    const componentSlots = new Map<string, HookSlot[]>();
    let activePath = "";
    let activeHookIdx = 0;
    let isRenderingComponent = false;
    let renderTriggeredUpdate = false;
    let stateDirty = false;
    let idCounter = 0;
    let componentEffects: PendingEffect[] = [];
    let allPendingEffects: PendingEffect[] = [];

    function depsEqual(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
        if (!a || !b || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (!Object.is(a[i], b[i])) return false;
        }
        return true;
    }

    function getSlots(): HookSlot[] {
        let slots = componentSlots.get(activePath);
        if (!slots) {
            slots = [];
            componentSlots.set(activePath, slots);
        }
        return slots;
    }

    function scheduleUpdate() {
        if (isRenderingComponent) {
            renderTriggeredUpdate = true;
        } else {
            stateDirty = true;
        }
    }

    vi.doMock("react", async () => {
        const actual = await vi.importActual<typeof import("react")>("react");
        return {
            ...actual,
            useState: <T>(init: T | (() => T)) => {
                const slots = getSlots();
                const idx = activeHookIdx++;
                if (!slots[idx]) {
                    const initial = typeof init === "function" ? (init as () => T)() : init;
                    slots[idx] = { kind: "state", value: initial };
                }
                const slot = slots[idx]!;
                const setter = (next: T | ((prev: T) => T)) => {
                    const prev = slot.value as T;
                    const value = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
                    if (!Object.is(prev, value)) {
                        slot.value = value;
                        scheduleUpdate();
                    }
                };
                return [slot.value as T, setter] as const;
            },
            useReducer: <S, A>(reducer: (s: S, a: A) => S, initArg: S, initFn?: (x: S) => S) => {
                const slots = getSlots();
                const idx = activeHookIdx++;
                if (!slots[idx]) {
                    slots[idx] = { kind: "state", value: initFn ? initFn(initArg) : initArg };
                }
                const slot = slots[idx]!;
                const dispatch = (action: A) => {
                    const prev = slot.value as S;
                    const next = reducer(prev, action);
                    if (!Object.is(prev, next)) {
                        slot.value = next;
                        scheduleUpdate();
                    }
                };
                return [slot.value as S, dispatch] as const;
            },
            useRef: <T>(init: T) => {
                const slots = getSlots();
                const idx = activeHookIdx++;
                if (!slots[idx]) {
                    slots[idx] = { kind: "ref", value: { current: init } };
                }
                return slots[idx]!.value as { current: T };
            },
            useMemo: <T>(fn: () => T, deps?: readonly unknown[]) => {
                const slots = getSlots();
                const idx = activeHookIdx++;
                const prev = slots[idx];
                if (prev && prev.kind === "memo" && deps && prev.deps && depsEqual(prev.deps, deps)) {
                    return prev.value as T;
                }
                const value = fn();
                slots[idx] = { kind: "memo", value, deps };
                return value;
            },
            useCallback: <T>(fn: T, deps?: readonly unknown[]) => {
                const slots = getSlots();
                const idx = activeHookIdx++;
                const prev = slots[idx];
                if (prev && prev.kind === "memo" && deps && prev.deps && depsEqual(prev.deps, deps)) {
                    return prev.value as T;
                }
                slots[idx] = { kind: "memo", value: fn, deps };
                return fn;
            },
            useId: () => {
                const slots = getSlots();
                const idx = activeHookIdx++;
                if (!slots[idx]) {
                    slots[idx] = { kind: "id", value: `:r${idCounter++}:` };
                }
                return slots[idx]!.value as string;
            },
            useEffect: (fn: () => (() => void) | void, deps?: readonly unknown[]) => {
                const idx = activeHookIdx++;
                componentEffects.push({ path: activePath, idx, fn, deps });
            },
            useLayoutEffect: (fn: () => (() => void) | void, deps?: readonly unknown[]) => {
                const idx = activeHookIdx++;
                componentEffects.push({ path: activePath, idx, fn, deps });
            },
        };
    });

    const { ModalBody: MockedModalBody } = await import("./modal.tsx");
    let currentModal = initialModal;
    let currentTree: unknown = null;

    function resolveNode(node: unknown, path: string, visited: Set<string>): unknown {
        if (node === null || node === undefined || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
            return node;
        }
        if (Array.isArray(node)) {
            return node.map((child, idx) => {
                const childKey = child && typeof child === "object" && "key" in child && child.key != null
                    ? String(child.key)
                    : String(idx);
                return resolveNode(child, `${path}[${childKey}]`, visited);
            });
        }
        if (typeof node === "object" && "type" in node) {
            const el = node as ElementLike & { key?: string | number | null };
            const keySuffix = el.key != null ? `:${String(el.key)}` : "";
            if (typeof el.type === "function") {
                const name = el.type.name || "Component";
                const compPath = `${path}/${name}${keySuffix}`;
                visited.add(compPath);
                let rendered: unknown;
                for (let attempt = 0; attempt < 10; attempt++) {
                    activePath = compPath;
                    activeHookIdx = 0;
                    isRenderingComponent = true;
                    renderTriggeredUpdate = false;
                    componentEffects = [];
                    try {
                        rendered = (el.type as (props: unknown) => unknown)(el.props);
                    } finally {
                        isRenderingComponent = false;
                    }
                    if (!renderTriggeredUpdate) break;
                }
                allPendingEffects.push(...componentEffects);
                return resolveNode(rendered, compPath, visited);
            }
            if (typeof el.type === "string") {
                const elemPath = `${path}/${el.type}${keySuffix}`;
                const children = el.props?.children !== undefined
                    ? resolveNode(el.props.children, elemPath, visited)
                    : undefined;
                return {
                    ...el,
                    props: {
                        ...el.props,
                        ...(children !== undefined ? { children } : {}),
                    },
                };
            }
        }
        return node;
    }

    function renderPass() {
        for (let cycle = 0; cycle < 10; cycle++) {
            stateDirty = false;
            allPendingEffects = [];
            const visited = new Set<string>();
            const rootEl = {
                type: MockedModalBody,
                key: null,
                props: { modal: currentModal, permission: null, specGap: null, act },
            };
            currentTree = resolveNode(rootEl, "root", visited);

            // Unmount removed components
            for (const [compPath, slots] of [...componentSlots.entries()]) {
                if (!visited.has(compPath)) {
                    for (const slot of slots) {
                        if (slot.kind === "effect" && typeof slot.cleanup === "function") {
                            slot.cleanup();
                        }
                    }
                    componentSlots.delete(compPath);
                }
            }

            // Run effects whose deps changed
            for (const eff of allPendingEffects) {
                const slots = componentSlots.get(eff.path);
                if (!slots) continue;
                const prev = slots[eff.idx];
                const shouldRun = !prev || eff.deps === undefined || !depsEqual(prev.deps, eff.deps);
                if (shouldRun) {
                    if (prev && typeof prev.cleanup === "function") {
                        prev.cleanup();
                    }
                    const cleanup = eff.fn();
                    slots[eff.idx] = { kind: "effect", deps: eff.deps, cleanup };
                }
            }

            if (!stateDirty) break;
        }
    }

    function walkElements(node: unknown, visit: (el: ElementLike, ancestors: ElementLike[]) => void, ancestors: ElementLike[] = []) {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
            for (const child of node) walkElements(child, visit, ancestors);
            return;
        }
        const el = node as ElementLike;
        visit(el, ancestors);
        if (el.props?.children !== undefined) {
            walkElements(el.props.children, visit, [...ancestors, el]);
        }
    }

    function findAncestorForm(target: ElementLike): ElementLike | undefined {
        let found: ElementLike | undefined;
        walkElements(currentTree, (el, ancestors) => {
            if (el === target) {
                found = [...ancestors].reverse().find((a) => a.type === "form");
            }
        });
        return found;
    }

    renderPass();

    return {
        getTree: () => currentTree,
        update: (nextModal) => {
            currentModal = nextModal;
            renderPass();
        },
        findButtons: (predicate) => {
            const out: ElementLike[] = [];
            walkElements(currentTree, (el) => {
                if (el.type === "button" && predicate(textContent(el).trim(), el)) {
                    out.push(el);
                }
            });
            return out;
        },
        findButton: (label) => {
            const matches: ElementLike[] = [];
            walkElements(currentTree, (el) => {
                if (el.type === "button") {
                    const txt = textContent(el).trim();
                    if (typeof label === "string" ? txt === label : label.test(txt)) {
                        matches.push(el);
                    }
                }
            });
            if (matches.length !== 1) {
                throw new Error(`Expected 1 button matching ${String(label)}, found ${matches.length}`);
            }
            return matches[0]!;
        },
        findInputs: () => {
            const out: ElementLike[] = [];
            walkElements(currentTree, (el) => {
                if (el.type === "input") out.push(el);
            });
            return out;
        },
        findByRole: (role) => {
            const out: ElementLike[] = [];
            walkElements(currentTree, (el) => {
                if (el.props?.role === role) out.push(el);
            });
            return out;
        },
        isCardStaged: (protoName) => {
            let staged = false;
            walkElements(currentTree, (el) => {
                const raw = el.props?.["data-staged"];
                if (raw !== undefined && raw !== false && raw !== "false") {
                    const txt = textContent(el);
                    if (txt.includes(protoName)) {
                        staged = true;
                    }
                }
            });
            return staged;
        },
        click: (btn) => {
            if (btn.props?.disabled) return;
            if (typeof btn.props?.onClick === "function") {
                btn.props.onClick();
            } else if (btn.props?.type === "submit") {
                const form = findAncestorForm(btn);
                const onSubmit = form?.props?.onSubmit as ((e: { preventDefault: () => void }) => void) | undefined;
                onSubmit?.({ preventDefault: () => {} });
            }
            renderPass();
        },
        type: (input, value) => {
            const onChange = input.props?.onChange as
                | ((e: { target: { value: string }; currentTarget: { value: string } }) => void)
                | undefined;
            onChange?.({ target: { value }, currentTarget: { value } });
            renderPass();
        },
        pressEnter: (input) => {
            const onKeyDown = input.props?.onKeyDown as ((e: unknown) => void) | undefined;
            const value = typeof input.props?.value === "string" ? input.props.value : "";
            if (onKeyDown) {
                onKeyDown({
                    key: "Enter",
                    shiftKey: false,
                    isComposing: false,
                    nativeEvent: { isComposing: false },
                    preventDefault: () => {},
                    currentTarget: { value, blur: () => {} },
                    target: { value },
                });
            } else {
                const form = findAncestorForm(input);
                const onSubmit = form?.props?.onSubmit as ((e: { preventDefault: () => void }) => void) | undefined;
                onSubmit?.({ preventDefault: () => {} });
            }
            renderPass();
        },
        unmount: () => {
            for (const slots of componentSlots.values()) {
                for (const slot of slots) {
                    if (slot.kind === "effect" && typeof slot.cleanup === "function") {
                        slot.cleanup();
                    }
                }
            }
            componentSlots.clear();
            vi.unstubAllGlobals();
            vi.doUnmock("react");
            vi.resetModules();
        },
    };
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

        expect(html).toContain("DESIGN ARENA · ROUND 1");
        expect(html).toContain("2 of 2 prototypes");
        expect(html).toContain("L loves hovered");
        expect(html).toContain("♡ Love");
        expect(html).not.toContain("♥ Loved");
        expect(html).toContain('aria-pressed="false"');
        expect(html).toContain("More like this");
        expect(html).toContain("Select 01 →");
        expect(html).toContain("Select 02 →");
        expect(html).not.toContain('placeholder="What do you love? (optional)"');
        expect(html).toContain('role="status"');
        expect(html).toContain("Love as many as you like. It doesn&#x27;t select anything.");

        // Action row order inside the first card: No -> ♡ Love -> More like this -> Select 01 →
        const noIdx = html.search(/>\s*No\s*<\/button>/);
        const loveIdx = html.indexOf("♡ Love");
        const moreIdx = html.indexOf("More like this", loveIdx);
        const selectIdx = html.indexOf("Select 01 →");
        expect(noIdx).toBeGreaterThan(-1);
        expect(loveIdx).toBeGreaterThan(noIdx);
        expect(moreIdx).toBeGreaterThan(loveIdx);
        expect(selectIdx).toBeGreaterThan(moreIdx);
    });

    it("shows filled ♥ Loved state, optional single-line note input only when loved, and default idle status", () => {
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

        expect(html).toContain("Love as many as you like. It doesn&#x27;t select anything.");
    });

    it("keeps love usable after a pick and displays Building from status", () => {
        const html = renderDesign(
            designModal(
                [
                    proto("1", "Alpha", { tag: "01" }),
                    proto("2", "Beta", { tag: "02", loved: true }),
                ],
                { pickedProtoId: "1" },
            ),
        );

        expect(html).toContain("Building from Alpha.");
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

describe("DesignCard header strip, More like this, and Inline Steer Dock", () => {
    it("renders header strip round indicator, inline dock strictly between grid and footer, and idle dock copy", () => {
        const html = renderDesign(threeModelDesignModal({ round: 4 }));

        expect(html).toContain("DESIGN ARENA · ROUND 4");
        expect(html).toContain("3 of 3 prototypes");
        expect(html).toContain("L loves hovered");

        expect(html).toContain("Want another round across all 3 models?");
        expect(html).toContain("Click &quot;More like this&quot; on any card above, or reject all 3 below.");
        expect(html).toContain("None of these, try again");
        expect(html).not.toContain('role="alert"');

        // Inline Steer Dock appears strictly after the prototype grid and strictly before the footer bar.
        const lastCardSelectIdx = html.indexOf("Select gemini →");
        const dockIdx = html.indexOf("None of these, try again");
        const footerStatusIdx = html.indexOf('role="status"');
        expect(lastCardSelectIdx).toBeGreaterThan(-1);
        expect(dockIdx).toBeGreaterThan(lastCardSelectIdx);
        expect(footerStatusIdx).toBeGreaterThan(dockIdx);
    });

    it("adapts dock counts dynamically from designModels and falls back to modelCount / unique modelKeys", () => {
        const twoModelHtml = renderDesign(
            designModal(
                [
                    proto("1", "Alpha", { tag: "Opus", modelKey: "Opus" }),
                    proto("2", "Beta", { tag: "Gemini", modelKey: "Gemini" }),
                ],
                { round: 1, designModels: ["Opus", "Gemini"], modelCount: 2 },
            ),
        );
        expect(twoModelHtml).toContain("Want another round across all 2 models?");
        expect(twoModelHtml).toContain("reject all 2 below.");

        const fallbackFourHtml = renderDesign(
            designModal(
                [
                    proto("1", "A", { tag: "m1", modelKey: "claude" }),
                    proto("2", "B", { tag: "m2", modelKey: "codex" }),
                    proto("3", "C", { tag: "m3", modelKey: "gemini" }),
                    proto("4", "D", { tag: "m4", modelKey: "sonnet" }),
                ],
                { round: 2, modelCount: 4 },
            ),
        );
        expect(fallbackFourHtml).toContain("DESIGN ARENA · ROUND 2");
        expect(fallbackFourHtml).toContain("Want another round across all 4 models?");
        expect(fallbackFourHtml).toContain("reject all 4 below.");
    });

    it("renders Selected <tag>, disables all Select buttons and the picked card's No button when pickedProtoId is set", () => {
        const html = renderDesign(threeModelDesignModal({ pickedProtoId: "p2" }));

        expect(html).toContain("Select claude →");
        expect(html).toContain("Selected codex");
        expect(html).not.toContain("Select codex →");
        expect(html).toContain("Select gemini →");
        expect(html).toContain("Building from Beta.");

        // Selected card's No button is disabled, while unselected cards' No buttons stay enabled.
        expect(html).toMatch(/<button[^>]*aria-label="No, hide Beta"[^>]*disabled/);
        expect(html).not.toMatch(/<button[^>]*aria-label="No, hide Alpha"[^>]*disabled/);
        expect(html).not.toMatch(/<button[^>]*aria-label="No, hide Gamma"[^>]*disabled/);

        // Select/Selected buttons on all cards are disabled.
        expect(html).toMatch(/<button[^>]*disabled[^>]*>Select claude →<\/button>/);
        expect(html).toMatch(/<button[^>]*disabled[^>]*>Selected codex<\/button>/);
        expect(html).toMatch(/<button[^>]*disabled[^>]*>Select gemini →<\/button>/);
    });

    it("renders busy state for more and none modes, disables all card actions, and renders inline steerError alert", () => {
        const busyMoreHtml = renderDesign(
            threeModelDesignModal({
                busy: { mode: "more", protoName: "Alpha", note: "Crisper spacing" },
            }),
        );
        expect(busyMoreHtml).toContain("Asking");
        expect(busyMoreHtml).toContain("claude");
        expect(busyMoreHtml).toContain("codex");
        expect(busyMoreHtml).toContain("gemini");
        expect(busyMoreHtml).toContain("for 3 prototypes like &quot;Alpha&quot;");
        expect(busyMoreHtml).toContain("Steer: &quot;Crisper spacing&quot;");
        expect(busyMoreHtml).toContain("Generating…");
        expect(busyMoreHtml).not.toContain("None of these, try again");
        expect(busyMoreHtml).toMatch(/<button[^>]*disabled[^>]*>[^<]*More like this/);
        expect(busyMoreHtml).toMatch(/<button[^>]*disabled[^>]*>[^<]*♡ Love/);
        expect(busyMoreHtml).toMatch(/<button[^>]*disabled[^>]*>[^<]*Select claude →/);

        const busyNoneBlankHtml = renderDesign(
            threeModelDesignModal({
                busy: { mode: "none", note: "" },
            }),
        );
        expect(busyNoneBlankHtml).toContain("Asking");
        expect(busyNoneBlankHtml).toContain("for 3 fresh prototypes");
        expect(busyNoneBlankHtml).toContain("Sending without optional note…");
        expect(busyNoneBlankHtml).toContain("Generating…");

        const errorHtml = renderDesign(
            threeModelDesignModal({
                steerError: "All arena models timed out",
            }),
        );
        expect(errorHtml).toContain('role="alert"');
        expect(errorHtml).toContain("All arena models timed out");
    });

    it("stages More like this with aria-pressed, data-staged, target list, footer status, switching, toggle-off, and Cancel", async () => {
        const actions: Action[] = [];
        const harness = await mountDesignModal(threeModelDesignModal(), (a) => actions.push(a));
        try {
            // Initially idle: all More like this buttons have aria-pressed=false, no card staged.
            const initialMoreBtns = harness.findButtons((label) => label === "More like this");
            expect(initialMoreBtns).toHaveLength(3);
            for (const btn of initialMoreBtns) {
                expect(btn.props?.["aria-pressed"]).toBe(false);
            }
            expect(harness.isCardStaged("Alpha")).toBe(false);
            expect(harness.isCardStaged("Beta")).toBe(false);

            // Stage Alpha.
            harness.click(initialMoreBtns[0]!);
            const afterAlphaMore = harness.findButtons((label) => label === "More like this");
            expect(afterAlphaMore[0]!.props?.["aria-pressed"]).toBe(true);
            expect(afterAlphaMore[1]!.props?.["aria-pressed"]).toBe(false);
            expect(afterAlphaMore[2]!.props?.["aria-pressed"]).toBe(false);
            expect(harness.isCardStaged("Alpha")).toBe(true);
            expect(harness.isCardStaged("Beta")).toBe(false);

            const alphaTreeText = textContent(harness.getTree());
            expect(alphaTreeText).toContain('Remix "Alpha" across all 3 models');
            expect(alphaTreeText).toContain("Target:");
            expect(alphaTreeText).toContain("claude");
            expect(alphaTreeText).toContain("codex");
            expect(alphaTreeText).toContain("gemini");
            expect(alphaTreeText).toContain("3 new prototypes (note is optional)");
            expect(harness.findInputs().some((i) => i.props?.placeholder === "Keep or change? (optional)")).toBe(true);
            expect(harness.findButton("Cancel")).toBeTruthy();
            expect(harness.findButton("Send to 3 models →")).toBeTruthy();
            expect(textContent(harness.findByRole("status"))).toContain('Ready to send "Alpha" to all 3 models.');

            // Switch to Beta directly by clicking Beta's More like this button.
            harness.click(afterAlphaMore[1]!);
            const afterBetaMore = harness.findButtons((label) => label === "More like this");
            expect(afterBetaMore[0]!.props?.["aria-pressed"]).toBe(false);
            expect(afterBetaMore[1]!.props?.["aria-pressed"]).toBe(true);
            expect(harness.isCardStaged("Alpha")).toBe(false);
            expect(harness.isCardStaged("Beta")).toBe(true);
            expect(textContent(harness.getTree())).toContain('Remix "Beta" across all 3 models');
            expect(textContent(harness.findByRole("status"))).toContain('Ready to send "Beta" to all 3 models.');

            // Clicking Beta's More like this again toggles back to idle.
            harness.click(afterBetaMore[1]!);
            expect(harness.isCardStaged("Beta")).toBe(false);
            expect(harness.findButton("None of these, try again")).toBeTruthy();
            expect(textContent(harness.findByRole("status"))).toContain("Love as many as you like.");

            // Staging Alpha then clicking Cancel returns to idle and clears staged state.
            harness.click(harness.findButtons((label) => label === "More like this")[0]!);
            expect(harness.isCardStaged("Alpha")).toBe(true);
            harness.click(harness.findButton("Cancel"));
            expect(harness.isCardStaged("Alpha")).toBe(false);
            expect(harness.findButton("None of these, try again")).toBeTruthy();
            expect(actions).toEqual([]);
        } finally {
            harness.unmount();
        }
    });

    it("stages None of these, try again, switches directly to More like this, and cancels back to idle", async () => {
        const harness = await mountDesignModal(threeModelDesignModal({ round: 2 }), () => {});
        try {
            harness.click(harness.findButton("None of these, try again"));

            expect(harness.isCardStaged("Alpha")).toBe(false);
            expect(harness.isCardStaged("Beta")).toBe(false);
            expect(harness.isCardStaged("Gamma")).toBe(false);
            for (const btn of harness.findButtons((label) => label === "More like this")) {
                expect(btn.props?.["aria-pressed"]).toBe(false);
            }

            const treeText = textContent(harness.getTree());
            expect(treeText).toContain("None of these — discard batch and try again");
            expect(treeText).toContain("3 new prototypes (note is optional)");
            expect(harness.findInputs().some((i) => i.props?.placeholder === "What missed? (optional)")).toBe(true);
            expect(harness.findButton("Cancel")).toBeTruthy();
            expect(harness.findButton("Try again (3 models) →")).toBeTruthy();
            expect(textContent(harness.findByRole("status"))).toContain("Ready to discard Round 2 and request 3 fresh prototypes.");

            // Clicking More like this on Gamma transitions directly from none to more.
            harness.click(harness.findButtons((label) => label === "More like this")[2]!);
            expect(harness.isCardStaged("Gamma")).toBe(true);
            expect(textContent(harness.getTree())).toContain('Remix "Gamma" across all 3 models');
            expect(harness.findButton("Send to 3 models →")).toBeTruthy();

            // Cancel -> back to idle -> enter none -> Cancel -> back to idle.
            harness.click(harness.findButton("Cancel"));
            harness.click(harness.findButton("None of these, try again"));
            harness.click(harness.findButton("Cancel"));
            expect(harness.findButton("None of these, try again")).toBeTruthy();
        } finally {
            harness.unmount();
        }
    });

    it("dispatches iterateDesign for more and none via click or Enter, with empty or filled steer notes, and includes rejected IDs", async () => {
        const actions: Action[] = [];
        const harness = await mountDesignModal(threeModelDesignModal(), (a) => actions.push(a));
        try {
            // 1. More like this with empty note via button click.
            harness.click(harness.findButtons((label) => label === "More like this")[0]!);
            harness.click(harness.findButton("Send to 3 models →"));
            expect(actions).toHaveLength(1);
            expect(actions[0]).toMatchObject({ type: "iterateDesign", mode: "more", protoId: "p1" });
            expect(["", undefined]).toContain((actions[0] as Extract<Action, { type: "iterateDesign" }>).note);

            // 2. More like this with note via Enter key, plus a rejected card.
            actions.length = 0;
            harness.click(harness.findButtons((label) => label === "No")[1]!); // hide Beta (p2)
            const moreInput = harness.findInputs().find((i) => i.props?.placeholder === "Keep or change? (optional)")!;
            harness.type(moreInput, "Keep left sidebar");
            const updatedMoreInput = harness.findInputs().find((i) => i.props?.placeholder === "Keep or change? (optional)")!;
            harness.pressEnter(updatedMoreInput);
            expect(actions).toEqual([
                {
                    type: "iterateDesign",
                    mode: "more",
                    protoId: "p1",
                    note: "Keep left sidebar",
                    rejected: ["p2"],
                },
            ]);

            // 3. Restore Beta, cancel staged more mode back to idle, switch to none, and submit empty note via click.
            actions.length = 0;
            harness.click(harness.findButton("Restore"));
            harness.click(harness.findButton("Cancel"));
            harness.click(harness.findButton("None of these, try again"));
            harness.click(harness.findButton("Try again (3 models) →"));
            expect(actions).toHaveLength(1);
            expect(actions[0]).toMatchObject({ type: "iterateDesign", mode: "none" });
            expect(["", undefined]).toContain((actions[0] as Extract<Action, { type: "iterateDesign" }>).note);
            expect((actions[0] as Extract<Action, { type: "iterateDesign" }>).rejected ?? []).toEqual([]);

            // 4. Reset dock via Cancel, re-enter none, hide Gamma, and submit note via Enter key.
            actions.length = 0;
            harness.click(harness.findButton("Cancel"));
            harness.click(harness.findButton("None of these, try again"));
            harness.click(harness.findButtons((label) => label === "No")[2]!); // hide Gamma (p3)
            const noneInput = harness.findInputs().find((i) => i.props?.placeholder === "What missed? (optional)")!;
            harness.type(noneInput, "Too dense");
            const updatedNoneInput = harness.findInputs().find((i) => i.props?.placeholder === "What missed? (optional)")!;
            harness.pressEnter(updatedNoneInput);
            expect(actions).toEqual([
                {
                    type: "iterateDesign",
                    mode: "none",
                    note: "Too dense",
                    rejected: ["p3"],
                },
            ]);
        } finally {
            harness.unmount();
        }
    });

    it("clears staged dock back to idle when rejecting the staged card with No, and restores hidden cards on Restore", async () => {
        const harness = await mountDesignModal(threeModelDesignModal(), () => {});
        try {
            // Stage Alpha, then hide Beta (unstaged): Alpha stays staged, visible count becomes 2 of 3.
            harness.click(harness.findButtons((label) => label === "More like this")[0]!);
            harness.click(harness.findButtons((label) => label === "No")[1]!);
            expect(textContent(harness.getTree())).toContain("2 of 3 prototypes");
            expect(harness.isCardStaged("Alpha")).toBe(true);
            expect(harness.findButton("Restore")).toBeTruthy();

            // Now hide Alpha (the currently staged card): visible becomes 1 of 3 and dock resets to idle.
            harness.click(harness.findButtons((label) => label === "No")[0]!);
            expect(textContent(harness.getTree())).toContain("1 of 3 prototypes");
            expect(harness.isCardStaged("Alpha")).toBe(false);
            expect(harness.findButton("None of these, try again")).toBeTruthy();

            // Restore brings all 3 cards back and hides Restore; dock remains idle.
            harness.click(harness.findButton("Restore"));
            expect(textContent(harness.getTree())).toContain("3 of 3 prototypes");
            expect(harness.findButtons((label) => label === "Restore")).toEqual([]);
            expect(harness.findButton("None of these, try again")).toBeTruthy();
        } finally {
            harness.unmount();
        }
    });

    it("preserves staged mode and typed steer note across busy -> steerError failure, and resets on round increment", async () => {
        const actions: Action[] = [];
        const baseModal = threeModelDesignModal({ round: 1 });
        const harness = await mountDesignModal(baseModal, (a) => actions.push(a));
        try {
            // Stage More like this on Alpha and type a note.
            harness.click(harness.findButtons((label) => label === "More like this")[0]!);
            const moreInput = harness.findInputs().find((i) => i.props?.placeholder === "Keep or change? (optional)")!;
            harness.type(moreInput, "Preserve the compact rail");
            harness.click(harness.findButton("Send to 3 models →"));
            expect(actions).toContainEqual({
                type: "iterateDesign",
                mode: "more",
                protoId: "p1",
                note: "Preserve the compact rail",
            });

            // Transition to busy.
            harness.update({
                ...baseModal,
                busy: { mode: "more", protoName: "Alpha", note: "Preserve the compact rail" },
            });
            expect(textContent(harness.getTree())).toContain("Generating…");
            for (const btn of harness.findButtons((l) => l === "No" || l === "♡ Love" || l === "More like this" || l.startsWith("Select "))) {
                expect(btn.props?.disabled).toBe(true);
            }

            // Transition to failure (busy cleared, steerError set, same round).
            harness.update({
                ...baseModal,
                busy: undefined,
                steerError: "Request timed out",
            });
            expect(textContent(harness.findByRole("alert"))).toContain("Request timed out");
            expect(harness.isCardStaged("Alpha")).toBe(true);
            expect(harness.findButton("Send to 3 models →").props?.disabled).toBeFalsy();
            const preservedMoreInput = harness.findInputs().find((i) => i.props?.placeholder === "Keep or change? (optional)");
            expect(preservedMoreInput?.props?.value).toBe("Preserve the compact rail");
            for (const btn of harness.findButtons((l) => l === "No" || l === "♡ Love" || l === "More like this" || l.startsWith("Select "))) {
                expect(btn.props?.disabled).toBeFalsy();
            }

            // Now verify failure recovery in None mode as well.
            harness.click(harness.findButton("Cancel"));
            harness.click(harness.findButton("None of these, try again"));
            const noneInput = harness.findInputs().find((i) => i.props?.placeholder === "What missed? (optional)")!;
            harness.type(noneInput, "Needs warmer tone");
            harness.update({
                ...baseModal,
                busy: { mode: "none", note: "Needs warmer tone" },
            });
            expect(textContent(harness.getTree())).toContain("Generating…");
            harness.update({
                ...baseModal,
                busy: undefined,
                steerError: "Quota exceeded",
            });
            expect(textContent(harness.findByRole("alert"))).toContain("Quota exceeded");
            const preservedNoneInput = harness.findInputs().find((i) => i.props?.placeholder === "What missed? (optional)");
            expect(preservedNoneInput?.props?.value).toBe("Needs warmer tone");
            expect(harness.findButton("Try again (3 models) →")).toBeTruthy();

            // Finally, hide a card and transition to Round 2 success -> clears hidden/staged/error and resets dock to idle.
            harness.click(harness.findButtons((label) => label === "No")[0]!);
            expect(textContent(harness.getTree())).toContain("2 of 3 prototypes");
            harness.update(
                designModal(
                    [
                        proto("p4", "Delta", { tag: "claude", modelKey: "claude" }),
                        proto("p5", "Epsilon", { tag: "codex", modelKey: "codex" }),
                        proto("p6", "Zeta", { tag: "gemini", modelKey: "gemini" }),
                    ],
                    { round: 2, designModels: ["claude", "codex", "gemini"], modelCount: 3 },
                ),
            );
            const round2Text = textContent(harness.getTree());
            expect(round2Text).toContain("DESIGN ARENA · ROUND 2");
            expect(round2Text).toContain("3 of 3 prototypes");
            expect(harness.findByRole("alert")).toEqual([]);
            expect(harness.findButtons((label) => label === "Restore")).toEqual([]);
            expect(harness.findButton("None of these, try again")).toBeTruthy();
            expect(harness.isCardStaged("Delta")).toBe(false);
        } finally {
            harness.unmount();
        }
    });

    it("adapts staged dock labels dynamically when design pool size is not 3", async () => {
        const twoModelModal = designModal(
            [
                proto("1", "Alpha", { tag: "Opus", modelKey: "Opus" }),
                proto("2", "Beta", { tag: "Codex", modelKey: "Codex" }),
            ],
            { round: 1, modelCount: 2 },
        );
        const harness = await mountDesignModal(twoModelModal, () => {});
        try {
            harness.click(harness.findButtons((label) => label === "More like this")[0]!);
            const moreText = textContent(harness.getTree());
            expect(moreText).toContain('Remix "Alpha" across all 2 models');
            expect(moreText).toContain("Opus");
            expect(moreText).toContain("Codex");
            expect(moreText).toContain("2 new prototypes (note is optional)");
            expect(harness.findButton("Send to 2 models →")).toBeTruthy();

            harness.click(harness.findButton("Cancel"));
            harness.click(harness.findButton("None of these, try again"));
            expect(harness.findButton("Try again (2 models) →")).toBeTruthy();
        } finally {
            harness.unmount();
        }
    });
});
