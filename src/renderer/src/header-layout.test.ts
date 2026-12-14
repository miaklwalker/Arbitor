import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
    BRAND_CLASS,
    HEADER_CLASS,
    LIBRARY_ZONE_CLASS,
    LOVED_ACTIVE_CLASS,
    RAIL_CLASS,
    RAIL_STEP_CLASS,
    RUN_ACTIONS_CLASS,
    RUN_TIER_CLASS,
    RUN_TIER_EDIT_CLASS,
    STOP_CLASS,
    TOOL_ACTIVE_CLASS,
    TOOL_CLASS,
    TOP_TIER_CLASS,
    ZONE_CLASS,
    ZONE_LABEL_CLASS,
} from "./header-layout.ts";

const TOP_TIER_BUTTON_LABELS = [
    "Providers",
    "Models",
    "Edit flow",
    "＋ Create a flow",
    "Save idea",
    "Saved Ideas",
    "♥ Loved",
    "History",
] as const;

const TOP_TIER_ZONE_LABELS = ["Environment", "Flow", "Library"] as const;

const ALL_TOP_TIER_LABELS = [...TOP_TIER_BUTTON_LABELS, ...TOP_TIER_ZONE_LABELS] as const;

const RUN_TIER_LABELS = [
    "Answer →",
    "View flow",
    "Reset",
    "■ Stop",
    "✕ Close",
    "Save Flow",
] as const;

const NON_LABEL_ATTRIBUTES = new Set([
    "className",
    "type",
    "role",
    "key",
    "id",
    "value",
    "viewBox",
    "fill",
    "d",
    "cx",
    "cy",
    "r",
    "width",
    "height",
]);

function classTokens(classes: string): string[] {
    expect(typeof classes).toBe("string");
    return classes.trim().split(/\s+/).filter(Boolean);
}

function parseAppSource(): ts.SourceFile {
    return ts.createSourceFile(
        "App.tsx",
        readFileSync(new URL("./App.tsx", import.meta.url), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
    );
}

function visit(node: ts.Node, inspect: (node: ts.Node) => void): void {
    inspect(node);
    node.forEachChild((child) => visit(child, inspect));
}

function getClassNameAttribute(element: ts.JsxOpeningLikeElement): ts.JsxAttribute | undefined {
    return element.attributes.properties.find(
        (attribute): attribute is ts.JsxAttribute =>
            ts.isJsxAttribute(attribute) && attribute.name.getText() === "className",
    );
}

function usesExactClassIdentifier(element: ts.JsxOpeningLikeElement, name: string): boolean {
    const attr = getClassNameAttribute(element);
    const value = attr?.initializer;
    return value !== undefined && ts.isJsxExpression(value) && value.expression?.getText() === name;
}

function referencesAnyClassIdentifier(element: ts.JsxOpeningLikeElement, names: ReadonlySet<string>): boolean {
    const attr = getClassNameAttribute(element);
    const value = attr?.initializer;
    if (!value || !ts.isJsxExpression(value) || !value.expression) return false;
    let found = false;
    visit(value.expression, (node) => {
        if (ts.isIdentifier(node) && names.has(node.text)) {
            found = true;
        }
    });
    return found;
}

function referencesClassIdentifier(element: ts.JsxOpeningLikeElement, name: string): boolean {
    return referencesAnyClassIdentifier(element, new Set([name]));
}

function isStringLikeLiteral(node: ts.Node): node is ts.StringLiteral | ts.TemplateLiteralLikeNode {
    return (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)
    );
}

function subtreeContainsToken(root: ts.Node, token: string): boolean {
    let found = false;
    visit(root, (node) => {
        if (isStringLikeLiteral(node) && node.text.split(/\s+/).includes(token)) {
            found = true;
        }
    });
    return found;
}

function findHelperIdentifiersMatching(source: ts.SourceFile, matches: (node: ts.Node) => boolean): Set<string> {
    const helpers = new Set<string>();
    visit(source, (node) => {
        if (ts.isFunctionDeclaration(node) && node.name && node.name.text !== "App" && node.body && matches(node.body)) {
            helpers.add(node.name.text);
        } else if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer &&
            matches(node.initializer)
        ) {
            helpers.add(node.name.text);
        }
    });
    return helpers;
}

function findHelperIdentifiersReferencing(source: ts.SourceFile, targetIdentifier: string): Set<string> {
    return findHelperIdentifiersMatching(source, (node) => {
        let found = false;
        visit(node, (inner) => {
            if (ts.isIdentifier(inner) && inner.text === targetIdentifier) {
                found = true;
            }
        });
        return found;
    });
}

