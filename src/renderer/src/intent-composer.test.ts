import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Action, ModalView, SavedIdeaView, WorkflowStepView } from "#shared/contract.ts";
import type { FlowOption } from "#shared/flows.ts";
import {
    appendParagraph,
    composerMetrics,
    filterShelf,
    isStartShortcut,
    type ShelfItem,
    type ShelfTab,
} from "./intent-composer.ts";

type IdeaModal = Extract<ModalView, { kind: "idea" }>;

function ideaModal(over: Partial<IdeaModal> = {}): IdeaModal {
    return {
        kind: "idea",
        prompt: "",
        project: "AgentArbitor",
        ...over,
    };
}

function savedIdea(id: string, prompt: string, over: Partial<SavedIdeaView> = {}): SavedIdeaView {
    return {
        id,
        projectId: null,
        flowId: null,
        title: prompt.slice(0, 40),
        prompt,
        notes: "",
        status: "saved",
        ...over,
    };
}

const featureFlow: FlowOption = {
    id: "feature",
    label: "Feature UI",
    description: "Standard feature workflow",
    stages: [
        { id: "design", title: "Design", kind: "builtin" },
        { id: "spec", title: "Spec", kind: "builtin" },
    ],
};

const customNoBuiltinFlow: FlowOption = {
    id: "custom:notes",
    label: "Custom Notes",
    description: "Custom flow without built-in stages",
    stages: [{ id: "draft", title: "Draft", kind: "agent" }],
};

const defaultSteps: WorkflowStepView[] = [
    { id: "design", label: "Design", stage: "design", placement: "before", status: "planned" },
    { id: "spec", label: "Spec", stage: "spec", placement: "before", status: "planned" },
    { id: "split", label: "Split", stage: "parallel", placement: "before", status: "planned" },
    { id: "build", label: "Build", stage: "parallel", placement: "after", status: "planned" },
    { id: "verify", label: "Verify", stage: "verify", placement: "before", status: "planned" },
];

interface ElementLike {
    type?: unknown;
    key?: string | number | null;
    ref?: unknown;
    props?: {
        children?: unknown;
        onClick?: () => void;
        onChange?: (e: unknown) => void;
        onInput?: (e: unknown) => void;
        onKeyDown?: (e: unknown) => void;
        disabled?: boolean;
        placeholder?: string;
        value?: string;
        rows?: number;
        role?: string;
        ref?: unknown;
        [key: string]: unknown;
    };
}

function textContent(node: unknown): string {
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textContent).join("");
    if (node && typeof node === "object" && "props" in node) {
        return textContent((node as ElementLike).props?.children);
    }
    return "";
}

interface MountedIdeaModal {
    update: (nextModal: IdeaModal, opts?: { selectedFlow?: FlowOption; workflowSteps?: WorkflowStepView[] }) => void;
    getTree: () => unknown;
    getText: () => string;
    getFocusedType: () => { type: string; placeholder?: string } | null;
    findTextarea: () => ElementLike;
    findSearchInput: () => ElementLike;
    findButtons: (predicate: (label: string, el: ElementLike) => boolean) => ElementLike[];
    findButtonsIn: (root: ElementLike, predicate: (label: string, el: ElementLike) => boolean) => ElementLike[];
    findButton: (label: string | RegExp) => ElementLike;
    queryButton: (label: string | RegExp) => ElementLike | undefined;
    findByRole: (role: string) => ElementLike[];
    findElements: (type: string) => ElementLike[];
    findCardContaining: (text: string) => ElementLike;
    findButtonIn: (root: ElementLike, label: string | RegExp) => ElementLike;
    queryButtonIn: (root: ElementLike, label: string | RegExp) => ElementLike | undefined;
    click: (el: ElementLike) => void;
    change: (el: ElementLike, value: string) => void;
    keyDown: (el: ElementLike, key: { key: string; metaKey?: boolean; ctrlKey?: boolean }) => void;
    unmount: () => void;
}

