import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { BRAND_CLASS, CONTROLS_CLASS, HEADER_CLASS, STATUS_CLASS } from "./header-layout.ts";

function classTokens(classes: string): string[] {
    expect(typeof classes).toBe("string");
    return classes.trim().split(/\s+/);
}

function usesClass(element: ts.JsxOpeningLikeElement, name: string): boolean {
    return element.attributes.properties.some((attribute) => {
        if (!ts.isJsxAttribute(attribute) || attribute.name.getText() !== "className") {
            return false;
        }

        const value = attribute.initializer;
        return value !== undefined && ts.isJsxExpression(value) && value.expression?.getText() === name;
    });
}

function visit(node: ts.Node, inspect: (node: ts.Node) => void): void {
    inspect(node);
    node.forEachChild((child) => visit(child, inspect));
}

function groupOpenings(node: ts.Node): ts.JsxOpeningLikeElement[] {
    if (ts.isJsxElement(node)) return [node.openingElement];
    if (ts.isJsxSelfClosingElement(node)) return [node];
    return node.getChildren().flatMap(groupOpenings);
}

describe("header layout", () => {
    it("spans the window and allows the header groups to wrap from the left", () => {
        const classes = classTokens(HEADER_CLASS);
        expect(classes).toEqual(expect.arrayContaining(["w-full", "flex", "flex-wrap"]));
        for (const centeredLayoutClass of ["max-w-6xl", "mx-auto", "justify-center"]) {
            expect(classes).not.toContain(centeredLayoutClass);
        }
    });

    it("keeps the brand together as the available space changes", () => {
        expect(classTokens(BRAND_CLASS)).toEqual(expect.arrayContaining(["shrink-0", "whitespace-nowrap"]));
    });

    it("pushes the controls to the right while allowing them to wrap", () => {
        expect(classTokens(CONTROLS_CLASS)).toEqual(expect.arrayContaining(["ml-auto", "flex-wrap"]));
    });

    it("keeps the brand first and outside the status and controls conditions", () => {
        expect(typeof STATUS_CLASS).toBe("string");
        // Parse JSX in the Node test environment without rendering the app.
        const source = ts.createSourceFile(
            "App.tsx",
            readFileSync(new URL("./App.tsx", import.meta.url), "utf8"),
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TSX,
        );
        const headers: ts.JsxElement[] = [];
        visit(source, (node) => {
            if (
                ts.isJsxElement(node)
                && node.openingElement.tagName.getText() === "header"
                && usesClass(node.openingElement, "HEADER_CLASS")
            ) {
                headers.push(node);
            }
        });

        expect(headers).toHaveLength(1);
        const children = headers[0]!.children.filter((child) =>
            ts.isJsxText(child)
                ? child.text.trim() !== ""
                : !ts.isJsxExpression(child) || child.expression !== undefined,
        );
        const [brand, ...remainingChildren] = children;
        if (!brand || !ts.isJsxElement(brand)) {
            throw new Error("Expected the brand to be the first, unconditional header group");
        }
        expect(usesClass(brand.openingElement, "BRAND_CLASS")).toBe(true);

        const laterGroups = remainingChildren.flatMap(groupOpenings);
        const statusIndex = laterGroups.findIndex((element) => usesClass(element, "STATUS_CLASS"));
        const controlsIndex = laterGroups.findIndex((element) => usesClass(element, "CONTROLS_CLASS"));
        expect(statusIndex).toBeGreaterThanOrEqual(0);
        expect(controlsIndex).toBeGreaterThan(statusIndex);

        const brandContent: string[] = [];
        visit(brand, (node) => {
            if (
                (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
                && node.tagName.getText() === "svg"
            ) {
                brandContent.push("logo");
            }
            if ((ts.isJsxText(node) || ts.isStringLiteral(node)) && node.text.trim() === "Arbiter") {
                brandContent.push("name");
            }
        });
        expect(brandContent).toEqual(["logo", "name"]);
    });
});