function collectVarInitializers(source: ts.SourceFile): Map<string, ts.Expression> {
    const vars = new Map<string, ts.Expression>();
    visit(source, (node) => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            vars.set(node.name.text, node.initializer);
        }
    });
    return vars;
}

function containsIdentifier(root: ts.Node, name: string): boolean {
    let found = false;
    visit(root, (node) => {
        if (ts.isIdentifier(node) && node.text === name) {
            found = true;
        }
    });
    return found;
}

function exprHidesDuringOnboarding(
    expr: ts.Expression,
    vars: ReadonlyMap<string, ts.Expression>,
    seen = new Set<string>(),
): boolean {
    if (exprHasNegatedIdentifier(expr, "onboarding", vars) || containsIdentifier(expr, "backdropPeeks")) {
        return true;
    }
    let found = false;
    visit(expr, (node) => {
        if (
            ts.isBinaryExpression(node) &&
            (node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken ||
                node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
            ts.isStringLiteral(node.right) &&
            node.right.text === "onboarding"
        ) {
            found = true;
        } else if (ts.isIdentifier(node) && vars.has(node.text) && !seen.has(node.text)) {
            seen.add(node.text);
            if (exprHidesDuringOnboarding(vars.get(node.text)!, vars, seen)) {
                found = true;
            }
        }
    });
    return found;
}

function exprHasNegatedIdentifier(
    expr: ts.Expression,
    target: string,
    vars: ReadonlyMap<string, ts.Expression>,
    seen = new Set<string>(),
): boolean {
    let found = false;
    visit(expr, (node) => {
        if (
            ts.isPrefixUnaryExpression(node) &&
            node.operator === ts.SyntaxKind.ExclamationToken &&
            ts.isIdentifier(node.operand) &&
            node.operand.text === target
        ) {
            found = true;
        } else if (ts.isIdentifier(node) && vars.has(node.text) && !seen.has(node.text)) {
            seen.add(node.text);
            if (exprHasNegatedIdentifier(vars.get(node.text)!, target, vars, seen)) {
                found = true;
            }
        }
    });
    return found;
}

function exprRequiresPositiveIdentifier(
    expr: ts.Expression,
    targets: ReadonlySet<string>,
    vars: ReadonlyMap<string, ts.Expression>,
    seen = new Set<string>(),
): boolean {
    if (ts.isParenthesizedExpression(expr)) {
        return exprRequiresPositiveIdentifier(expr.expression, targets, vars, seen);
    }
    if (ts.isBinaryExpression(expr)) {
        if (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            return (
                exprRequiresPositiveIdentifier(expr.left, targets, vars, seen) ||
                exprRequiresPositiveIdentifier(expr.right, targets, vars, seen)
            );
        }
        if (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
            return (
                exprRequiresPositiveIdentifier(expr.left, targets, vars, seen) &&
                exprRequiresPositiveIdentifier(expr.right, targets, vars, seen)
            );
        }
        return false;
    }
    if (ts.isPrefixUnaryExpression(expr)) {
        return false;
    }
    if (ts.isIdentifier(expr)) {
        if (targets.has(expr.text)) return true;
        if (vars.has(expr.text) && !seen.has(expr.text)) {
            seen.add(expr.text);
            return exprRequiresPositiveIdentifier(vars.get(expr.text)!, targets, vars, seen);
        }
        return false;
    }
    if (ts.isPropertyAccessExpression(expr)) {
        return targets.has(expr.name.text);
    }
    return false;
}

function collectRawRailBindings(source: ts.SourceFile): {
    railVars: Set<string>;
    rawActionsVars: Set<string>;
} {
    const railVars = new Set<string>();
    const rawActionsVars = new Set<string>();
    const augmentedVars = new Set<string>();

    const isBuildHeaderRailCall = (node: ts.Node): boolean =>
        ts.isCallExpression(node) && node.expression.getText() === "buildHeaderRail";

    visit(source, (node) => {
        if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression) &&
            ts.isIdentifier(node.expression.expression) &&
            ["push", "unshift", "splice"].includes(node.expression.name.text) &&
            subtreeContainsToken(node, "viewFlow")
        ) {
            augmentedVars.add(node.expression.expression.text);
        }
    });

    visit(source, (node) => {
        if (!ts.isVariableDeclaration(node) || !node.initializer) return;
        if (ts.isIdentifier(node.name) && isBuildHeaderRailCall(node.initializer)) {
            railVars.add(node.name.text);
        }
    });

    visit(source, (node) => {
        if (!ts.isVariableDeclaration(node) || !node.initializer) return;
        if (ts.isObjectBindingPattern(node.name)) {
            const initIsRail =
                isBuildHeaderRailCall(node.initializer) ||
                (ts.isIdentifier(node.initializer) && railVars.has(node.initializer.text));
            if (initIsRail) {
                for (const el of node.name.elements) {
                    if (ts.isIdentifier(el.name) && (el.propertyName?.getText() ?? el.name.text) === "actions") {
                        if (!augmentedVars.has(el.name.text)) rawActionsVars.add(el.name.text);
                    }
                }
            }
        } else if (ts.isIdentifier(node.name)) {
            const init = node.initializer;
            if (
                ts.isPropertyAccessExpression(init) &&
                init.name.text === "actions" &&
                (isBuildHeaderRailCall(init.expression) ||
                    (ts.isIdentifier(init.expression) && railVars.has(init.expression.text))) &&
                !augmentedVars.has(node.name.text)
            ) {
                rawActionsVars.add(node.name.text);
            }
        }
    });

    return { railVars, rawActionsVars };
}

