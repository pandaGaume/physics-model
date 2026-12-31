/**
 * A client may expose a compiled design through the public graph API alone.
 * The adapter must keep implicit fields and contact endpoints in the same view.
 */
import { expect, expectTypeOf, test, vi } from "vitest";
import { GraphNode } from "@cyanmycelium/graph-core/graph";
import {
    compileModel, createPhysicsSchema, type ICompiledModel, type IModelClasses, type IPhysicsModel,
} from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { modelClasses as droneClasses, with_physics_Field } from "./classical/drone/model.generated.js";
import { snowCompactionDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";
import { modelClasses as bellClasses } from "./quantum/bell/model.generated.js";

// Delegate only the public operations. A real client need not preserve private
// properties, prototype identity or any module-local registry of compiled graphs.
function adapt(compiled: ICompiledModel): ICompiledModel {
    return Object.freeze({
        id: compiled.id, revision: compiled.revision,
        instantiate(classes?: IModelClasses): IPhysicsModel {
            const graph = compiled.instantiate(classes);
            return Object.freeze({
                id: graph.id, revision: graph.revision,
                definition: graph.definition.bind(graph), resolve: graph.resolve.bind(graph),
                definitionId: graph.definitionId.bind(graph), isA: graph.isA.bind(graph),
                instances: graph.instances.bind(graph), ends: graph.ends.bind(graph),
                outgoing: graph.outgoing.bind(graph), incoming: graph.incoming.bind(graph),
                getProperty: graph.getProperty.bind(graph), propertyId: graph.propertyId.bind(graph),
                resource: graph.resource.bind(graph), toDocument: graph.toDocument.bind(graph),
                clone: graph.clone.bind(graph), withSessionLinks: graph.withSessionLinks.bind(graph),
            });
        },
    });
}

function landing(bell: boolean) {
    const doc = snowCompactionDocument();
    if (bell) {
        const circuit = createBellDocument();
        doc.nodes.push(...circuit.nodes);
        doc.links.push(...circuit.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    }
    const compiled = compileModel(bell ? createBellSchema() : createPhysicsSchema(), doc);
    const classes = bell ? bellClasses : droneClasses;
    return { compiled, classes };
}

test("native drone and Bell constructors preserve the model IDs after instanceof", () => {
    const drone = landing(false).compiled.instantiate(droneClasses);
    const body = drone.resolve("Corps01");
    if (!(body instanceof droneClasses.nodes["physics.RigidBody"])) throw new Error("Missing drone body");
    expectTypeOf(body.id).toEqualTypeOf<string>();
    expectTypeOf(body.class.id).toEqualTypeOf<"physics.RigidBody">();
    expect(body.id).toBe("Corps01");

    const graph = landing(true).compiled.instantiate(bellClasses);
    const factor = graph.outgoing("QubitA", "quantum.factor")[0];
    if (!(factor instanceof bellClasses.links["quantum.factor"])) throw new Error("Missing Bell factor");
    expectTypeOf(factor.id).toEqualTypeOf<string>();
    expectTypeOf(factor.class.id).toEqualTypeOf<"quantum.factor">();
    expectTypeOf(factor.oini.id).toEqualTypeOf<string>();
    expectTypeOf(factor.ofin.id).toEqualTypeOf<string>();
    expectTypeOf(factor.ofin.class.id).toEqualTypeOf<"quantum.QuantumState">();
    expect(factor.ofin).toBe(graph.resolve("EtatInitial"));
});

test.each([false, true])("a delegated graph binds the same snow contact as the direct client (Bell = %s)", bell => {
    const { compiled, classes } = landing(bell);
    const direct = createSimulation(compiled, "Systeme01", { classes });
    const views: IReadonlyPhysicalSnapshot[] = [];
    const delegated = createSimulation(adapt(compiled), "Systeme01", {
        classes, laws: [{ id: "observe", evaluate(view) { views.push(view); return {}; } }],
    });
    for (const duration of [0.09, 0.02, 0.09]) {
        const actual = delegated.step(duration);
        expect(actual.report.diagnostics).toEqual([]);
        expect(actual).toEqual(direct.step(duration));
    }
    delegated.dispose();
    direct.dispose();

    const first = views[0], last = views.at(-1)!;
    const id = first.fieldId("Neige01", "settlement")!;
    expect(first.sampleField(id)).toBe(0);
    expect(last.sampleField(id)).toBeGreaterThan(0);
    expect(first.contacts).toHaveLength(0);
    expect(last.contacts).toHaveLength(1);
    for (const view of [last, first]) {
        const field = view.resolve(id)!;
        expect(field).toBeInstanceOf(classes.nodes["physics.Field"]);
        expect(view.getProperty(id, "physics.Field.value")).toBe(view.sampleField(id));
        const binding = view.outgoing("Neige01", "physics.representationField").find(link => link.ofin === field)!;
        expect(binding).toBeInstanceOf(classes.links["physics.representationField"]);
        expect(view.getProperty(binding.id, "physics.representationField.role")).toBe("settlement");
        expect(view.incoming(id, "physics.representationField")[0]).toBe(binding);
        const domain = view.outgoing(id, "physics.fieldOn")[0];
        expect(domain.oini).toBe(field);
        expect(domain.ofin).toBe(view.resolve("VolumeNeige"));
        if (bell) for (const [index, qubit] of ["QubitA", "QubitB"].entries()) {
            const factor = view.outgoing(qubit, "quantum.factor")[0];
            expect(factor).toBeInstanceOf(bellClasses.links["quantum.factor"]);
            expect(factor.ofin).toBe(view.resolve("EtatInitial"));
            expect(view.getProperty(factor.id, "quantum.factor.index")).toBe(index);
        }
    }
    const contact = last.contacts[0];
    const role = last.outgoing(contact.id, "physics.contactField")[0];
    expect(role).toBeInstanceOf(classes.links["physics.contactField"]);
    expect(role.oini).toBe(last.resolve(contact.id));
    expect(role.ofin).toBe(last.resolve(id));
    expect(last.incoming(id, "physics.contactField")[0]).toBe(role);
    expect(last.getProperty(role.id, "physics.contactField.role")).toBe("settlement");
    expect(first.resolve(role.id)).toBeUndefined();
});

test.each([false, true])("a recomposed client registry must cover the first touchdown before flight (Bell = %s)", bell => {
    const { compiled: model, classes } = landing(bell);
    const links: Record<string, IModelClasses["links"][string]> = { ...classes.links };
    delete links["physics.contact"];
    const rejected = expect.objectContaining({ code: "INVALID_CONSTRUCTOR", subjectId: "physics.contact" });
    expect(() => createSimulation(model, "Systeme01", { classes: { ...classes, links } })).toThrow(rejected);
    links["physics.contact"] = links["physics.transferOnContact"];
    expect(() => createSimulation(model, "Systeme01", { classes: { ...classes, links } })).toThrow(rejected);
    const sim = createSimulation(model, "Systeme01", { classes });
    expect(sim.step(0.11).snapshot.contacts).toHaveLength(1);
    sim.dispose();
});

test("a delegated session constructs each explicit and implicit field once during preparation", () => {
    const fields: GraphNode[] = [];
    class CountedField extends GraphNode {
        constructor(...args: ConstructorParameters<typeof GraphNode>) {
            super(...args);
            fields.push(this);
        }
    }
    const compiled = compileModel(createPhysicsSchema(), snowCompactionDocument());
    const session = createSimulation(adapt(compiled), "Systeme01", {
        classes: {
            ...droneClasses, nodes: { ...droneClasses.nodes, "physics.Field": with_physics_Field(CountedField) },
        },
    });
    // The design supplies gravity. The session adds two temperatures and settlement.
    expect(fields).toHaveLength(4);
    expect(fields.map(item => item.id).sort()).toEqual(session.read().fields.map(field => field.id).sort());
    session.dispose();
});

test("a separately loaded engine binds implicit fields and preserves compiler diagnostic codes", async () => {
    const compiled = compileModel(createPhysicsSchema(), snowCompactionDocument());
    const control = createSimulation(compiled, "Systeme01", { classes: droneClasses });
    vi.resetModules();
    const engine = await import("@cyanmycelium/physics-model/classical");
    expect(engine.createSimulation).not.toBe(createSimulation);
    let invalid = false;
    let last: IReadonlyPhysicalSnapshot | undefined;
    const client = engine.createSimulation(compiled, "Systeme01", { classes: droneClasses, laws: [{
        id: "reader", evaluate(view) {
            last = view;
            return invalid ? { sessionLinks: [{ id: "bad", definition: "app.unknown", ini: "Corps01", fin: "Surface01" }] } : {};
        },
    }] });
    for (const duration of [0.09, 0.02]) {
        const actual = client.step(duration);
        expect(actual.report.diagnostics).toEqual([]);
        expect(actual).toEqual(control.step(duration));
        const id = last!.fieldId("Neige01", "settlement")!;
        expect(last!.resolve(id)).toBeInstanceOf(droneClasses.nodes["physics.Field"]);
    }
    const before = client.read();
    expect(before.contacts).toHaveLength(1);
    invalid = true;
    expect(client.step(0.002).report.diagnostics[0]).toMatchObject({ code: "INVALID_DEFINITION", subjectId: "bad" });
    expect(client.read()).toBe(before);
    client.dispose();
    control.dispose();
});

test("an adapter that cannot prepare a session fails before any step", () => {
    const source = adapt(compileModel(createPhysicsSchema(), snowCompactionDocument()));
    const adapter: ICompiledModel = {
        ...source, instantiate() {
            const graph: IPhysicsModel = { ...source.instantiate(), clone: () => graph };
            return graph;
        },
    };
    expect(() => createSimulation(adapter, "Systeme01")).toThrow(expect.objectContaining({ code: "UNSUPPORTED_SESSION_MODEL" }));
});
