/**
 * Native Child relations share a single parent slot and must lead to a root across roles and revisions.
 * A conflicting attachment must leave the drone, the Bell circuit and saved views unchanged.
 */
import { expect, test } from "vitest";
import { CHILD_LINK_TYPE, GraphNode, GraphOLink, isChildRelation } from "@cyanmycelium/graph-core/graph";
import { compileModel, type IModelLink } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

class Part extends GraphOLink {
    constructor(...args: ConstructorParameters<typeof GraphOLink>) {
        super(...args);
        this.type = CHILD_LINK_TYPE;
    }
}

const classes = { nodes: {}, links: { "app.home": Part, "app.mount": Part } };
const home = { id: "home", definition: "app.home", ini: "Drone01", fin: "Circuit01" };
const mount = { id: "mount", definition: "app.mount", ini: "Corps01", fin: "Circuit01" };
const other = { ...home, definition: mount.definition };
const conflict = { code: "MULTIPLE_PARENTS", subjectId: "Circuit01" };

function fixture(permanent: IModelLink[] = [], transient = true) {
    const schema = createBellSchema();
    schema.link("app.home", "physics.PhysicalEntity", "quantum.QuantumCircuit", { maxIn: 1 });
    schema.link("app.mount", "physics.PhysicalElement", "physics.PhysicalElement", { maxIn: 1, transient });
    const doc = snowLandingDocument(), bell = createBellDocument();
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" },
        ...permanent);
    return compileModel(schema, doc);
}

test("native constructors cannot combine two permanent roles into competing parents", () => {
    const compiled = fixture([home, mount], false);
    expect(() => compiled.instantiate(classes)).toThrow(expect.objectContaining(conflict));
    // Both ordinary roles remain legal without the native Child specialization.
    expect(compiled.instantiate().ends("home")).toEqual({ ini: "Drone01", fin: "Circuit01" });
});

test("a permanent parent survives a rejected session attachment and a full landing", () => {
    const compiled = fixture([home]);
    const design = compiled.instantiate(classes);
    expect(() => design.withSessionLinks([mount])).toThrow(expect.objectContaining(conflict));
    const views: IReadonlyPhysicalSnapshot[] = [];
    let attach = true;
    const sim = createSimulation(compiled, "Systeme01", { classes, laws: [{ id: "attach", evaluate(view) {
        views.push(view);
        return attach ? { sessionLinks: [mount] } : {};
    } }] });
    const before = sim.read();
    const rejected = sim.step(0.002);
    expect(rejected.snapshot).toBe(before);
    expect(rejected.report.diagnostics[0]).toMatchObject(conflict);
    expect(rejected.report.diagnostics[0].message).toContain("home (app.home)");
    expect(rejected.report.diagnostics[0].message).toContain("mount (app.mount)");
    attach = false;
    expect(sim.step(0.16).snapshot.contacts).toHaveLength(1);
    const grounded = views.at(-1)!;
    expect(sim.step(0.1, [{ bodyId: "Corps01", force: [0, 0, 60] }]).snapshot.contacts).toHaveLength(0);
    sim.reset();
    sim.dispose();
    for (const view of [views.at(-1)!, grounded, views[0], design]) {
        const circuit = view.resolve("Circuit01"), drone = view.resolve("Drone01"), body = view.resolve("Corps01");
        if (!(circuit instanceof GraphNode && drone instanceof GraphNode && body instanceof GraphNode)) {
            throw new Error("Missing native node");
        }
        expect(circuit.parent).toBe(drone);
        expect(drone.children[0]).toBe(circuit);
        expect(body.children).toHaveLength(0);
        expect(circuit.opsc(isChildRelation).map(edge => edge.id)).toEqual(["home"]);
        expect(view.outgoing("Drone01", home.definition)[0]).toBe(view.resolve("home"));
        expect(view.resolve("mount")).toBeUndefined();
        for (const q of ["QubitA", "QubitB"]) {
            expect(view.outgoing(q, "quantum.factor")[0].ofin).toBe(view.resolve("EtatInitial"));
        }
    }
});