function isRawActionsExpression(
    expr: ts.Expression,
    railVars: ReadonlySet<string>,
    rawActionsVars: ReadonlySet<string>,
): boolean {
    if (ts.isIdentifier(expr)) {
        return rawActionsVars.has(expr.text);
    }
    if (ts.isPropertyAccessExpression(expr) && expr.name.text === "actions") {
        return (
            (ts.isIdentifier(expr.expression) && railVars.has(expr.expression.text)) ||
            (ts.isCallExpression(expr.expression) && expr.expression.expression.getText() === "buildHeaderRail")
        );
    }
    return false;
}

function exprGatesOnRawRailViewFlow(
    expr: ts.Expression,
    railVars: ReadonlySet<string>,
    rawActionsVars: ReadonlySet<string>,
    vars: ReadonlyMap<string, ts.Expression>,
    seen = new Set<string>(),
): boolean {
    if (ts.isParenthesizedExpression(expr)) {
        return exprGatesOnRawRailViewFlow(expr.expression, railVars, rawActionsVars, vars, seen);
    }
    if (ts.isPrefixUnaryExpression(expr)) {
        return false;
    }
    if (ts.isBinaryExpression(expr)) {
        if (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            return (
                exprGatesOnRawRailViewFlow(expr.left, railVars, rawActionsVars, vars, seen) ||
                exprGatesOnRawRailViewFlow(expr.right, railVars, rawActionsVars, vars, seen)
            );
        }
        if (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
            return (
                exprGatesOnRawRailViewFlow(expr.left, railVars, rawActionsVars, vars, seen) &&
                exprGatesOnRawRailViewFlow(expr.right, railVars, rawActionsVars, vars, seen)
            );
        }
        return false;
    }
    if (
        ts.isCallExpression(expr) &&
        ts.isPropertyAccessExpression(expr.expression) &&
        expr.expression.name.text === "includes" &&
        expr.arguments.length === 1 &&
        ts.isStringLiteral(expr.arguments[0]!) &&
        expr.arguments[0]!.text === "viewFlow"
    ) {
        return isRawActionsExpression(expr.expression.expression, railVars, rawActionsVars);
    }
    if (ts.isIdentifier(expr) && vars.has(expr.text) && !seen.has(expr.text)) {
        seen.add(expr.text);
        return exprGatesOnRawRailViewFlow(vars.get(expr.text)!, railVars, rawActionsVars, vars, seen);
    }
    return false;
}

function classNameContainsToken(element: ts.JsxOpeningLikeElement, token: string): boolean {
    const attr = getClassNameAttribute(element);
    const value = attr?.initializer;
    if (!value) return false;
    if (ts.isStringLiteral(value)) {
        return value.text.split(/\s+/).includes(token);
    }
    if (ts.isJsxExpression(value) && value.expression) {
        return subtreeContainsToken(value.expression, token);
    }
    return false;
}

function nonEmptyChildren(element: ts.JsxElement): ts.JsxChild[] {
    return element.children.filter((child) =>
        ts.isJsxText(child)
            ? child.text.trim() !== ""
            : !ts.isJsxExpression(child) || child.expression !== undefined,
    );
}

