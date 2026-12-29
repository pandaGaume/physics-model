/**
 * Compiles generated TypeScript under strict settings to verify field and endpoint types.
 * Declaration order must leave inherited names and qualified homonyms unchanged.
 */
import ts from "typescript";
import { expect, test } from "vitest";
import { createPhysicsSchema, generateTypescript, PhysicsSchema, TypescriptClassBuilder } from "../src/model/index.js";

// Type-check the generated interfaces and their consumer together without writing a module to disk.
function typecheck(source: string): void {
    const file = "generated.ts";
    const options: ts.CompilerOptions = {
        strict: true, noEmit: true, types: [], lib: ["lib.es2022.d.ts"], target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true,
        baseUrl: ts.sys.getCurrentDirectory(),
        paths: { "@cyanmycelium/graph-core/graph": ["../graph-core/node/dist/graph.d.ts"] },
    };
    const host = ts.createCompilerHost(options);
    const read = host.getSourceFile;
    host.getSourceFile = (name, ...args) => name === file
        ? ts.createSourceFile(file, source, ts.ScriptTarget.ES2022)
        : read(name, ...args);
    const program = ts.createProgram([file], options, host);
    const issues = ts.getPreEmitDiagnostics(program);
    expect(issues.map(issue => ts.flattenDiagnosticMessageText(issue.messageText, "\n"))).toEqual([]);
}

test("native constructors narrow the instance, its inherited fields and LINK endpoints in strict TypeScript", () => {
    const schema = createPhysicsSchema();
    const source = new TypescriptClassBuilder(schema).build();
    typecheck(source + `
        class Sensor extends GraphNode { report() { return this.id; } }
        const Body = with_physics_RigidBody(Sensor);
        declare const item: unknown;
        // @ts-expect-error Only the compiled graph binds the required ATT.
        new Body();
        // @ts-expect-error Passing arbitrary constructor arguments cannot create a bound LINK.
        new modelClasses.links["physics.contact"](undefined, undefined, { id: "physics.contact" });
        if (item instanceof Body) {
            const mass: number = item.mass;
            const label: string | undefined = item.label;
            const id = item.report();
            // @ts-expect-error A native number has no wrapper.
            item.mass.value;
            // @ts-expect-error Compiled design fields are immutable.
            item.mass = 3;
            // @ts-expect-error A node alone cannot be cloned with its graph identity.
            item.clone();
        }
        if (item instanceof modelClasses.links["physics.contact"]) {
            const pressure: number | undefined = item.pressure;
            const mass: number = item.oini.mass;
            // @ts-expect-error Cloning a LINK requires the complete graph.
            item.clone();
        }
        // @ts-expect-error A node requires a GraphNode base.
        with_physics_RigidBody(class {});
        // @ts-expect-error A LINK requires a GraphOLink base.
        with_physics_contact(GraphNode);
    `);
});

test("class modules are deterministic across declaration order and equivalent inherited contracts", () => {
    function source(reverse: boolean) {
        const schema = new PhysicsSchema();
        for (const id of reverse ? ["B", "A"] : ["A", "B"]) schema.define(id);
        const a = schema.link("factor", "A", "B");
        const b = schema.link("audit", "A", "B");
        schema.link("both", "A", "B").extends = reverse ? [b, a] : [a, b];
        schema.attribute("factor", "index", { kind: "number", required: true });
        schema.attribute("audit", "index", { kind: "string", required: true });
        return new TypescriptClassBuilder(schema).build();
    }
    expect(source(true)).toBe(source(false));
    typecheck(source(true) + `
        declare const edge: unknown;
        if (edge instanceof modelClasses.links.both) {
            const index: number = edge["factor:index"];
            const audit: string = edge["audit:index"];
            // @ts-expect-error The schema must distinguish the two declarations.
            edge.index;
        }
    `);
});

test("generate a standalone strict module with inherited attributes and typed LINK and ATT endpoints", () => {
    const schema = createPhysicsSchema();
    schema.link("test.track", "physics.PhysicalState", "physics.RigidBody.mass");
    const declarations = generateTypescript(schema);
    typecheck(declarations + `
        declare const binding: I_physics_transferOnContact;
        const contact: I_physics_contact = binding.ofin;
        const body: I_physics_RigidBody = contact.oini;
        const mass: number = body.mass;
        const label: string | undefined = body.label;
        const pressure: number | undefined = contact.pressure;
        declare const track: I_test_track;
        const owner: I_physics_RigidBody = track.ofin.owner;
        const value: number = track.ofin.value;
        // @ts-expect-error The target is an interface.
        const wrongEnd: I_physics_RigidBody = contact.ofin;
        // @ts-expect-error A concrete instance cannot have an abstract class ID.
        const abstractId: I_physics_PhysicalElement["class"]["id"] = "physics.PhysicalElement";
        // @ts-expect-error An optional field cannot be used as mandatory.
        const optional: number = contact.pressure;
        // @ts-expect-error Design fields are read-only.
        body.mass = 10;
    `);
});

test("qualify both parents across the whole schema without leaking to unrelated attributes or a diamond", () => {
    const schema = new PhysicsSchema();
    schema.define("scope.Source");
    schema.define("scope.Target");
    const link = (name: string) => schema.link(name, "scope.Source", "scope.Target");
    const factor = link("q.factor"), audit = link("app.audit");
    schema.attribute("q.factor", "index", { kind: "integer", required: true });
    schema.attribute("app.audit", "index", { kind: "string" });
    link("other");
    schema.attribute("other", "index", { kind: "boolean", required: true });
    const combined = link("combined");
    combined.extends = [factor, audit];
    const base = schema.define("base");
    schema.attribute("base", "index", { kind: "integer", required: true });
    const left = schema.define("left", base.id), right = schema.define("right", base.id);
    schema.define("leaf").extends = [left, right];

    const source = generateTypescript(schema);
    combined.extends.reverse();
    expect(generateTypescript(schema)).toBe(source);
    typecheck(source + `
        declare const item: I_combined;
        const factor: I_q_factor = item;
        const audit: I_app_audit = item;
        const index: number = factor["q.factor:index"];
        const description: string | undefined = audit["app.audit:index"];
        // @ts-expect-error A shared local name cannot resolve to either base by priority.
        item.index;
        // @ts-expect-error The index declaration keeps its own numeric type.
        const invalid: string = item["q.factor:index"];
        // @ts-expect-error Structurally empty endpoints remain distinct.
        const target: I_scope_Target = item.oini;
        declare const other: I_other;
        const flag: boolean = other.index;
        declare const single: I_leaf;
        const shared: number = single.index;
    `);
});

test("declaration order and dotted IDs do not change or merge generated type names", () => {
    function generate(ids: string[]) {
        const schema = new PhysicsSchema();
        for (const id of ids) schema.define(id);
        return generateTypescript(schema);
    }
    const ids = ["a.b", "a_b", "a-b", "name with spaces", "q.\"entry\""];
    const source = generate(ids);
    expect(generate(ids.reverse())).toBe(source);
    expect(new Set(source.match(/export interface \S+/g)).size).toBe(ids.length);
});

test("stop before generation on indistinguishable homonyms", () => {
    const schema = new PhysicsSchema();
    const a = schema.define("one"), b = schema.define("two");
    schema.attribute("one", "value", { kind: "string" });
    schema.attribute("two", "value", { kind: "string" });
    schema.define("derived").extends = [a, b];
    b.metadata = { name: "one" };
    expect(() => generateTypescript(schema)).toThrow(expect.objectContaining({ code: "INVALID_SCHEMA" }));
});
