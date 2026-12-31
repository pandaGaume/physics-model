/**
 * A late Child attachment to an automatic contact expires when the host takes over.
 * Only surviving parents compete, but the discarded rows must still match their LINKs.
 */
import { expect, test } from "vitest";
import { CHILD_LINK_TYPE, GraphNode, GraphOLink, isChildRelation } from "@cyanmycelium/graph-core/graph";
import { compileModel, type IModelLink } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

class Part extends GraphOLink {
    constructor(...args: ConstructorParameters<typeof GraphOLink>) {
        super(...args);
        this.type = CHILD_LINK_TYPE;
    }
}

function fixture(temporary: boolean) {
    const doc = snowLandingDocument(), bell = createBellDocument(), schema = createBellSchema();
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    schema.link("app.home", "physics.PhysicalEntity", "quantum.QuantumCircuit", { transient: temporary });
    schema.link("app.mount", "physics.contact", "quantum.QuantumCircuit", { transient: true });
    schema.attribute("app.mount", "index", { kind: "integer", required: true });
    schema.link("app.follow", "app.mount", "quantum.QuantumCircuit", { transient: true });
    const home = { id: "home", definition: "app.home", ini: "Drone01", fin: "Circuit01" };
    if (!temporary) doc.links.push(home);
    const retained = temporary ? [home] : [];
    const views: IReadonlyPhysicalSnapshot[] = [];
    const pending = { takeover: false, rows: [] as IModelLink[] };
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", {
        classes: { nodes: {}, links: { "app.home": Part, "app.mount": Part, "app.follow": Part } },
        laws: [
            { id: "controller", evaluate(view) {
                views.push(view);
                if (view.revision > 1) return {};
                return { sessionLinks: pending.takeover ? [...retained, ...sampleContact()] : retained };
            } },
            { id: "observer", evaluate: view => view.revision === 1 ? { sessionLinks: pending.rows } : {} },
        ],
    });
    const first = sim.step(0.001);
    expect(first.report.diagnostics).toEqual([]);
    const contact = first.snapshot.contacts[0].id;
    const mount = { id: "mount", definition: "app.mount", ini: contact, fin: "Circuit01", values: { index: 0 } };
    pending.rows.push(mount);
    return { sim, pending, views, contact };
}

test.each([false, true])("only surviving parents compete during takeover (temporary home = %s)", temporary => {
    const { sim, pending, views, contact } = fixture(temporary);
    const before = sim.read();
    const conflict = sim.step(0.001);
    expect(conflict.report.diagnostics[0]).toMatchObject({ code: "MULTIPLE_PARENTS", subjectId: "Circuit01" });
    expect(conflict.snapshot).toBe(before);

    pending.takeover = true;
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    sim.dispose();
    const after = views.at(-1)!;
    expect(after.contacts[0].id).toBe("Contact01");
    expect(after.resolve(contact)).toBeUndefined();
    expect(views[1].resolve(contact)).toBeDefined();
    for (const view of [views[1], after]) {
        const circuit = view.resolve("Circuit01");
        if (!(circuit instanceof GraphNode)) throw new Error("Missing native circuit");
        expect(circuit.parent).toBe(view.resolve("Drone01"));
        expect(circuit.opsc(isChildRelation).map(edge => edge.id)).toEqual(["home"]);
        expect(view.resolve("mount")).toBeUndefined();
        for (const [index, id] of ["QubitA", "QubitB"].entries()) {
            const factor = view.outgoing(id, "quantum.factor")[0];
            expect(factor.ofin).toBe(view.resolve("EtatInitial"));
            expect(view.getProperty(factor.id, "quantum.factor.index")).toBe(index);
        }
    }
});

test("a discarded parent and its dependent expire in reverse submission order", () => {
    const { sim, pending, views } = fixture(true);
    pending.takeover = true;
    pending.rows.unshift({ id: "follow", definition: "app.follow", ini: "mount", fin: "Circuit01" });
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    const after = views.at(-1)!;
    expect(after.resolve("mount")).toBeUndefined();
    expect(after.resolve("follow")).toBeUndefined();
    expect(after.incoming("Circuit01", "app.home").map(edge => edge.id)).toEqual(["home"]);
    sim.dispose();
});

test.each([
    [{ values: {} }, "INVALID_INSTANCE"],
    [{ values: { index: 0.5 } }, "INVALID_VALUE"],
    [{ fin: "Corps01" }, "INVALID_INSTANCE"],
] as const)("a discarded parent still requires valid ATT and endpoints (%o)", (change, code) => {
    const { sim, pending } = fixture(false);
    pending.takeover = true;
    Object.assign(pending.rows[0], change);
    const before = sim.read();
    const rejected = sim.step(0.001);
    expect(rejected.report.diagnostics[0]).toMatchObject({ code, subjectId: "mount" });
    expect(rejected.snapshot).toBe(before);
    sim.dispose();
});
