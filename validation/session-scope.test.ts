/**
 * Checks graph navigation when a drone session replaces local links or rolls back a step.
 * Local endpoints keep their owners and the untouched Bell qubits keep their identity.
 */
import { expect, test } from "vitest";
import { GraphNode } from "@cyanmycelium/graph-core/graph";
import { compileModel } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

function mixedDesign() {
    const drone = snowLandingDocument(), bell = createBellDocument();
    drone.nodes.push(...bell.nodes);
    drone.links.push(...bell.links);
    return drone;
}

// Every route through a revision must lead to the same endpoints and relation object.
function expectLink(view: IReadonlyPhysicalSnapshot, id: string, ini: string, fin: string) {
    const source = view.resolve(ini)!, target = view.resolve(fin)!;
    const matches = (edge: { id: string }) => edge.id === id;
    const outgoing = view.outgoing(ini).filter(matches);
    expect(outgoing).toHaveLength(1);
    const link = outgoing[0];
    expect(link).toBe(view.resolve(id));
    expect(link.oini).toBe(source);
    expect(link.ofin).toBe(target);
    for (const route of [view.incoming(fin).filter(matches), source.onsc(matches), target.opsc(matches)]) {
        expect(route).toHaveLength(1);
        expect(route[0]).toBe(link);
    }
}

test("refreshing a drone contact for 100 substeps never reconstructs Bell qubits", () => {
    let constructions = 0;
    class Counted extends GraphNode {
        constructor(...args: ConstructorParameters<typeof GraphNode>) {
            super(...args);
            constructions++;
        }
    }
    const compiled = compileModel(createBellSchema(), mixedDesign());
    let first: IReadonlyPhysicalSnapshot | undefined, last: IReadonlyPhysicalSnapshot | undefined;
    const sim = createSimulation(compiled, "Systeme01", {
        classes: { nodes: { "quantum.Qubit": Counted }, links: {} },
        maxStep: 0.002,
        laws: [{ id: "refresh", evaluate(view) {
            first ??= view;
            last = view;
            return { sessionLinks: sampleContact() };
        } }],
    });
    const atBind = constructions;
    expect(atBind).toBe(2);
    const result = sim.step(0.2);
    expect(result.report).toMatchObject({ ok: true, substeps: 100, revision: 1 });
    expect(result.snapshot.contacts).toHaveLength(1);
    expect(constructions).toBe(atBind);
    expect(first!.resolve("Contact01")).toBeUndefined();
    expect(first!.outgoing("Corps01", "physics.contact")).toHaveLength(0);
    expect(last!.outgoing("Corps01", "physics.contact")).toHaveLength(1);
    expectLink(last!, "Contact01", "Corps01", "Surface01");
    expectLink(last!, "ReactionLocale", "Reaction01", "Contact01");
    expectLink(last!, "MilieuDuCorps", "Contact01", "Patin01");
    expectLink(last!, "FactorA", "QubitA", "EtatInitial");
    expect(last!.getProperty("FactorB", "quantum.factor.index")).toBe(1);
    expect(last!.resolve("QubitA")).toBe(first!.resolve("QubitA"));
    expect(constructions).toBe(atBind);
    sim.dispose();
});

test("a local ATT is a valid endpoint and remains attached to its owner in a candidate", () => {
    const schema = createBellSchema(), doc = mixedDesign();
    schema.link("app.probe", "physics.RigidBody", "physics.RigidBody.mass", { transient: true });
    const body = doc.nodes.find(n => n.id === "Corps01")!;
    delete body.values!.mass;
    doc.properties = [{ id: "mass01", owner: body.id, att: "physics.RigidBody.mass", value: 2 }];
    const compiled = compileModel(schema, doc);
    const views: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compiled, "Systeme01", {
        laws: [{ id: "monitor", evaluate(view) {
            views.push(view);
            return { sessionLinks: [{ id: "probe", definition: "app.probe", ini: body.id, fin: "mass01" }] };
        } }],
    });
    expect(sim.step(0.004).report.ok).toBe(true);
    expectLink(views[1], "probe", body.id, "mass01");
    const property = views[1].resolve("mass01")!;
    expect(Reflect.get(property, "owner")).toBe(views[1].resolve(body.id));
    expect(views[0].incoming("mass01")).toHaveLength(0);
    expect(compiled.instantiate().toDocument()).toEqual(doc);
    sim.dispose();
});

test("a local LINK can be targeted and its ATT shared, with navigation isolated across rollback", () => {
    const schema = createBellSchema(), doc = mixedDesign();
    schema.link("app.observed", "physics.RigidBody", "physics.bodyMedium", { transient: true });
    schema.attribute("app.observed", "label", { kind: "string", required: true });
    schema.link("app.foreign", "physics.RigidBody", "quantum.factor", { transient: true });
    delete doc.links.find(link => link.id === "Constituant")!.values!.role;
    doc.properties = [{ id: "padRole", owner: "Constituant", att: "physics.bodyMedium.role", value: "pad" }];
    const compiled = compileModel(schema, doc);
    const local = { id: "probe", definition: "app.observed", ini: "Corps01", fin: "Constituant", refs: { label: "padRole" } };
    const foreign = { id: "cross", definition: "app.foreign", ini: "Corps01", fin: "FactorA" };
    // The target exists and is type-compatible in the whole design, outside the drone's system.
    expect(compiled.instantiate().withSessionLinks([foreign]).ends("cross").fin).toBe("FactorA");
    const views: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compiled, "Systeme01", {
        maxStep: 0.002,
        laws: [{ id: "observe", evaluate(view) {
            views.push(view);
            if (views.length === 1) return { sessionLinks: [local] };
            if (views.length === 3) return { sessionLinks: [foreign] };
            return { sessionLinks: [] };
        } }],
    });
    const published = sim.step(0.002);
    expect(published.report).toMatchObject({ ok: true, diagnostics: [] });
    // First remove the local link, then fail on the foreign link. Neither change may be committed.
    const rejected = sim.step(0.004);
    expect(rejected.report).toMatchObject({
        ok: false, acceptedDuration: 0, substeps: 2, diagnostics: [{ code: "INVALID_ENDPOINT", subjectId: "cross" }],
    });
    expect(rejected.snapshot).toBe(published.snapshot);
    expect(sim.step(0.002).report.ok).toBe(true);
    expect(sim.step(0.002).report.ok).toBe(true);

    const [initial, committed, candidate, restored, cleared] = views;
    for (const view of [committed, restored]) {
        expectLink(view, "Constituant", "Corps01", "Patin01");
        expectLink(view, "probe", "Corps01", "Constituant");
        expect(view.getProperty("probe", "app.observed.label")).toBe("pad");
    }
    for (const view of [initial, candidate, cleared]) {
        expect(view.resolve("probe")).toBeUndefined();
        expect(view.outgoing("Corps01", "app.observed")).toHaveLength(0);
        expect(view.incoming("Constituant", "app.observed")).toHaveLength(0);
        expectLink(view, "Constituant", "Corps01", "Patin01");
    }
    sim.dispose();
});