function normalizeText(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

function isNonLabelStringLiteral(node: ts.Node): boolean {
    let cur: ts.Node | undefined = node.parent;
    while (cur) {
        if (ts.isImportDeclaration(cur)) return true;
        if (ts.isJsxAttribute(cur) && NON_LABEL_ATTRIBUTES.has(cur.name.getText())) {
            return true;
        }
        cur = cur.parent;
    }
    return false;
}

function isSrOnlyElement(node: ts.Node): boolean {
    return (
        (ts.isJsxElement(node) && classNameContainsToken(node.openingElement, "sr-only")) ||
        (ts.isJsxSelfClosingElement(node) && classNameContainsToken(node, "sr-only"))
    );
}

function collectElementInlineText(element: ts.JsxElement): string {
    const parts: string[] = [];
    const walk = (node: ts.Node) => {
        if (isSrOnlyElement(node)) return;
        if (ts.isJsxText(node)) {
            const text = normalizeText(node.text);
            if (text) parts.push(text);
            return;
        }
        if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !isNonLabelStringLiteral(node)) {
            const text = normalizeText(node.text);
            if (text) parts.push(text);
            return;
        }
        node.forEachChild(walk);
    };
    element.children.forEach(walk);
    return normalizeText(parts.join(" "));
}

function visitOutside(root: ts.Node, excluded: ts.Node, inspect: (node: ts.Node) => void): void {
    if (root === excluded) return;
    inspect(root);
    root.forEachChild((child) => visitOutside(child, excluded, inspect));
}

function collectLabels(root: ts.Node, excluded?: ts.Node): Set<string> {
    const labels = new Set<string>();
    const walk = (node: ts.Node) => {
        if (ts.isJsxText(node)) {
            const text = normalizeText(node.text);
            if (text) labels.add(text);
        } else if (
            (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
            !isNonLabelStringLiteral(node)
        ) {
            const text = normalizeText(node.text);
            if (text) labels.add(text);
        } else if (ts.isJsxElement(node)) {
            const tag = node.openingElement.tagName.getText();
            if (tag === "button" || tag === "summary") {
                const combined = collectElementInlineText(node);
                if (combined) labels.add(combined);
            }
        }
    };
    if (excluded) {
        visitOutside(root, excluded, walk);
    } else {
        visit(root, walk);
    }
    return labels;
}

function appNonTopStringTokens(source: ts.SourceFile, topTier: ts.JsxElement): Set<string> {
    const tokens = new Set<string>();
    visitOutside(source, topTier, (node) => {
        if (!isStringLikeLiteral(node)) return;
        for (const token of node.text.split(/\s+/)) {
            if (token) tokens.add(token);
        }
    });
    return tokens;
}

function findHeaderAndTiers(source: ts.SourceFile): {
    header: ts.JsxElement;
    topTier: ts.JsxElement;
    runTier: ts.JsxElement;
} {
    const headers: ts.JsxElement[] = [];
    visit(source, (node) => {
        if (
            ts.isJsxElement(node) &&
            node.openingElement.tagName.getText() === "header" &&
            usesExactClassIdentifier(node.openingElement, "HEADER_CLASS")
        ) {
            headers.push(node);
        }
    });
    expect(headers).toHaveLength(1);
    const header = headers[0]!;
    const children = nonEmptyChildren(header);
    expect(children).toHaveLength(2);

    const [first, second] = children;
    if (!first || !ts.isJsxElement(first)) {
        throw new Error("Expected the top tier to be the first direct child element of <header>");
    }
    if (!second || !ts.isJsxElement(second)) {
        throw new Error("Expected the run tier to be the second direct child element of <header>");
    }
    expect(referencesClassIdentifier(first.openingElement, "TOP_TIER_CLASS")).toBe(true);
    expect(referencesClassIdentifier(second.openingElement, "RUN_TIER_CLASS")).toBe(true);

    return { header, topTier: first, runTier: second };
}

function findElementsReferencingAnyClass(root: ts.Node, classConstants: ReadonlySet<string>): ts.JsxElement[] {
    const matches: ts.JsxElement[] = [];
    visit(root, (node) => {
        if (ts.isJsxElement(node) && referencesAnyClassIdentifier(node.openingElement, classConstants)) {
            matches.push(node);
        }
    });
    return matches;
}

function findElementsReferencingClass(root: ts.Node, classConstant: string): ts.JsxElement[] {
    return findElementsReferencingAnyClass(root, new Set([classConstant]));
}

function hasClassTokenInSubtree(root: ts.Node, token: string): boolean {
    let found = false;
    visit(root, (node) => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            if (classNameContainsToken(node, token)) found = true;
        }
    });
    return found;
}

