import type { z } from "zod";

// OpenAI's strict structured output wants every object closed (`additionalProperties: false`)
// with every property required, and accepts `anyOf` but not `oneOf`. @tanstack/ai's converter
// only does this for objects reached through plain properties, so an object inside a union or a
// nullable object was sent loose and the request failed with a 400.
//
// strictOutputSchema converts the whole tree: optional properties become required but nullable,
// and `restore` turns those widened nulls back into missing keys so the zod schema still parses.

type Json = Record<string, unknown>;

export interface StrictOutputSchema {
    json: Json;
    restore(data: unknown): unknown;
}

export function strictOutputSchema(schema: z.ZodType): StrictOutputSchema {
    const original = toJsonSchema(schema);
    const defs = { ...(original.$defs as Json | undefined), ...(original.definitions as Json | undefined) };
    return {
        json: strictify(structuredClone(original)),
        restore: (data) => restore(data, original, defs),
    };
}

function toJsonSchema(schema: z.ZodType): Json {
    const standard = (schema as unknown as { "~standard": { jsonSchema: { input(o: { target: string }): Json } } })["~standard"];
    const { $schema: _drop, ...json } = standard.jsonSchema.input({ target: "draft-07" });
    return json;
}

const asArray = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

function allowsNull(node: Json): boolean {
    return [node.type].flat().includes("null") || asArray(node.anyOf).some((v) => v.type === "null") || asArray(node.oneOf).some((v) => v.type === "null");
}

function strictify(node: Json): Json {
    for (const pool of ["$defs", "definitions"] as const) {
        const defs = node[pool] as Record<string, Json> | undefined;
        if (defs) for (const [name, def] of Object.entries(defs)) defs[name] = strictify(def);
    }
    if (Array.isArray(node.allOf) && node.allOf.length === 1) {
        const { allOf, ...rest } = node;
        node = { ...rest, ...(allOf[0] as Json) };
    }
    if (Array.isArray(node.oneOf)) {
        const { oneOf, ...rest } = node;
        node = { ...rest, anyOf: oneOf };
    }
    if (Array.isArray(node.anyOf)) node.anyOf = asArray(node.anyOf).map(strictify);
    if (node.items && typeof node.items === "object") {
        node.items = Array.isArray(node.items) ? asArray(node.items).map(strictify) : strictify(node.items as Json);
    }
    if (node.properties && typeof node.properties === "object") {
        const required = new Set(asArray(node.required) as unknown as string[]);
        const properties: Record<string, Json> = {};
        for (const [key, value] of Object.entries(node.properties as Record<string, Json>)) {
            const prop = strictify(value);
            properties[key] = required.has(key) || allowsNull(prop) ? prop : { anyOf: [prop, { type: "null" }] };
        }
        node.properties = properties;
        node.required = Object.keys(properties);
        node.additionalProperties = false;
        if (!node.type) node.type = "object";
    }
    return node;
}

function resolve(node: Json, defs: Json): Json {
    const ref = typeof node.$ref === "string" ? node.$ref : undefined;
    if (ref) return resolve((defs[ref.replace(/^#\/(\$defs|definitions)\//, "")] as Json | undefined) ?? {}, defs);
    if (Array.isArray(node.allOf) && node.allOf.length === 1) {
        const { allOf, ...rest } = node;
        return resolve({ ...rest, ...(allOf[0] as Json) }, defs);
    }
    return node;
}

// The union variant data belongs to: the first whose `const` properties (a discriminator like
// `kind`) all match, and whose type fits.
function pickVariant(data: unknown, variants: Json[], defs: Json): Json | undefined {
    return variants.map((v) => resolve(v, defs)).find((v) => {
        if (data === null) return v.type === "null";
        if (Array.isArray(data)) return [v.type].flat().includes("array");
        if (typeof data !== "object") return v.type !== "null" && v.type !== "object" && v.type !== "array";
        if (!v.properties) return false;
        return Object.entries(v.properties as Record<string, Json>).every(([key, p]) => !("const" in p) || (data as Json)[key] === p.const);
    });
}

function restore(data: unknown, schema: Json, defs: Json): unknown {
    const node = resolve(schema, defs);
    const variants = [...asArray(node.anyOf), ...asArray(node.oneOf)];
    if (variants.length > 0) {
        const variant = pickVariant(data, variants, defs);
        return variant ? restore(data, variant, defs) : data;
    }
    if (Array.isArray(data)) {
        const items = node.items;
        if (!items || typeof items !== "object") return data;
        return data.map((item, i) => restore(item, Array.isArray(items) ? ((items[i] as Json | undefined) ?? {}) : (items as Json), defs));
    }
    if (data && typeof data === "object" && node.properties) {
        const required = new Set(asArray(node.required) as unknown as string[]);
        const out: Json = {};
        for (const [key, value] of Object.entries(data as Json)) {
            const prop = (node.properties as Record<string, Json>)[key];
            if (!prop) { out[key] = value; continue; }
            if (value === null && !required.has(key) && !allowsNull(resolve(prop, defs))) continue;
            out[key] = restore(value, prop, defs);
        }
        return out;
    }
    return data;
}
