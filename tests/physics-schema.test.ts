/**
 * Compares the built physics schema with the structural catalogue and both MCP phrase files.
 * Each builder must preserve endpoint constraints and own its parameter metadata and MCP translations.
 */
import { GraphAtt, GraphLink, checkMetadata, grammarFor } from "@cyanmycelium/graph-core/graph";
import { expect, test } from "vitest";
import english from "../src/model/grammars/default/en.json" with { type: "json" };
import french from "../src/model/grammars/default/fr.json" with { type: "json" };
import { compileModel, createPhysicsSchema, type ILinkOptions } from "../src/model/index.js";
import catalogue from "../src/model/physics.schema.json" with { type: "json" };

test("the JSON catalogue defines every native type, endpoint, lifetime and field in order", () => {
    const schema = createPhysicsSchema().snapshot();
    const ids: string[] = [];
    for (const item of catalogue.declarations) {
        const type = schema.definition(item.id)!;
        ids.push(item.id);
        if (type instanceof GraphLink) {
            const limits: ILinkOptions = item;
            expect(item.kind).toBe("LINK");
            expect([type.ini.id, type.fin.id]).toEqual([item.ini, item.fin]);
            expect(schema.isTransient(type)).toBe(item.transient ?? false);
            for (const key of ["minOut", "maxOut", "minIn", "maxIn"] as const) expect(type[key]).toBe(limits[key]);
        } else {
            expect(item.kind).toBe("CLASS");
            expect(schema.isAbstract(type)).toBe(item.abstract ?? false);
            expect(type.extends?.[0]?.id).toBe(item.extends);
        }
        const fields: readonly {
            name: string; enum?: string[]; validate?: string; extensions?: unknown;
        }[] = item.atts ?? [];
        for (const { name, enum: choices, validate: rule, extensions, ...data } of fields) {
            const id = item.id + "." + name;
            ids.push(id);
            const att = schema.definition(id);
            if (!(att instanceof GraphAtt)) throw new Error(id);
            expect(att.owner).toBe(type);
            const { validate, ...options } = schema.options(att);
            expect(options).toEqual(data);
            expect(att.metadata?.extensions).toEqual(extensions);
            expect(!!validate).toBe(!!rule || !!choices);
            if (choices) {
                for (const option of choices) expect(validate!(option)).toBe(true);
                expect(validate!("unknown")).toBe(false);
            }
        }
    }
    expect(schema.definitions().map(type => type.id)).toEqual(ids);
});

test("the two MCP phrase files cover exactly the catalogue with no inline wording", () => {
    const keys: string[] = [];
    for (const item of catalogue.declarations) {
        for (const entry of [item, ...(item.atts ?? [])]) {
            expect(entry).not.toHaveProperty("grammar");
            expect(entry).not.toHaveProperty("grammars");
            const id = "id" in entry ? entry.id : item.id + "." + entry.name;
            keys.push(id + ".description", id + ".instructions");
        }
    }
    expect(keys).toHaveLength(2 * (18 + 26 + 77));
    keys.sort();
    for (const file of [english, french]) {
        expect(Object.keys(file)).toEqual(["phrases"]);
        expect(Object.keys(file.phrases).sort()).toEqual(keys);
        for (const [key, value] of Object.entries(file.phrases)) expect(value.trim(), key).toBeTruthy();
    }
});

test("the compiled catalogue exposes complete French and English MCP guidance for every CLASS, LINK and ATT", () => {
    const schema = createPhysicsSchema();
    const doc = { id: "catalogue", revision: 0, nodes: [], links: [] };
    const model = compileModel(schema, doc).instantiate();
    const en: Readonly<Record<string, string>> = english.phrases;
    const fr: Readonly<Record<string, string>> = french.phrases;
    for (const { id } of schema.definitions()) {
        const translations = {
            en: { description: en[id + ".description"], instructions: en[id + ".instructions"] },
            fr: { description: fr[id + ".description"], instructions: fr[id + ".instructions"] },
        };
        const metadata = model.definition(id)!.metadata!;
        expect(checkMetadata(metadata), id).toEqual([]);
        expect(metadata.grammar, id).toEqual(translations.en);
        expect(metadata.grammars?.fr, id).toEqual(translations.fr);
        for (const locale of ["fr", "en"] as const) {
            const grammar = grammarFor(metadata, locale)!;
            expect(grammar, id).toEqual(translations[locale]);
            expect(Object.isFrozen(grammar), id).toBe(true);
        }
        expect(translations.fr.description, id).not.toBe(translations.en.description);
        expect(translations.fr.instructions, id).not.toBe(translations.en.instructions);
        expect(grammarFor(metadata, "fr-CA"), id).toEqual(translations.fr);
        expect(grammarFor(metadata, "en-GB"), id).toEqual(translations.en);
        expect(grammarFor(metadata), id).toEqual(translations.en);
        expect(grammarFor(metadata, "es"), id).toEqual(translations.en);
    }
    expect(model.toDocument()).toEqual(doc);
});

test("editing a translation leaves the JSON, other builders and compiled definitions unchanged", () => {
    const schema = createPhysicsSchema();
    const compiled = compileModel(schema, { id: "catalogue", revision: 0, nodes: [], links: [] });
    for (const id of ["physics.RigidBody", "physics.contact", "physics.contact.pressure"]) {
        const metadata = schema.definition(id)!.metadata!;
        const original = { en: metadata.grammar!.instructions, fr: metadata.grammars!.fr.instructions };
        metadata.grammar!.instructions = "Local edit";
        metadata.grammars!.fr.instructions = "Modification locale";
        const fresh = createPhysicsSchema().definition(id)!.metadata!;
        const saved = compiled.instantiate().definition(id)!.metadata!;
        for (const locale of ["fr", "en"] as const) {
            expect(grammarFor(fresh, locale)!.instructions).toBe(original[locale]);
            expect(grammarFor(saved, locale)!.instructions).toBe(original[locale]);
        }
    }
});

test("named validators preserve the physical constraints on native attributes", () => {
    const schema = createPhysicsSchema();
    const check = (id: string, accepted: unknown, rejected: unknown) => {
        const att = schema.definition("physics." + id);
        if (!(att instanceof GraphAtt)) throw new Error(id);
        const { validate } = schema.options(att);
        expect(validate!(accepted)).toBe(true);
        expect(validate!(rejected)).toBe(false);
    };
    check("Field.quantityKind", "Speed", " ");
    check("RigidBody.mass", 1, 0);
    check("contact.normalForce", 0, -1);
    check("GranularMedium.initialPorosity", 0.97, 1);
    check("RigidBody.velocity", [0, 0, 0], [1, 2, NaN]);
    check("RigidBody.inertiaBody", [1, 0, 0, 0, 1, 0, 0, 0, 1], [1, 1, 1]);
    check("contact.normal", [0, 0, 1], [0, 0, 2]);
});

test("editing one schema's parameter units leaves the catalogue and other builders intact", () => {
    const units = () => createPhysicsSchema().definition("physics.Transfer.parameters")!
        .metadata!.extensions!["physics.parameterUnits"] as { contactPenalty: { stiffness: string } };
    units().contactPenalty.stiffness = "custom";
    expect(units().contactPenalty.stiffness).toBe("N/m");
});