async function mountIdeaModal(
    initialModal: IdeaModal,
    act: (action: Action) => void,
    opts: { selectedFlow?: FlowOption; workflowSteps?: WorkflowStepView[] } = {},
): Promise<MountedIdeaModal> {
    vi.resetModules();

    if (!("window" in globalThis)) {
        vi.stubGlobal("window", {
            addEventListener: () => {},
            removeEventListener: () => {},
        });
    }
    if (!("requestAnimationFrame" in globalThis)) {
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

    interface MockDomNode {
        tagName: string;
        placeholder?: string;
        value: string;
        scrollHeight: number;
        selectionStart: number;
        selectionEnd: number;
        style: { height: string; [key: string]: string };
        focus: () => void;
        blur: () => void;
        select: () => void;
        setSelectionRange: (start: number | null, end: number | null, direction?: "forward" | "backward" | "none") => void;
    }

    const componentSlots = new Map<string, HookSlot[]>();
    const domNodes = new Map<string, MockDomNode>();
    let focusedTarget: { type: string; placeholder?: string } | null = null;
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
    let currentFlow = opts.selectedFlow;
    let currentSteps = opts.workflowSteps ?? [];
    let currentTree: unknown = null;

    function attachRef(ref: unknown, elemPath: string, el: ElementLike) {
        if (!ref) return;
        let domNode = domNodes.get(elemPath);
        if (!domNode) {
            domNode = {
                tagName: String(el.type).toUpperCase(),
                value: String(el.props?.value ?? ""),
                scrollHeight: 160,
                selectionStart: 0,
                selectionEnd: 0,
                style: { height: "" },
                focus: () => {
                    focusedTarget = {
                        type: String(el.type),
                        ...(typeof el.props?.placeholder === "string" ? { placeholder: el.props.placeholder } : {}),
                    };
                },
                blur: () => {},
                select: () => {},
                setSelectionRange: (start, end) => {
                    if (domNode) {
                        domNode.selectionStart = start ?? 0;
                        domNode.selectionEnd = end ?? 0;
                    }
                },
            };
            domNodes.set(elemPath, domNode);
        }
        domNode.value = String(el.props?.value ?? "");
        if (typeof el.props?.placeholder === "string") {
            domNode.placeholder = el.props.placeholder;
        }
        if (typeof ref === "function") {
            (ref as (node: unknown) => void)(domNode);
        } else if (typeof ref === "object" && "current" in ref) {
            (ref as { current: unknown }).current = domNode;
        }
    }

    function resolveNode(node: unknown, path: string, visited: Set<string>): unknown {
        if (node === null || node === undefined || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
            return node;
        }
        if (Array.isArray(node)) {
            return node.map((child, idx) => {
                const childKey = child && typeof child === "object" && "key" in child && (child as ElementLike).key != null
                    ? String((child as ElementLike).key)
                    : String(idx);
                return resolveNode(child, `${path}[${childKey}]`, visited);
            });
        }
        if (typeof node === "object" && "type" in node) {
            const el = node as ElementLike;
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
                attachRef(el.props?.ref ?? el.ref, elemPath, el);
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
                props: {
                    modal: currentModal,
                    permission: null,
                    specGap: null,
                    selectedFlow: currentFlow,
                    workflowSteps: currentSteps,
                    act,
                },
            };
            currentTree = resolveNode(rootEl, "root", visited);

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

    function findButtonsIn(root: unknown, predicate: (label: string, el: ElementLike) => boolean): ElementLike[] {
        const out: ElementLike[] = [];
        walkElements(root, (el) => {
            if (el.type === "button" && predicate(textContent(el).trim(), el)) {
                out.push(el);
            }
        });
        return out;
    }

    function findButtonIn(root: unknown, label: string | RegExp): ElementLike {
        const matches = findButtonsIn(root, (txt) => (typeof label === "string" ? txt === label : label.test(txt)));
        if (matches.length !== 1) {
            throw new Error(`Expected 1 button matching ${String(label)}, found ${matches.length}`);
        }
        return matches[0]!;
    }

    function queryButtonIn(root: unknown, label: string | RegExp): ElementLike | undefined {
        const matches = findButtonsIn(root, (txt) => (typeof label === "string" ? txt === label : label.test(txt)));
        return matches[0];
    }

    renderPass();

    return {
        update: (nextModal, nextOpts) => {
            currentModal = nextModal;
            if (nextOpts && "selectedFlow" in nextOpts) currentFlow = nextOpts.selectedFlow;
            if (nextOpts && "workflowSteps" in nextOpts) currentSteps = nextOpts.workflowSteps ?? [];
            renderPass();
        },
        getTree: () => currentTree,
        getText: () => textContent(currentTree),
        getFocusedType: () => focusedTarget,
        findTextarea: () => {
            const areas: ElementLike[] = [];
            walkElements(currentTree, (el) => {
                if (el.type === "textarea") areas.push(el);
            });
            if (areas.length !== 1) {
                throw new Error(`Expected 1 textarea, found ${areas.length}`);
            }
            return areas[0]!;
        },
        findSearchInput: () => {
            const inputs: ElementLike[] = [];
            walkElements(currentTree, (el) => {
                if (el.type === "input" && el.props?.placeholder === "Filter suggestions & ideas…") {
                    inputs.push(el);
                }
            });
            if (inputs.length !== 1) {
                throw new Error(`Expected 1 shelf search input, found ${inputs.length}`);
            }
            return inputs[0]!;
        },
        findButtons: (predicate) => findButtonsIn(currentTree, predicate),
        findButtonsIn: (root, predicate) => findButtonsIn(root, predicate),
        findButton: (label) => findButtonIn(currentTree, label),
        queryButton: (label) => queryButtonIn(currentTree, label),
        findByRole: (role) => {
            const out: ElementLike[] = [];
            walkElements(currentTree, (el) => {
                if (el.props?.role === role) out.push(el);
            });
            return out;
        },
        findElements: (type) => {
            const out: ElementLike[] = [];
            walkElements(currentTree, (el) => {
                if (el.type === type) out.push(el);
            });
            return out;
        },
        findCardContaining: (text) => {
            const candidates: ElementLike[] = [];
            walkElements(currentTree, (el) => {
                const txt = textContent(el);
                if (txt.includes(text) && findButtonsIn(el, (label) => label === "Replace editor").length === 1) {
                    candidates.push(el);
                }
            });
            if (candidates.length === 0) {
                throw new Error(`No card found containing "${text}"`);
            }
            // Innermost element that scopes a single card ("Replace editor" count === 1)
            return candidates[candidates.length - 1]!;
        },
        findButtonIn: (root, label) => findButtonIn(root, label),
        queryButtonIn: (root, label) => queryButtonIn(root, label),
        click: (el) => {
            if (el.props?.disabled) return;
            el.props?.onClick?.();
            renderPass();
        },
        change: (el, value) => {
            const fakeTarget = {
                value,
                scrollHeight: 160,
                selectionStart: value.length,
                selectionEnd: value.length,
                style: { height: "" },
                focus: () => {},
                blur: () => {},
                select: () => {},
                setSelectionRange: () => {},
            };
            const event = { target: fakeTarget, currentTarget: fakeTarget };
            el.props?.onChange?.(event);
            el.props?.onInput?.(event);
            renderPass();
        },
        keyDown: (el, keySpec) => {
            el.props?.onKeyDown?.({
                key: keySpec.key,
                metaKey: keySpec.metaKey ?? false,
                ctrlKey: keySpec.ctrlKey ?? false,
                shiftKey: false,
                altKey: false,
                preventDefault: () => {},
            });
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
            vi.doUnmock("react");
            vi.unstubAllGlobals();
            vi.resetModules();
        },
    };
}

afterEach(() => {
    vi.doUnmock("react");
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe("composerMetrics", () => {
    it("returns 0 words and 0 paragraphs for empty or whitespace-only text", () => {
        expect(composerMetrics("")).toBe("0 words · 0 paragraphs");
        expect(composerMetrics("   ")).toBe("0 words · 0 paragraphs");
        expect(composerMetrics("\n\t  \n")).toBe("0 words · 0 paragraphs");
    });

    it("uses singular labels when count is 1", () => {
        expect(composerMetrics("hello")).toBe("1 word · 1 paragraph");
        expect(composerMetrics("  hello  ")).toBe("1 word · 1 paragraph");
        expect(composerMetrics("hello\n")).toBe("1 word · 2 paragraphs");
    });

    it("counts words split on whitespace and paragraphs split on newlines", () => {
        expect(composerMetrics("hello world")).toBe("2 words · 1 paragraph");
        expect(composerMetrics("a b\n\nc")).toBe("3 words · 3 paragraphs");
        expect(composerMetrics("  one   two\nthree\nfour  ")).toBe("4 words · 3 paragraphs");
    });
});

describe("appendParagraph", () => {
    it("returns addition directly when current text is blank", () => {
        expect(appendParagraph("", "New paragraph")).toBe("New paragraph");
        expect(appendParagraph("   ", "New paragraph")).toBe("New paragraph");
        expect(appendParagraph("\n\t ", "First\nSecond")).toBe("First\nSecond");
    });

    it("trims current text and separates addition with a blank line", () => {
        expect(appendParagraph("Existing draft", "Added paragraph")).toBe("Existing draft\n\nAdded paragraph");
        expect(appendParagraph("  Existing draft  \n\n", "Added paragraph")).toBe("Existing draft\n\nAdded paragraph");
        expect(appendParagraph("Para 1\n\nPara 2\n", "Para 3")).toBe("Para 1\n\nPara 2\n\nPara 3");
    });
});

describe("filterShelf", () => {
    const items: ShelfItem[] = [
        {
            id: "s1",
            kind: "suggestion",
            badge: "Suggested follow-up",
            meta: "From last run",
            text: "Add keyboard shortcuts for the review drawer.",
        },
        {
            id: "i1",
            kind: "saved",
            badge: "Saved idea",
            meta: "Saved just now",
            text: "Build a command palette with ⌘K.",
        },
        {
            id: "s2",
            kind: "suggestion",
            badge: "Review proposal",
            meta: "Previous review",
            text: "Tighten error states on offline retries.",
        },
        {
            id: "i2",
            kind: "saved",
            badge: "Saved idea",
            meta: "AgentArbitor",
            text: "Add literal .* search test coverage.",
        },
    ];

    it("filters by tab in input order when query is blank", () => {
        const tabs: Record<ShelfTab, string[]> = {
            suggestions: ["s1", "s2"],
            saved: ["i1", "i2"],
            all: ["s1", "i1", "s2", "i2"],
        };
        for (const [tab, expectedIds] of Object.entries(tabs) as [ShelfTab, string[]][]) {
            expect(filterShelf(items, tab, "").map((x) => x.id)).toEqual(expectedIds);
            expect(filterShelf(items, tab, "   ").map((x) => x.id)).toEqual(expectedIds);
        }
    });

    it("matches text or badge case-insensitively as a literal trimmed substring", () => {
        expect(filterShelf(items, "all", "PALETTE").map((x) => x.id)).toEqual(["i1"]);
        expect(filterShelf(items, "all", "  review proposal  ").map((x) => x.id)).toEqual(["s2"]);
        expect(filterShelf(items, "suggestions", "follow-up").map((x) => x.id)).toEqual(["s1"]);
        expect(filterShelf(items, "all", ".*").map((x) => x.id)).toEqual(["i2"]);
        expect(filterShelf(items, "all", "[a-z]+")).toEqual([]);
    });

    it("scopes query filtering to the active tab and ignores meta/id", () => {
        expect(filterShelf(items, "suggestions", "palette")).toEqual([]);
        expect(filterShelf(items, "saved", "Review proposal")).toEqual([]);
        expect(filterShelf(items, "all", "From last run")).toEqual([]);
        expect(filterShelf(items, "all", "s1")).toEqual([]);
    });

    it("does not mutate the input array", () => {
        const snapshot = [...items];
        const filtered = filterShelf(snapshot, "suggestions", "");
        expect(filtered).toHaveLength(2);
        expect(snapshot).toEqual(items);
    });
});

describe("isStartShortcut", () => {
    it("returns true only for Enter with metaKey or ctrlKey", () => {
        expect(isStartShortcut({ key: "Enter", metaKey: true, ctrlKey: false })).toBe(true);
        expect(isStartShortcut({ key: "Enter", metaKey: false, ctrlKey: true })).toBe(true);
        expect(isStartShortcut({ key: "Enter", metaKey: true, ctrlKey: true })).toBe(true);
    });

    it("returns false for plain Enter and non-Enter keys", () => {
        expect(isStartShortcut({ key: "Enter", metaKey: false, ctrlKey: false })).toBe(false);
        expect(isStartShortcut({ key: "enter", metaKey: true, ctrlKey: false })).toBe(false);
        expect(isStartShortcut({ key: "a", metaKey: true, ctrlKey: false })).toBe(false);
        expect(isStartShortcut({ key: "Escape", metaKey: false, ctrlKey: true })).toBe(false);
    });
});

describe("IdeaCard (01 · INTENT modal)", () => {
    it("renders header metrics, multi-line composer, shelf controls, and pipeline footer", async () => {
        const { ModalBody } = await import("./modal.tsx");
        const html = renderToStaticMarkup(
            createElement(ModalBody, {
                modal: ideaModal({
                    prompt: "First line\nSecond line",
                    savedCount: 2,
                    followUpIdea: "Follow up on verification.",
                    savedIdeas: [
                        savedIdea("1", "Saved one"),
                        savedIdea("2", "Saved two"),
                    ],
                }),
                permission: null,
                specGap: null,
                selectedFlow: featureFlow,
                workflowSteps: defaultSteps,
                act: () => {},
            }),
        );

        expect(html).toContain("01 · INTENT · 4 words · 2 paragraphs");
        expect(html).toContain("Saved (2)");
        expect(html).toContain("<textarea");
        expect(html).toContain("Enter adds newline · ⌘Enter starts run");
        expect(html).toContain("Clear idea");
        expect(html).not.toContain("Undo change");
        expect(html).toContain("project · AgentArbitor");
        expect(html).toContain("flow · Feature UI");
        expect(html).toContain("Save for later");
        expect(html).toContain("Start ↵");
        expect(html).toContain("Suggestions (1)");
        expect(html).toContain("Saved ideas (2)");
        expect(html).toContain("All");
        expect(html).toContain("Filter suggestions &amp; ideas…");
        expect(html).toContain("Pipeline: Design → Spec → Split → Build → Verify");
    });

    it("focuses the composer on mount, updates metrics, and enforces blank-vs-nonempty gating and shortcuts", async () => {
        const actions: Action[] = [];
        const h = await mountIdeaModal(ideaModal(), (a) => actions.push(a));
        try {
            expect(h.getFocusedType()?.type).toBe("textarea");
            expect(h.getText()).toContain("01 · INTENT · 0 words · 0 paragraphs");

            const textarea = h.findTextarea();
            expect(textarea.props?.rows).toBeGreaterThanOrEqual(4);
            expect(h.queryButton("Clear idea")).toBeUndefined();
            expect(h.queryButton("Undo change")).toBeUndefined();
            expect(h.findButton("Save for later").props?.disabled).toBe(true);
            expect(h.findButton("Start ↵").props?.disabled).toBe(true);

            // Whitespace-only input reveals Clear idea but keeps Save/Start disabled and metrics at 0.
            h.change(h.findTextarea(), "   \n ");
            expect(h.getText()).toContain("01 · INTENT · 0 words · 0 paragraphs");
            expect(h.queryButton("Clear idea")).toBeDefined();
            expect(h.findButton("Save for later").props?.disabled).toBe(true);
            expect(h.findButton("Start ↵").props?.disabled).toBe(true);

            h.keyDown(h.findTextarea(), { key: "Enter", metaKey: true });
            h.keyDown(h.findTextarea(), { key: "Enter", ctrlKey: true });
            expect(actions).toEqual([]);

            // Non-empty text enables actions, plain Enter does not start, Cmd/Ctrl+Enter starts.
            h.change(h.findTextarea(), "Build intent composer\nWith shelf");
            expect(h.getText()).toContain("01 · INTENT · 5 words · 2 paragraphs");
            expect(h.findButton("Save for later").props?.disabled).toBeFalsy();
            expect(h.findButton("Start ↵").props?.disabled).toBeFalsy();

            h.keyDown(h.findTextarea(), { key: "Enter" });
            expect(actions).toEqual([]);

            h.keyDown(h.findTextarea(), { key: "Enter", metaKey: true });
            h.keyDown(h.findTextarea(), { key: "Enter", ctrlKey: true });
            h.click(h.findButton("Start ↵"));
            expect(actions).toEqual([
                { type: "start", prompt: "Build intent composer\nWith shelf" },
                { type: "start", prompt: "Build intent composer\nWith shelf" },
                { type: "start", prompt: "Build intent composer\nWith shelf" },
            ]);
        } finally {
            h.unmount();
        }
    });

    it("supports Clear idea and single-step Undo toggle while focusing the composer", async () => {
        const h = await mountIdeaModal(ideaModal({ prompt: "Initial paragraph" }), () => {});
        try {
            expect(h.findTextarea().props?.value).toBe("Initial paragraph");

            h.click(h.findButton("Clear idea"));
            expect(h.findTextarea().props?.value).toBe("");
            expect(h.getText()).toContain("01 · INTENT · 0 words · 0 paragraphs");
            expect(h.queryButton("Clear idea")).toBeUndefined();
            expect(h.queryButton("Undo change")).toBeDefined();
            expect(h.getFocusedType()?.type).toBe("textarea");

            // Undo restores previous draft.
            h.click(h.findButton("Undo change"));
            expect(h.findTextarea().props?.value).toBe("Initial paragraph");
            expect(h.getText()).toContain("01 · INTENT · 2 words · 1 paragraph");
            expect(h.getFocusedType()?.type).toBe("textarea");

            // Clicking Undo change again swaps back to the empty state.
            h.click(h.findButton("Undo change"));
            expect(h.findTextarea().props?.value).toBe("");
        } finally {
            h.unmount();
        }
    });

    it("handles Save for later, modal.saved clearing without overwriting undo, banner dismissal, and saveError", async () => {
        const actions: Action[] = [];
        const h = await mountIdeaModal(
            ideaModal({ prompt: "Draft idea to save" }),
            (a) => actions.push(a),
            { selectedFlow: featureFlow },
        );
        try {
            h.click(h.findButton("Save for later"));
            expect(actions).toEqual([{ type: "savedIdeas.save", prompt: "Draft idea to save" }]);

            // Simulate main-process modal update after save succeeds.
            h.update(
                ideaModal({
                    prompt: "",
                    saved: true,
                    savedCount: 1,
                    savedIdeas: [savedIdea("idea-1", "Draft idea to save")],
                }),
            );

            expect(h.findTextarea().props?.value).toBe("");
            expect(h.getText()).toContain("Saved (1)");
            expect(h.getText()).toContain("Saved ideas (1)");
            expect(h.getText()).toContain("Saved paragraph to your ideas list.");
            // Switched to Saved ideas tab, so the newly saved idea card is visible.
            expect(h.getText()).toContain("Saved idea");
            expect(h.getText()).toContain("Saved just now");

            // Dismiss hides status banner (saved idea cards do not have Dismiss).
            h.click(h.findButton("Dismiss"));
            expect(h.getText()).not.toContain("Saved paragraph to your ideas list.");

            // Undo change still holds the saved draft after modal.saved cleared the composer.
            h.click(h.findButton("Undo change"));
            expect(h.findTextarea().props?.value).toBe("Draft idea to save");

            // Save error renders as an alert.
            h.update(ideaModal({ prompt: "Draft idea to save", saveError: "Disk full" }));
            const alerts = h.findByRole("alert");
            expect(alerts.map((el) => textContent(el)).join(" ")).toContain("Disk full");
        } finally {
            h.unmount();
        }
    });

    it("switches to Saved ideas and focuses search input when header Saved (<n>) is clicked", async () => {
        const actions: Action[] = [];
        const h = await mountIdeaModal(
            ideaModal({
                followUpIdea: "Suggestion body",
                savedCount: 1,
                savedIdeas: [savedIdea("i1", "Saved body", { projectId: "AgentArbitor", flowId: "feature" })],
            }),
            (a) => actions.push(a),
        );
        try {
            // Default tab is Suggestions.
            expect(h.getText()).toContain("Suggestion body");
            expect(h.getText()).not.toContain("Saved body");

            h.click(h.findButton("Saved (1)"));
            expect(actions).toEqual([]);
            expect(h.getFocusedType()).toEqual({ type: "input", placeholder: "Filter suggestions & ideas…" });
            expect(h.getText()).toContain("Saved body");
            expect(h.getText()).toContain("AgentArbitor");
            expect(h.getText()).not.toContain("Suggestion body");

            // Saved idea cards do not show a Dismiss action.
            expect(h.queryButton("Dismiss")).toBeUndefined();
        } finally {
            h.unmount();
        }
    });

    it("displays Suggestions, Review proposal with openCompletedReview, All tab, search filtering, <mark> highlights, and empty state", async () => {
        const actions: Action[] = [];
        const followUp = "First follow-up line\nSecond follow-up line";
        const proposal = "Check <script>alert(1)</script> alpha retry handling.";
        const savedText = "Saved alpha palette prompt";

        const h = await mountIdeaModal(
            ideaModal({
                followUpIdea: followUp,
                reviewProposal: proposal,
                completedReview: true,
                savedCount: 1,
                savedIdeas: [savedIdea("s1", savedText)],
            }),
            (a) => actions.push(a),
        );
        try {
            expect(h.getText()).toContain("Suggestions (2)");
            expect(h.getText()).toContain("Saved ideas (1)");
            expect(h.getText()).toContain("Suggested follow-up");
            expect(h.getText()).toContain("From last run");
            expect(h.getText()).toContain(followUp);
            expect(h.getText()).toContain("Review proposal");
            expect(h.getText()).toContain("Previous review");
            expect(h.getText()).toContain(proposal);

            // Review proposal card keeps openCompletedReview reachable.
            const proposalCard = h.findCardContaining("Review proposal");
            const nonShelfLabels = new Set(["Replace editor", "+ Append paragraph", "Dismiss"]);
            const cardButtons = h.findButtonsIn(proposalCard, (label) => !nonShelfLabels.has(label));
            for (const btn of cardButtons) {
                btn.props?.onClick?.();
            }
            expect(actions).toContainEqual({ type: "openCompletedReview" });

            // Switch to All tab to see both suggestions and saved ideas.
            h.click(h.findButton("All"));
            expect(h.getText()).toContain(followUp);
            expect(h.getText()).toContain(proposal);
            expect(h.getText()).toContain(savedText);

            // Search filters and highlights literal matches with <mark> without executing raw HTML.
            h.change(h.findSearchInput(), "alpha");
            expect(h.getText()).not.toContain(followUp);
            expect(h.getText()).toContain(proposal);
            expect(h.getText()).toContain(savedText);
            const marks = h.findElements("mark");
            expect(marks.map((m) => textContent(m))).toEqual(["alpha", "alpha"]);
            expect(h.findElements("script")).toHaveLength(0);

            // Badge matching works too.
            h.change(h.findSearchInput(), "follow-up");
            expect(h.getText()).toContain(followUp);
            expect(h.getText()).not.toContain(savedText);

            // No matches shows empty-state card.
            h.change(h.findSearchInput(), "nonexistent-query-xyz");
            expect(h.getText()).toContain("No matching suggestions or saved ideas.");
        } finally {
            h.unmount();
        }
    });

    it("supports Replace editor, + Append paragraph, and local Dismiss on suggestion cards with undo", async () => {
        const h = await mountIdeaModal(
            ideaModal({
                prompt: "Existing paragraph",
                followUpIdea: "Follow-up paragraph",
                reviewProposal: "Proposal paragraph",
            }),
            () => {},
        );
        try {
            const followUpCard = h.findCardContaining("Suggested follow-up");
            h.click(h.findButtonIn(followUpCard, "+ Append paragraph"));
            expect(h.findTextarea().props?.value).toBe("Existing paragraph\n\nFollow-up paragraph");
            expect(h.getText()).toContain('Appended "Suggested follow-up" as a new paragraph.');
            expect(h.getFocusedType()?.type).toBe("textarea");

            // Undo restores previous draft.
            h.click(h.findButton("Undo change"));
            expect(h.findTextarea().props?.value).toBe("Existing paragraph");

            // Replace editor replaces draft, snapshots previous text, and shows banner.
            const proposalCard = h.findCardContaining("Review proposal");
            h.click(h.findButtonIn(proposalCard, "Replace editor"));
            expect(h.findTextarea().props?.value).toBe("Proposal paragraph");
            expect(h.getText()).toContain('Loaded "Review proposal" into composer.');
            expect(h.getFocusedType()?.type).toBe("textarea");

            h.click(h.findButton("Undo change"));
            expect(h.findTextarea().props?.value).toBe("Existing paragraph");

            // Dismiss on a suggestion card removes it locally and decrements Suggestions count.
            const followUpCardAfter = h.findCardContaining("Suggested follow-up");
            h.click(h.findButtonIn(followUpCardAfter, "Dismiss"));
            expect(h.getText()).toContain("Suggestions (1)");
            expect(h.getText()).not.toContain("Follow-up paragraph");
            expect(h.getText()).toContain("Proposal paragraph");
        } finally {
            h.unmount();
        }
    });

    it("handles project button visibility, chooseProject action, and pipeline footer visibility rules", async () => {
        const actions: Action[] = [];
        const h = await mountIdeaModal(
            ideaModal({ project: null }),
            (a) => actions.push(a),
            { selectedFlow: featureFlow, workflowSteps: defaultSteps },
        );
        try {
            h.click(h.findButton("choose project…"));
            expect(actions).toEqual([{ type: "chooseProject" }]);
            expect(h.getText()).toContain("flow · Feature UI");
            expect(h.getText()).toContain("Pipeline: Design → Spec → Split → Build → Verify");

            // Custom flow without builtin stages hides both project button and pipeline footer.
            h.update(ideaModal({ project: "AgentArbitor" }), {
                selectedFlow: customNoBuiltinFlow,
                workflowSteps: defaultSteps,
            });
            expect(h.queryButton(/project/)).toBeUndefined();
            expect(h.getText()).toContain("flow · Custom Notes");
            expect(h.getText()).not.toContain("Pipeline:");

            // Empty workflowSteps also hides pipeline footer even with builtin flow.
            h.update(ideaModal({ project: "AgentArbitor" }), {
                selectedFlow: featureFlow,
                workflowSteps: [],
            });
            expect(h.queryButton("project · AgentArbitor")).toBeDefined();
            expect(h.getText()).not.toContain("Pipeline:");
        } finally {
            h.unmount();
        }
    });
});
