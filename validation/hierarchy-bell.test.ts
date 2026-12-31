/**
 * A native Child OLINK connects the body and the Bell circuit. Its two navigation
 * directions must agree before, during and after a changing contact on the body.
 */
import { expect, test } from "vitest";
import { CHILD_LINK_TYPE, GraphNode, GraphOLink } from "@cyanmycelium/graph-core/graph";
import { compileModel } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

class Part extends GraphOLink {
    constructor(...args: ConstructorParameters<typeof GraphOLink>) {
        super(...args);
        this.type = CHILD_LINK_TYPE;
    }
}

test.each([false, true])("native parent follows the local Child OLINK (transient = %s)", transient => {
    const schema = createBellSchema();
    schema.link("app.part", "physics.RigidBody", "quantum.QuantumCircuit", { transient });
    const doc = snowLandingDocument(), bell = createBellDocument();
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    const edge = { id: "monitor", definition: "app.part", ini: "Corps01", fin: "Circuit01" };
    if (!transient) doc.links.push(edge);

    const views: IReadonlyPhysicalSnapshot[] = [];
    let detach = false;
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", {
        classes: { nodes: {}, links: { "app.part": Part } },
        laws: [{ id: "observe", evaluate(view) {
            views.push(view);
            if (transient && !view.clockSeconds) return { sessionLinks: [edge] };
            if (transient && detach) return { sessionLinks: [] };
            return {};
        } }],
    });
    expect(sim.step(0.16).report.diagnostics).toEqual([]);
    const grounded = views.at(-1)!;
    expect(grounded.contacts).toHaveLength(1);
    expect(sim.step(0.1, [{ bodyId: "Corps01", force: [0, 0, 60] }]).report.diagnostics).toEqual([]);
    const lifted = views.at(-1)!;
    expect(lifted.contacts).toHaveLength(0);
    detach = true;
    expect(sim.step(0.004).report.diagnostics).toEqual([]);
    sim.reset();
    sim.dispose();

    // Read saved views out of order, starting with the parent before any traversal.
    for (const view of [views.at(-1)!, grounded, lifted, views[0], views[1]]) {
        const circuit = view.resolve("Circuit01");
        if (!(circuit instanceof GraphNode)) throw new Error("Missing native circuit");
        const parent = circuit.parent;
        const body = view.resolve("Corps01");
        if (!(body instanceof GraphNode)) throw new Error("Missing native body");
        const link = view.resolve(edge.id);
        if (transient && (view === views[0] || view === views.at(-1))) {
            expect(parent).toBeUndefined();
            expect(link).toBeUndefined();
            expect(body.children).toHaveLength(0);
            continue;
        }
        expect(parent === body).toBe(true);
        expect(body.children[0] === circuit).toBe(true);
        expect(link).toBeInstanceOf(Part);
        expect(view.incoming("Circuit01", "app.part")[0]).toBe(link);
        expect(view.outgoing("Corps01", "app.part")[0]).toBe(link);
        const native = circuit.opsc().find(item => item.id === edge.id)!;
        expect(native).toBe(link);
        expect(native.oini).toBe(parent);
        expect(native.ofin).toBe(circuit);
        expect(body.onsc().find(item => item.id === edge.id)).toBe(native);
    }
});
