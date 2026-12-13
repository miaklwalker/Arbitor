import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

function collect<T extends ts.Node>(
    root: ts.Node,
    matches: (node: ts.Node) => node is T,
): T[] {
    const results: T[] = [];
    function visit(node: ts.Node) {
        if (matches(node)) results.push(node);
        node.forEachChild(visit);
    }
    visit(root);
    return results;
}

function includesLabel(root: ts.Node, label: string): boolean {
    return collect(root, (node): node is ts.JsxText | ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
        ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node),
    ).some((node) => node.text.trim() === label);
}

function usesLayoutClass(element: ts.JsxElement, name: string): boolean {
    const attr = element.openingElement.attributes.properties.find(
        (property): property is ts.JsxAttribute =>
            ts.isJsxAttribute(property) && property.name.getText() === "className",
    );
    return attr !== undefined && collect(attr, ts.isIdentifier).some((node) => node.text === name);
}

function appSource(): ts.SourceFile {
    return ts.createSourceFile(
        "App.tsx",
        readFileSync(new URL("./App.tsx", import.meta.url), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
    );
}

function isEffortButton(element: ts.JsxElement): boolean {
    return element.openingElement.tagName.getText() === "button" && includesLabel(element, "Canvas Effort");
}

describe("Canvas Effort header entry", () => {
    it("places one Canvas Effort button alongside the existing Flow controls in the top tier", () => {
        // Use the same header layout markers as header-layout.test.ts.
        const app = appSource();
        const topTier = collect(app, ts.isJsxElement).find((el) => usesLayoutClass(el, "TOP_TIER_CLASS"));
        expect(topTier).toBeDefined();

        const [flowZone] = collect(topTier!, ts.isJsxElement).filter(
            (el) => usesLayoutClass(el, "ZONE_CLASS") && includesLabel(el, "Flow"),
        );
        expect(flowZone).toBeDefined();
        expect(includesLabel(flowZone!, "Edit flow")).toBe(true);
        expect(includesLabel(flowZone!, "＋ Create a flow")).toBe(true);

        const [toggle, ...duplicates] = collect(topTier!, ts.isJsxElement).filter(isEffortButton);
        expect(toggle).toBeDefined();
        expect(duplicates).toHaveLength(0);
        expect(collect(flowZone!, ts.isJsxElement)).toContain(toggle);
    });

    it("ties the toggle's pressed state or active styling to the workspace visibility condition", () => {
        const app = appSource();
        const toggle = collect(app, ts.isJsxElement).find(isEffortButton);
        expect(toggle).toBeDefined();
        const presentation = toggle!.openingElement.attributes.properties.flatMap((attr) => {
            if (!ts.isJsxAttribute(attr) || !["aria-pressed", "className"].includes(attr.name.getText()) ||
                !attr.initializer || !ts.isJsxExpression(attr.initializer) || !attr.initializer.expression) return [];
            return [attr.initializer.expression];
        });
        const workspace = collect(app, (node): node is ts.JsxOpeningLikeElement =>
            ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node),
        ).find((node) => node.tagName.getText() === "CanvasEffortView");
        expect(workspace).toBeDefined();

        const guards: ts.Expression[] = [];
        for (let node: ts.Node | undefined = workspace; node; node = node.parent) {
            if (ts.isConditionalExpression(node)) guards.push(node.condition);
            if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
                guards.push(node.left);
            }
            if (ts.isIfStatement(node)) guards.push(node.expression);
        }
        expect(guards.length).toBeGreaterThan(0);
        const containsGuard = presentation.some((expression) =>
            collect(expression, (node): node is ts.Node => true).some((part) =>
                guards.some((guard) => part.getText() === guard.getText())),
        );
        expect(containsGuard).toBe(true);
    });
});