test.each([false, true])("two temporary parents are rejected in either order (reverse = %s)", reverse => {
    const compiled = fixture();
    const [first, second] = reverse ? [mount, other] : [other, mount];
    const graph = compiled.instantiate(classes).withSessionLinks([first]);
    expect(() => graph.withSessionLinks([second])).toThrow(expect.objectContaining(conflict));
    expect(graph.resolve(first.id)).toBe(graph.incoming("Circuit01", first.definition)[0]);
    expect(graph.resolve(second.id)).toBeUndefined();

    let rows = [first, second];
    const sim = createSimulation(compiled, "Systeme01", { classes, laws: [{
        id: "attach", evaluate() { return { sessionLinks: rows }; },
    }] });
    const before = sim.read();
    const rejected = sim.step(0.002);
    expect(rejected.report.diagnostics[0]).toMatchObject(conflict);
    expect(rejected.snapshot).toBe(before);
    rows = [first];
    expect(sim.step(0.002).report.diagnostics).toEqual([]);
    rows = [second];
    expect(sim.step(0.002).report.diagnostics).toEqual([]);
    sim.dispose();
});

const back = { ...mount, ini: "Circuit01", fin: "Drone01" };
const cycle = expect.objectContaining({ name: "ModelError", code: "HIERARCHY_CYCLE" });

test("only native Child relations forbid self-parenting and reciprocal parents", () => {
    const self = { ...mount, ini: "Circuit01" };
    const graph = fixture().instantiate(classes);
    expect(() => graph.withSessionLinks([self])).toThrow(expect.objectContaining({
        code: "HIERARCHY_CYCLE", message: expect.stringContaining("Circuit01"),
    }));
    const compiled = fixture([home, back], false);
    expect(() => compiled.instantiate(classes)).toThrow(cycle);
    const ordinary = compiled.instantiate();
    expect(ordinary.ends("home")).toEqual({ ini: "Drone01", fin: "Circuit01" });
    expect(ordinary.ends("mount")).toEqual({ ini: "Circuit01", fin: "Drone01" });
});

test.each([false, true])("a Child cycle cannot span layers or survive a failed step (reverse = %s)", reverse => {
    const pair = reverse ? [back, other] : [other, back];
    const graph = fixture().instantiate(classes);
    expect(() => graph.withSessionLinks(pair)).toThrow(cycle);
    const partial = graph.withSessionLinks([pair[0]]);
    expect(() => partial.withSessionLinks([pair[1]])).toThrow(cycle);
    expect(partial.resolve(pair[1].id)).toBeUndefined();

    // Permanent Drone01 -> Circuit01, temporary Circuit01 -> Corps01 -> Drone01.
    const tail = { ...back, fin: "Corps01" }, closing = { ...mount, id: "return", fin: "Drone01" };
    let rows = reverse ? [closing, tail] : [tail, closing];
    const views: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(fixture([home]), "Systeme01", { classes, laws: [{
        id: "attach", evaluate(view) { views.push(view); return { sessionLinks: rows }; },
    }] });
    const before = sim.read();
    const rejected = sim.step(0.002);
    expect(rejected.snapshot).toBe(before);
    const issue = rejected.report.diagnostics[0];
    expect(issue.code).toBe("HIERARCHY_CYCLE");
    for (const id of ["Drone01", "Circuit01", "Corps01"]) expect(issue.message).toContain(id);
    rows = [tail];
    expect(sim.step(0.004).report.diagnostics).toEqual([]);
    sim.dispose();
    const view = views.at(-1)!;
    expect(views[0].resolve(tail.id)).toBeUndefined();
    expect(view.resolve(closing.id)).toBeUndefined();
    const body = view.resolve("Corps01");
    if (!(body instanceof GraphNode)) throw new Error("Missing body");
    expect(body.parent?.id).toBe("Circuit01");
    expect(body.parent?.parent?.id).toBe("Drone01");
    expect(body.parent?.parent?.parent).toBeUndefined();
    for (const q of ["QubitA", "QubitB"]) {
        expect(view.outgoing(q, "quantum.factor")[0].ofin).toBe(view.resolve("EtatInitial"));
    }
});