describe("header layout constants", () => {
    it("exports full-width outer header classes without centered container limits", () => {
        const classes = classTokens(HEADER_CLASS);
        expect(classes).toContain("w-full");
        for (const centeredClass of ["max-w-6xl", "mx-auto", "justify-center"]) {
            expect(classes).not.toContain(centeredClass);
        }
    });

    it("keeps the brand compact and on one line", () => {
        expect(classTokens(BRAND_CLASS)).toEqual(expect.arrayContaining(["shrink-0", "whitespace-nowrap"]));
    });

    it("exports wrapping full-width classes for both tiers and flex layout for zones, rail, and actions", () => {
        expect(classTokens(TOP_TIER_CLASS)).toEqual(expect.arrayContaining(["flex", "flex-wrap", "w-full"]));
        expect(classTokens(ZONE_CLASS).length).toBeGreaterThan(0);
        expect(classTokens(ZONE_LABEL_CLASS).length).toBeGreaterThan(0);
        expect(classTokens(LIBRARY_ZONE_CLASS)).toContain("ml-auto");

        expect(classTokens(RUN_TIER_CLASS)).toEqual(expect.arrayContaining(["flex", "flex-wrap", "w-full"]));
        expect(classTokens(RUN_TIER_EDIT_CLASS).length).toBeGreaterThan(0);
        expect(classTokens(RAIL_CLASS)).toEqual(expect.arrayContaining(["flex", "flex-wrap", "flex-1"]));
        expect(classTokens(RAIL_STEP_CLASS).length).toBeGreaterThan(0);
        expect(classTokens(RUN_ACTIONS_CLASS)).toContain("flex-wrap");
    });

    it("preserves existing tool, active, loved, and stop style constants", () => {
        for (const value of [TOOL_CLASS, TOOL_ACTIVE_CLASS, LOVED_ACTIVE_CLASS, STOP_CLASS]) {
            expect(classTokens(value).length).toBeGreaterThan(0);
        }
    });
});

describe("two-tier header in App.tsx", () => {
    it("renders one outer header with the top tier first, run tier second, and canvas host in normal flow after it", () => {
        const source = parseAppSource();
        const { header, runTier } = findHeaderAndTiers(source);
        expect(referencesClassIdentifier(runTier.openingElement, "RUN_TIER_EDIT_CLASS")).toBe(true);

        const parent = header.parent;
        if (!ts.isJsxElement(parent) && !ts.isJsxFragment(parent)) {
            throw new Error("Expected <header> to have a JSX parent container");
        }
        const siblings = parent.children.filter((child) =>
            ts.isJsxText(child)
                ? child.text.trim() !== ""
                : !ts.isJsxExpression(child) || child.expression !== undefined,
        );
        const headerIndex = siblings.indexOf(header);
        const hostIndex = siblings.findIndex((sibling) => {
            if (!ts.isJsxElement(sibling)) return false;
            return sibling.openingElement.attributes.properties.some(
                (prop) =>
                    ts.isJsxAttribute(prop) &&
                    prop.name.getText() === "ref" &&
                    prop.initializer !== undefined &&
                    ts.isJsxExpression(prop.initializer) &&
                    prop.initializer.expression?.getText() === "hostRef",
            );
        });
        expect(headerIndex).toBeGreaterThanOrEqual(0);
        expect(hostIndex).toBeGreaterThan(headerIndex);
    });

    it("places the unconditional brand with logo svg and Arbitor text first in the top tier", () => {
        const source = parseAppSource();
        const { topTier } = findHeaderAndTiers(source);
        const [brand] = nonEmptyChildren(topTier);
        if (!brand || !ts.isJsxElement(brand)) {
            throw new Error("Expected the brand to be the first, unconditional child of the top tier");
        }
        expect(referencesClassIdentifier(brand.openingElement, "BRAND_CLASS")).toBe(true);

        const brandContent: string[] = [];
        let conditionalSvg = false;
        visit(brand, (node) => {
            if (
                (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
                node.tagName.getText() === "svg"
            ) {
                brandContent.push("logo");
                let cur: ts.Node | undefined = node.parent;
                while (cur && cur !== brand) {
                    if (ts.isConditionalExpression(cur) || ts.isBinaryExpression(cur)) {
                        conditionalSvg = true;
                    }
                    cur = cur.parent;
                }
            }
            if ((ts.isJsxText(node) || ts.isStringLiteral(node)) && node.text.trim() === "Arbitor") {
                brandContent.push("name");
            }
        });
        expect(brandContent).toEqual(["logo", "name"]);
        expect(conditionalSvg).toBe(false);
    });

    it("groups top-tier controls into Environment, Flow, and right-aligned Library zones with all top-tier labels", () => {
        const source = parseAppSource();
        const { topTier } = findHeaderAndTiers(source);

        const topLabels = collectLabels(topTier);
        for (const label of ALL_TOP_TIER_LABELS) {
            expect(topLabels.has(label)).toBe(true);
        }
        for (const runLabel of RUN_TIER_LABELS) {
            expect(topLabels.has(runLabel)).toBe(false);
        }

        const zoneLabels = findElementsReferencingClass(topTier, "ZONE_LABEL_CLASS");
        expect(zoneLabels.map((el) => collectElementInlineText(el))).toEqual(["Environment", "Flow", "Library"]);

        const zones = findElementsReferencingClass(topTier, "ZONE_CLASS");
        expect(zones.length).toBeGreaterThanOrEqual(2);
        expect(collectLabels(zones[0]!).has("Environment")).toBe(true);
        expect(collectLabels(zones[0]!).has("Providers")).toBe(true);
        expect(collectLabels(zones[0]!).has("Models")).toBe(true);

        expect(collectLabels(zones[1]!).has("Flow")).toBe(true);
        expect(collectLabels(zones[1]!).has("Edit flow")).toBe(true);
        // Custom flow stage models are set from the stage card, like the pipeline's.
        expect(collectLabels(zones[1]!).has("Flow models")).toBe(false);
        expect(collectLabels(zones[1]!).has("＋ Create a flow")).toBe(true);

        const libraryZones = findElementsReferencingClass(topTier, "LIBRARY_ZONE_CLASS");
        expect(libraryZones).toHaveLength(1);
        const libraryLabels = collectLabels(libraryZones[0]!);
        for (const expected of ["Library", "Save idea", "Saved Ideas", "♥ Loved", "History"]) {
            expect(libraryLabels.has(expected)).toBe(true);
        }

        // Providers menu lives in <details> and floats above the bottom tier with absolute positioning.
        let hasProviderDetails = false;
        let hasFloatingMenu = false;
        visit(zones[0]!, (node) => {
            if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === "details") {
                if (collectLabels(node).has("Providers")) {
                    hasProviderDetails = true;
                    if (hasClassTokenInSubtree(node, "absolute")) {
                        hasFloatingMenu = true;
                    }
                }
            }
        });
        expect(hasProviderDetails).toBe(true);
        expect(hasFloatingMenu).toBe(true);
    });

    it("imports and calls buildHeaderRail, renders the rail and actions in the bottom tier, and keeps tiers separated", () => {
        const source = parseAppSource();
        let importsBuildHeaderRail = false;
        visit(source, (node) => {
            if (!ts.isImportDeclaration(node)) return;
            if (!ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== "./header-rail.ts") return;
            const named = node.importClause?.namedBindings;
            if (named && ts.isNamedImports(named)) {
                if (named.elements.some((el) => el.name.text === "buildHeaderRail")) {
                    importsBuildHeaderRail = true;
                }
            }
        });
        expect(importsBuildHeaderRail).toBe(true);

        let callsBuildHeaderRail = false;
        visit(source, (node) => {
            if (ts.isCallExpression(node) && node.expression.getText() === "buildHeaderRail") {
                callsBuildHeaderRail = true;
            }
        });
        expect(callsBuildHeaderRail).toBe(true);

        const { topTier, runTier } = findHeaderAndTiers(source);
        const runTierLabels = collectLabels(runTier);
        for (const topLabel of ALL_TOP_TIER_LABELS) {
            expect(runTierLabels.has(topLabel)).toBe(false);
        }

        // All run-tier labels exist in App.tsx outside the top tier.
        const appNonTopLabels = collectLabels(source, topTier);
        for (const runLabel of RUN_TIER_LABELS) {
            expect(appNonTopLabels.has(runLabel)).toBe(true);
        }

        // Rail container, step segments with nowrap labels, duration pills, and action container are in the run tier.
        const railContainers = findElementsReferencingClass(runTier, "RAIL_CLASS");
        expect(railContainers.length).toBeGreaterThanOrEqual(1);
        const stepClassIds = new Set(["RAIL_STEP_CLASS", ...findHelperIdentifiersReferencing(source, "RAIL_STEP_CLASS")]);
        const railSteps = findElementsReferencingAnyClass(runTier, stepClassIds);
        expect(railSteps.length).toBeGreaterThanOrEqual(1);
        expect(
            classTokens(RAIL_STEP_CLASS).includes("whitespace-nowrap") ||
                railSteps.some((stepEl) => hasClassTokenInSubtree(stepEl, "whitespace-nowrap")),
        ).toBe(true);
        const pillHelperIds = findHelperIdentifiersMatching(source, (node) =>
            subtreeContainsToken(node, "duration-pill"),
        );
        expect(
            hasClassTokenInSubtree(runTier, "duration-pill") ||
                findElementsReferencingAnyClass(runTier, pillHelperIds).length > 0 ||
                appNonTopStringTokens(source, topTier).has("duration-pill"),
        ).toBe(true);

        const actionContainers = findElementsReferencingClass(runTier, "RUN_ACTIONS_CLASS");
        expect(actionContainers.length).toBeGreaterThanOrEqual(1);

        // Stop uses STOP_CLASS and Save Flow uses selected-fill.
        const nonTopButtons: ts.JsxElement[] = [];
        visitOutside(source, topTier, (node) => {
            if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === "button") {
                nonTopButtons.push(node);
            }
        });
        const runTierButtons: ts.JsxElement[] = [];
        visit(runTier, (node) => {
            if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === "button") {
                runTierButtons.push(node);
            }
        });

        const stopButton = nonTopButtons.find((btn) => collectLabels(btn).has("■ Stop"));
        if (stopButton) {
            expect(referencesClassIdentifier(stopButton.openingElement, "STOP_CLASS")).toBe(true);
        } else {
            expect(runTierButtons.some((btn) => referencesClassIdentifier(btn.openingElement, "STOP_CLASS"))).toBe(true);
        }

        const saveFlowButton = nonTopButtons.find((btn) => collectLabels(btn).has("Save Flow"));
        if (saveFlowButton) {
            expect(classNameContainsToken(saveFlowButton.openingElement, "selected-fill")).toBe(true);
        } else {
            expect(runTierButtons.some((btn) => classNameContainsToken(btn.openingElement, "selected-fill"))).toBe(true);
        }
    });

    it("keeps the idle peek toggle reachable when the idea modal is open, reads 'Show modal' while peeking, and hides it during onboarding", () => {
        const source = parseAppSource();
        const { topTier, runTier } = findHeaderAndTiers(source);

        const nonTopLabels = collectLabels(source, topTier);
        expect(nonTopLabels.has("Peek canvas")).toBe(true);
        expect(nonTopLabels.has("Show modal")).toBe(true);
        expect(nonTopLabels.has("View flow")).toBe(true);

        const vars = collectVarInitializers(source);
        const { railVars, rawActionsVars } = collectRawRailBindings(source);
        const peekHelperIds = findHelperIdentifiersReferencing(source, "togglePeek");
        const showModalHelperIds = findHelperIdentifiersMatching(source, (node) =>
            collectLabels(node).has("Show modal"),
        );

        const peekButtons: ts.JsxElement[] = [];
        visitOutside(source, topTier, (node) => {
            if (!ts.isJsxElement(node) || node.openingElement.tagName.getText() !== "button") return;
            const usesTogglePeek =
                containsIdentifier(node, "togglePeek") ||
                [...peekHelperIds].some((id) => containsIdentifier(node, id));
            const hasPeekLabels =
                collectLabels(node).has("Show modal") ||
                [...showModalHelperIds].some((id) => containsIdentifier(node, id));
            if (usesTogglePeek || hasPeekLabels) {
                peekButtons.push(node);
            }
        });
        expect(peekButtons.length).toBeGreaterThanOrEqual(1);

        // At least one peek toggle is reachable when idle (featureId null, not moving, idea modal open)
        // and still hidden during onboarding.
        const runStateRequiredTargets = new Set(["featureId", "moving", "flowGraph"]);
        const isIdleReachableAndOnboardingHidden = (btn: ts.JsxElement): boolean => {
            let cur: ts.Node = btn;
            let hidesDuringOnboarding = false;
            let blockedInIdle = false;

            while (cur && cur !== runTier && cur !== source) {
                const parent = cur.parent;
                if (!parent) break;

                if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && parent.right === cur) {
                    if (exprHidesDuringOnboarding(parent.left, vars)) {
                        hidesDuringOnboarding = true;
                    }
                    if (
                        exprRequiresPositiveIdentifier(parent.left, runStateRequiredTargets, vars) ||
                        exprGatesOnRawRailViewFlow(parent.left, railVars, rawActionsVars, vars)
                    ) {
                        blockedInIdle = true;
                    }
                } else if (ts.isConditionalExpression(parent) && parent.whenTrue === cur) {
                    if (exprHidesDuringOnboarding(parent.condition, vars)) {
                        hidesDuringOnboarding = true;
                    }
                    if (
                        exprRequiresPositiveIdentifier(parent.condition, runStateRequiredTargets, vars) ||
                        exprGatesOnRawRailViewFlow(parent.condition, railVars, rawActionsVars, vars)
                    ) {
                        blockedInIdle = true;
                    }
                } else if (
                    ts.isCallExpression(parent) &&
                    ts.isPropertyAccessExpression(parent.expression) &&
                    parent.expression.name.text === "map" &&
                    isRawActionsExpression(parent.expression.expression, railVars, rawActionsVars)
                ) {
                    blockedInIdle = true;
                }
                cur = parent;
            }

            // Also handle a helper function called exclusively from a raw rail.actions.map(...)
            if (cur !== runTier) {
                let enclosingFn: ts.Node | undefined = btn.parent;
                while (enclosingFn && !ts.isFunctionDeclaration(enclosingFn) && !ts.isVariableDeclaration(enclosingFn)) {
                    enclosingFn = enclosingFn.parent;
                }
                const fnName =
                    enclosingFn &&
                    ((ts.isFunctionDeclaration(enclosingFn) && enclosingFn.name?.text) ||
                        (ts.isVariableDeclaration(enclosingFn) && ts.isIdentifier(enclosingFn.name) && enclosingFn.name.text));
                if (fnName) {
                    let hasUnblockedCallSite = false;
                    visit(runTier, (node) => {
                        if (!ts.isIdentifier(node) || node.text !== fnName) return;
                        let prevP: ts.Node = node;
                        let p: ts.Node | undefined = node.parent;
                        let callBlocked = false;
                        while (p && p !== runTier) {
                            if (
                                ts.isCallExpression(p) &&
                                ts.isPropertyAccessExpression(p.expression) &&
                                p.expression.name.text === "map" &&
                                isRawActionsExpression(p.expression.expression, railVars, rawActionsVars)
                            ) {
                                callBlocked = true;
                            } else if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && p.right === prevP) {
                                if (exprHidesDuringOnboarding(p.left, vars)) hidesDuringOnboarding = true;
                                if (exprRequiresPositiveIdentifier(p.left, runStateRequiredTargets, vars) || exprGatesOnRawRailViewFlow(p.left, railVars, rawActionsVars, vars)) callBlocked = true;
                            } else if (ts.isConditionalExpression(p) && p.whenTrue === prevP) {
                                if (exprHidesDuringOnboarding(p.condition, vars)) hidesDuringOnboarding = true;
                                if (exprRequiresPositiveIdentifier(p.condition, runStateRequiredTargets, vars) || exprGatesOnRawRailViewFlow(p.condition, railVars, rawActionsVars, vars)) callBlocked = true;
                            }
                            prevP = p;
                            p = p.parent;
                        }
                        if (!callBlocked) hasUnblockedCallSite = true;
                    });
                    if (!hasUnblockedCallSite) blockedInIdle = true;
                }
            }

            return hidesDuringOnboarding && !blockedInIdle;
        };

        expect(peekButtons.some(isIdleReachableAndOnboardingHidden)).toBe(true);

        // Verify that peeking switches the toggle label to "Show modal".
        let switchesToShowModalOnPeeking = false;
        visitOutside(source, topTier, (node) => {
            if (!ts.isConditionalExpression(node)) return;
            if (
                containsIdentifier(node.condition, "peeking") &&
                !ts.isPrefixUnaryExpression(node.condition) &&
                collectLabels(node.whenTrue).has("Show modal")
            ) {
                switchesToShowModalOnPeeking = true;
            }
        });
        expect(switchesToShowModalOnPeeking).toBe(true);
    });
});
